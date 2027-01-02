import AsyncStorage from "@react-native-async-storage/async-storage";

// ─────────────────────────────────────────────────────────────────────────────
// Yunora / kpark-edu.web.app — curriculum & student subscription backend
// ─────────────────────────────────────────────────────────────────────────────
const YUNORA_BASE = "https://kpark-edu.web.app/api";

export class PlanError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

type PlanRequiredListener = (info: { code: string; message: string }) => void;
type QuotaUpdatedListener = () => void;
const _planRequiredListeners = new Set<PlanRequiredListener>();
const _quotaUpdatedListeners = new Set<QuotaUpdatedListener>();

export function onPlanRequired(cb: PlanRequiredListener) {
  _planRequiredListeners.add(cb);
  return () => { _planRequiredListeners.delete(cb); };
}

export function onQuotaUpdated(cb: QuotaUpdatedListener) {
  _quotaUpdatedListeners.add(cb);
  return () => { _quotaUpdatedListeners.delete(cb); };
}

function emitPlanRequired(info: { code: string; message: string }) {
  _planRequiredListeners.forEach((cb) => {
    try { cb(info); } catch {}
  });
}

function emitQuotaUpdated() {
  _quotaUpdatedListeners.forEach((cb) => {
    try { cb(); } catch {}
  });
}

interface YunoraTokenState {
  token: string;
  email: string;
  expiresAt: number;
}

const LEGACY_TOKEN_KEY = "@edu:yunora_token";
const STUDENT_JWT_KEY = "@edu:student_jwt";

// Clear legacy hardcoded admin token cached in older client builds
if (typeof window !== "undefined" && window.localStorage) {
  try { window.localStorage.removeItem(LEGACY_TOKEN_KEY); } catch {}
}

/** Decode JWT expiry safely across platforms — returns ms timestamp */
function _jwtExpiresAt(jwt: string): number {
  try {
    const part = jwt.split(".")[1];
    if (!part) return Date.now() + 6 * 24 * 60 * 60 * 1000;
    const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const jsonStr =
      typeof atob === "function"
        ? atob(base64)
        : typeof Buffer !== "undefined"
          ? Buffer.from(base64, "base64").toString("utf-8")
          : null;
    if (jsonStr) {
      const payload = JSON.parse(jsonStr);
      if (payload.exp) return Number(payload.exp) * 1000;
    }
  } catch {}
  return Date.now() + 6 * 24 * 60 * 60 * 1000;
}

function _readSavedStudentToken(expectedEmail?: string | null): YunoraTokenState | null {
  if (typeof window !== "undefined" && window.localStorage) {
    try {
      const raw = window.localStorage.getItem(STUDENT_JWT_KEY);
      if (raw) {
        const item = JSON.parse(raw);
        const expMatch = !expectedEmail || String(item?.email || "").toLowerCase() === String(expectedEmail).trim().toLowerCase();
        if (item?.token && expMatch && item.expiresAt > Date.now() + 60_000) {
          return item;
        }
      }
    } catch {}
  }
  return null;
}

let _yunoraToken: YunoraTokenState | null = _readSavedStudentToken();
let _tokenPromise: Promise<string> | null = null;
let _activeStudentEmail: string | null =
  typeof window !== "undefined" && window.localStorage
    ? window.localStorage.getItem("@edu:studentEmail")
    : null;
let _activeStudentName: string | null =
  typeof window !== "undefined" && window.localStorage
    ? window.localStorage.getItem("@edu:studentName")
    : null;

export function setStudentSessionIdentity(email: string | null, name?: string | null) {
  const norm = email ? email.trim().toLowerCase() : null;
  if (_activeStudentEmail && _activeStudentEmail !== norm) {
    _yunoraToken = null;
    if (typeof window !== "undefined" && window.localStorage) {
      try { window.localStorage.removeItem(STUDENT_JWT_KEY); } catch {}
    }
    AsyncStorage.removeItem(STUDENT_JWT_KEY).catch(() => {});
  }
  _activeStudentEmail = norm;
  if (name !== undefined) _activeStudentName = name;
}

export function clearAuthSession() {
  _activeStudentEmail = null;
  _activeStudentName = null;
  _yunoraToken = null;
  _tokenPromise = null;
  if (typeof window !== "undefined" && window.localStorage) {
    try {
      window.localStorage.removeItem(STUDENT_JWT_KEY);
      window.localStorage.removeItem(LEGACY_TOKEN_KEY);
    } catch {}
  }
  AsyncStorage.multiRemove([STUDENT_JWT_KEY, LEGACY_TOKEN_KEY]).catch(() => {});
}

export async function registerManualStudent(payload: {
  name: string;
  email: string;
  password: string;
  phone?: string | null;
  boardId?: string | number | null;
  boardName?: string | null;
  standardId?: string | number | null;
  standardName?: string | null;
  preferredLanguage?: string;
  preferredLanguages?: string[];
}): Promise<{ token: string; user: UserProfile & { id: number }; isNewUser: boolean }> {
  const cleanEmail = payload.email.trim().toLowerCase();
  const r = await fetch(`${YUNORA_BASE}/student/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...payload, email: cleanEmail }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    throw new Error(data?.error || `Registration failed (${r.status})`);
  }
  const token: string = data.token;
  if (token) {
    setStudentSessionIdentity(cleanEmail, payload.name);
    const state: YunoraTokenState = {
      token,
      email: cleanEmail,
      expiresAt: _jwtExpiresAt(token),
    };
    _yunoraToken = state;
    if (typeof window !== "undefined" && window.localStorage) {
      try { window.localStorage.setItem(STUDENT_JWT_KEY, JSON.stringify(state)); } catch {}
    }
    AsyncStorage.setItem(STUDENT_JWT_KEY, JSON.stringify(state)).catch(() => {});
  }
  return data;
}

export async function getPublicCurriculumBootstrap(): Promise<{ boards: Board[]; standards: Standard[] }> {
  const r = await fetch(`${YUNORA_BASE}/student/bootstrap`, {
    headers: { "Content-Type": "application/json" },
  });
  if (!r.ok) return { boards: [], standards: [] };
  const data = await r.json().catch(() => ({}));
  return {
    boards: Array.isArray(data?.boards) ? data.boards : [],
    standards: Array.isArray(data?.standards) ? data.standards : [],
  };
}

export async function exchangeStudentToken(email: string, name?: string | null): Promise<string> {
  const cleanEmail = email.trim().toLowerCase();
  setStudentSessionIdentity(cleanEmail, name);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const r = await fetch(`${YUNORA_BASE}/student/auth/google`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: cleanEmail, name: name || _activeStudentName || "Student" }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!r.ok) {
      const msg = await r.text().catch(() => "");
      throw new Error(`Student auth failed (${r.status}): ${msg}`);
    }
    const d = await r.json();
    const token: string = d.token;
    if (!token) throw new Error("Student auth did not return a session token");
    const state: YunoraTokenState = {
      token,
      email: cleanEmail,
      expiresAt: _jwtExpiresAt(token),
    };
    _yunoraToken = state;
    if (typeof window !== "undefined" && window.localStorage) {
      try { window.localStorage.setItem(STUDENT_JWT_KEY, JSON.stringify(state)); } catch {}
    }
    AsyncStorage.setItem(STUDENT_JWT_KEY, JSON.stringify(state)).catch(() => {});
    return token;
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
}

async function getYunoraToken(): Promise<string> {
  if (_tokenPromise) return _tokenPromise;

  _tokenPromise = (async () => {
    try {
      let targetEmail = _activeStudentEmail;
      if (!targetEmail) {
        targetEmail = (await AsyncStorage.getItem("@edu:studentEmail"))?.trim().toLowerCase() ?? null;
        _activeStudentEmail = targetEmail;
      }
      if (!_activeStudentName) {
        _activeStudentName = (await AsyncStorage.getItem("@edu:studentName")) ?? null;
      }

      if (!targetEmail) {
        throw new Error("Student login required");
      }

      if (
        _yunoraToken &&
        _yunoraToken.email === targetEmail &&
        _yunoraToken.expiresAt > Date.now() + 60_000
      ) {
        return _yunoraToken.token;
      }

      const saved = _readSavedStudentToken(targetEmail);
      if (saved) {
        _yunoraToken = saved;
        return saved.token;
      }

      return await exchangeStudentToken(targetEmail, _activeStudentName);
    } finally {
      _tokenPromise = null;
    }
  })();

  return _tokenPromise;
}

interface YunoraListResponse<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
}

async function yunoraReq<T>(path: string, init?: RequestInit): Promise<T> {
  const token = await getYunoraToken();

  const doFetch = (idToken: string) =>
    fetch(YUNORA_BASE + path, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${idToken}`,
        ...init?.headers,
      },
    });

  let res = await doFetch(token);

  // If 401, invalidate cached token and retry once
  if (res.status === 401) {
    _yunoraToken = null;
    const newToken = await getYunoraToken();
    res = await doFetch(newToken);
  }

  if (res.status === 402) {
    const rawText = await res.text().catch(() => "");
    let code = "NO_ACTIVE_PLAN";
    let message = "Active paid plan required to access questions.";
    try {
      const parsed = JSON.parse(rawText);
      if (parsed?.code) code = String(parsed.code);
      if (parsed?.error) message = String(parsed.error);
    } catch {
      if (rawText) message = rawText;
    }
    if (path !== "/chat") {
      emitPlanRequired({ code, message });
    }
    throw new PlanError(402, code, message);
  }

  if (res.status === 403) {
    const rawText = await res.text().catch(() => "");
    let code = "FORBIDDEN";
    let message = "Access denied.";
    try {
      const parsed = JSON.parse(rawText);
      if (parsed?.code) code = String(parsed.code);
      if (parsed?.error) message = String(parsed.error);
    } catch {
      if (rawText) message = rawText;
    }
    if (code.startsWith("AI_")) {
      throw new PlanError(403, code, message);
    }
    throw new Error(`Yunora API 403: ${message}`);
  }

  if (!res.ok) {
    const msg = await res.text().catch(() => "");
    throw new Error(`Yunora API ${res.status}: ${msg}`);
  }

  if (res.headers?.get?.("X-Quota-Used") || path.startsWith("/questions") || path.startsWith("/student/questions") || path === "/chat") {
    emitQuotaUpdated();
  }

  return res.json() as Promise<T>;
}

// Fetch all pages for a list endpoint (handles pagination automatically)
async function yunoraList<T>(
  path: string,
  params: Record<string, string> = {},
): Promise<T[]> {
  const qs = new URLSearchParams({ limit: "200", ...params }).toString();
  const result = await yunoraReq<YunoraListResponse<T>>(`${path}?${qs}`);
  // result can also be a plain array (question-types endpoint)
  if (Array.isArray(result)) return result as unknown as T[];
  return result.data ?? [];
}

export interface StudentAiStatus {
  allowed: boolean;
  code:
    | "OK"
    | "AI_DISABLED"
    | "AI_PREMIUM_REQUIRED"
    | "AI_DAILY_LIMIT_REACHED"
    | "AI_VISION_DISABLED"
    | "AI_QUIZ_GEN_DISABLED";
  reason: string | null;
  aiEnabled: boolean;
  accessMode: "free_for_all" | "paid_only" | "selected_plans";
  requiresPremium: boolean;
  allowVision: boolean;
  allowQuizGeneration: boolean;
  maxTokens: number;
  dailyLimit: number | null;
  dailyUsed: number;
  dailyRemaining: number | null;
  totalUsed: number;
  isPaidPlan: boolean;
  planName: string | null;
  dateKey: string;
}

export async function getStudentAiStatus(): Promise<StudentAiStatus> {
  return yunoraReq<StudentAiStatus>("/student/ai-status");
}

export async function postTutorChat(payload: {
  message: string;
  systemPrompt: string;
  history?: Array<{ role: string; content: string }>;
  imageUrl?: string;
}): Promise<string> {
  const data = await yunoraReq<{ reply?: string; response?: string }>("/chat", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  const text = sanitizeTutorText(String(data?.reply || data?.response || ""));
  if (!text) {
    throw new Error("AI Tutor returned an empty response.");
  }
  return text;
}

/**
 * Ensures accidental JSON envelopes or SSE framing never leak as raw JSON in the chat UI.
 */
export function sanitizeTutorText(raw: string): string {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return "";

  // Never show raw SSE lines if a proxy buffered/rewrote content-type
  if (/^data:\s*\{/.test(trimmed)) {
    const pieces: string[] = [];
    for (const line of trimmed.split(/\r?\n/)) {
      const l = line.trim();
      if (!l.startsWith("data:")) continue;
      const body = l.slice(5).trim();
      if (!body || body === "[DONE]") continue;
      try {
        const obj = JSON.parse(body);
        if (typeof obj?.delta === "string") pieces.push(obj.delta);
        else if (typeof obj?.reply === "string") pieces.push(obj.reply);
        else if (typeof obj?.response === "string") pieces.push(obj.response);
      } catch {}
    }
    if (pieces.length > 0) return pieces.join("").trim();
  }

  // Unwrap single JSON envelope like {"reply":"..."} or {"response":"..."}
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const val = parsed.reply ?? parsed.response ?? parsed.content ?? parsed.message ?? parsed.text;
        if (typeof val === "string" && val.trim()) {
          return val.trim();
        }
      }
    } catch {}
  }

  return trimmed;
}

function parseSseFrames(
  rawChunk: string,
  state: { buffer: string; fullText: string; streamError: PlanError | Error | null; emittedAny: boolean },
  onChunk: (fullText: string) => void,
): void {
  state.buffer += rawChunk;
  const lastNewline = state.buffer.lastIndexOf("\n");
  if (lastNewline < 0) return;

  const complete = state.buffer.slice(0, lastNewline);
  state.buffer = state.buffer.slice(lastNewline + 1);

  for (const line of complete.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith("data:")) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const obj = JSON.parse(payload);
      if (obj?.error) {
        const code = String(obj.code || "AI_STREAM_ERROR");
        const message = String(obj.error);
        state.streamError = code.startsWith("AI_") ? new PlanError(403, code, message) : new Error(message);
        continue;
      }
      if (typeof obj?.delta === "string" && obj.delta.length > 0) {
        state.emittedAny = true;
        state.fullText += obj.delta;
        onChunk(state.fullText);
      }
    } catch {
      // Ignore partial/malformed SSE JSON frame — never render raw JSON to user
    }
  }
}

export async function postTutorChatStream(
  payload: {
    message: string;
    systemPrompt: string;
    history?: Array<{ role: string; content: string }>;
    imageUrl?: string;
  },
  onChunk: (fullTextSoFar: string) => void,
): Promise<string> {
  const token = await getYunoraToken();

  const handleHttpError = (status: number, rawText: string) => {
    if (status === 402) {
      let code = "NO_ACTIVE_PLAN";
      let message = "Active paid plan required.";
      try {
        const parsed = JSON.parse(rawText);
        if (parsed?.code) code = String(parsed.code);
        if (parsed?.error) message = String(parsed.error);
      } catch {}
      throw new PlanError(402, code, message);
    }
    if (status === 403) {
      let code = "FORBIDDEN";
      let message = "Access denied.";
      try {
        const parsed = JSON.parse(rawText);
        if (parsed?.code) code = String(parsed.code);
        if (parsed?.error) message = String(parsed.error);
      } catch {}
      if (code.startsWith("AI_")) throw new PlanError(403, code, message);
      throw new Error(`Yunora API 403: ${message}`);
    }
    throw new Error(`Yunora API ${status}: ${rawText}`);
  };

  const attemptFetchStream = async (idToken: string): Promise<{ ok: true; text: string } | { ok: false; status: number; rawText: string }> => {
    const res = await fetch(`${YUNORA_BASE}/chat/stream`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const rawText = await res.text().catch(() => "");
      return { ok: false, status: res.status, rawText };
    }

    const contentType = res.headers?.get?.("content-type") || "";
    if (!contentType.includes("text/event-stream")) {
      const rawText = await res.text().catch(() => "");
      try {
        const data = JSON.parse(rawText);
        const clean = sanitizeTutorText(String(data?.reply || data?.response || ""));
        if (clean) {
          onChunk(clean);
          emitQuotaUpdated();
          return { ok: true, text: clean };
        }
      } catch {}
      const clean = sanitizeTutorText(rawText);
      if (clean) {
        onChunk(clean);
        emitQuotaUpdated();
        return { ok: true, text: clean };
      }
      throw new Error("AI Tutor returned an empty response.");
    }

    const state = {
      buffer: "",
      fullText: "",
      streamError: null as PlanError | Error | null,
      emittedAny: false,
    };

    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        parseSseFrames(decoder.decode(value, { stream: true }), state, onChunk);
      }
      const tail = decoder.decode();
      if (tail || state.buffer) {
        parseSseFrames(`${tail}\n`, state, onChunk);
      }
    } else {
      // Fallback when ReadableStream is unavailable (e.g. older RN engines)
      const fullBody = await res.text();
      parseSseFrames(`${fullBody}\n`, state, onChunk);
    }

    if (state.streamError && !state.emittedAny) {
      throw state.streamError;
    }

    const finalClean = sanitizeTutorText(state.fullText);
    if (!finalClean) {
      throw new Error("AI Tutor returned an empty response.");
    }
    emitQuotaUpdated();
    return { ok: true, text: finalClean };
  };

  // On React Native native (where fetch().body is often undefined), use XHR onprogress for true streaming
  const isNativeWithoutStreams =
    typeof navigator !== "undefined" &&
    navigator.product === "ReactNative" &&
    typeof XMLHttpRequest !== "undefined";

  if (isNativeWithoutStreams) {
    try {
      const streamed = await new Promise<string>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        const state = {
          buffer: "",
          fullText: "",
          streamError: null as PlanError | Error | null,
          emittedAny: false,
        };
        let lastLen = 0;

        xhr.open("POST", `${YUNORA_BASE}/chat/stream`);
        xhr.setRequestHeader("Content-Type", "application/json");
        xhr.setRequestHeader("Accept", "text/event-stream");
        xhr.setRequestHeader("Authorization", `Bearer ${token}`);

        xhr.onprogress = () => {
          if (xhr.status >= 400) return;
          const text = xhr.responseText || "";
          if (text.length <= lastLen) return;
          const delta = text.slice(lastLen);
          lastLen = text.length;
          const ct = xhr.getResponseHeader("content-type") || "";
          if (ct.includes("text/event-stream")) {
            parseSseFrames(delta, state, onChunk);
          }
        };

        xhr.onload = () => {
          if (xhr.status >= 400) {
            try {
              handleHttpError(xhr.status, xhr.responseText || "");
            } catch (e) {
              reject(e);
            }
            return;
          }
          const ct = xhr.getResponseHeader("content-type") || "";
          if (!ct.includes("text/event-stream")) {
            try {
              const data = JSON.parse(xhr.responseText || "{}");
              const clean = sanitizeTutorText(String(data?.reply || data?.response || ""));
              if (clean) {
                onChunk(clean);
                emitQuotaUpdated();
                resolve(clean);
                return;
              }
            } catch {}
          }
          const remaining = (xhr.responseText || "").slice(lastLen);
          if (remaining || state.buffer) {
            parseSseFrames(`${remaining}\n`, state, onChunk);
          }
          if (state.streamError && !state.emittedAny) {
            reject(state.streamError);
            return;
          }
          const finalClean = sanitizeTutorText(state.fullText);
          if (!finalClean) {
            reject(new Error("AI Tutor returned an empty response."));
            return;
          }
          emitQuotaUpdated();
          resolve(finalClean);
        };

        xhr.onerror = () => reject(new Error("Network error while streaming AI response."));
        xhr.send(JSON.stringify(payload));
      });
      return streamed;
    } catch (err: any) {
      if (err instanceof PlanError || err?.status === 402 || err?.status === 403) {
        throw err;
      }
      // Fall through to standard POST /chat fallback below
    }
  }

  try {
    let result = await attemptFetchStream(token);
    if (!result.ok && result.status === 401) {
      _yunoraToken = null;
      const newToken = await getYunoraToken();
      result = await attemptFetchStream(newToken);
    }
    if (result.ok) return result.text;

    // If /chat/stream isn't deployed yet (404), gracefully fall back to POST /chat
    if (result.status === 404 || result.status === 405) {
      const text = await postTutorChat(payload);
      onChunk(text);
      return text;
    }
    handleHttpError(result.status, result.rawText);
    return "";
  } catch (err: any) {
    if (err instanceof PlanError || err?.status === 402 || err?.status === 403) {
      throw err;
    }
    const text = await postTutorChat(payload);
    onChunk(text);
    return text;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// OTP Auth Server & Primary API endpoint
// ─────────────────────────────────────────────────────────────────────────────
const OTP_BASE = "https://otp.kparkit.com";

const BASE_URLS = [
  "https://kpark-edu.web.app/api",
];

let activeBaseIndex = 0;

async function tryFetch(url: string, init?: RequestInit): Promise<Response> {
  return fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const startIndex = activeBaseIndex;

  for (let attempt = 0; attempt < BASE_URLS.length; attempt++) {
    const index = (startIndex + attempt) % BASE_URLS.length;
    const url = BASE_URLS[index] + path;
    try {
      const r = await tryFetch(url, init);
      if (r.ok) {
        activeBaseIndex = index;
        return r.json() as Promise<T>;
      }
      if (r.status >= 400 && r.status < 500) {
        const msg = await r.text().catch(() => "");
        throw new Error(`API error ${r.status}: ${msg}`);
      }
    } catch (err: any) {
      const isClientError = err?.message?.includes("API error 4");
      if (isClientError || attempt === BASE_URLS.length - 1) {
        throw err;
      }
    }
  }
  throw new Error("API server unreachable");
}

// ─────────────────────────────────────────────────────────────────────────────
// Shared types
// ─────────────────────────────────────────────────────────────────────────────

export interface Board {
  _id?: string;
  id?: string;
  name: string;
  code?: string;
}
export interface Standard {
  _id?: string;
  id?: string;
  name: string;
  level?: number;
}
export interface Subject {
  _id?: string;
  id?: string;
  name: string;
  code?: string;
}
export interface Chapter {
  _id?: string;
  id?: string;
  name: string;
  order?: number;
}
export interface Topic {
  _id?: string;
  id?: string;
  name: string;
  description?: string;
}

export function getId(item: { _id?: string; id?: string }): string {
  return item._id ?? item.id ?? "";
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}
export interface QuestionTranslation {
  question?: string;
  options?: string[];
  explanation?: string;
  solution?: string;
}
export interface Question {
  id?: string;
  question: string;
  options?: string[];
  answer?: string;
  solution?: string;
  explanation?: string;
  tip?: string;
  type?: string;
  textDiagram?: string;
  diagram?: any;
  diagramId?: string;
  difficulty?: string;
  topicId?: string;
  topicName?: string;
  translations?: Record<string, QuestionTranslation>;
  // Yunora metadata — present on questions from the bank
  chapterId?: string;
  subjectId?: string;
  boardId?: string;
  standardId?: string;
}

/** Normalize the diagram/image field from a raw Yunora question into DiagramView's expected shape */
function normalizeDiagram(
  raw: any,
): { type?: string; content?: string; url?: string } | null {
  // Try every field the API might use for an image/diagram
  const src =
    raw.diagram ??
    raw.imageUrl ??
    raw.image ??
    raw.questionImage ??
    raw.figureUrl ??
    raw.diagramUrl ??
    null;

  if (!src) return null;

  // Plain URL string → wrap into standard shape
  if (typeof src === "string") {
    const lower = src.toLowerCase();
    if (lower.startsWith("http") || lower.startsWith("data:image")) {
      return { type: "image", url: src };
    }
    // Could be TikZ source or ASCII — keep as textDiagram (handled separately)
    return null;
  }

  // Already an object — normalise its URL key (API sometimes uses imageUrl inside the object)
  if (typeof src === "object") {
    const url = src.url ?? src.imageUrl ?? src.src ?? null;
    return {
      type: src.type ?? (url ? "image" : undefined),
      url: url ?? undefined,
      content: src.content,
    };
  }

  return null;
}

function coerceQuestionText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const candidate =
      obj.text ??
      obj.label ??
      obj.value ??
      obj.content ??
      obj.name ??
      obj.question ??
      obj.answer ??
      obj.explanation ??
      obj.solution ??
      obj.id;
    if (candidate !== undefined && candidate !== null && typeof candidate !== "object") {
      return String(candidate);
    }
  }
  return "";
}

function isPlaceholderOptionLabel(opt: string): boolean {
  return /^[\(\[]?[A-Ea-e][\)\].:\-]?$/.test(opt.trim());
}

function extractInlineMcqOptions(questionText: string): {
  stem: string;
  extractedOptions: string[];
} | null {
  if (!questionText) return null;
  // Find inline or newline-separated sequential options: (a) ... (b) ... (c) ... (d) ... [optional (e) ...]
  const matchA = questionText.match(/(?:^|[\s\n.?:;\-])\(([aA])\)\s+([\s\S]+)$/);
  if (!matchA || matchA.index === undefined) return null;

  const fullMatch = matchA[0];
  const leadingSepLen = fullMatch.indexOf("(");
  const aStartIdx = matchA.index + leadingSepLen;
  const stem = questionText.slice(0, aStartIdx).trim();
  const tail = questionText.slice(aStartIdx);

  const markerRegex = /(?:^|\s)\(([A-Ea-e])\)\s*/g;
  const markers: Array<{ letter: string; idx: number; endIdx: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = markerRegex.exec(tail)) !== null) {
    const letter = m[1]!.toUpperCase();
    const expectedNext = String.fromCharCode(65 + markers.length);
    if (letter === expectedNext) {
      markers.push({
        letter,
        idx: m.index,
        endIdx: m.index + m[0].length,
      });
    }
  }

  if (markers.length < 3 || !stem) return null;
  const extractedOptions: string[] = [];
  for (let i = 0; i < markers.length; i++) {
    const start = markers[i]!.endIdx;
    const end = i + 1 < markers.length ? markers[i + 1]!.idx : tail.length;
    const optText = tail.slice(start, end).trim();
    if (!optText) return null;
    extractedOptions.push(optText);
  }
  return { stem, extractedOptions };
}

/** Convert a raw Yunora API question to the internal Question interface */
export function normalizeYunoraQuestion(raw: any): Question {
  // options come as "A) text\nB) text\n..." or string[] or [{ id, text }] — normalize to plain string[]
  const rawOpts: string = typeof raw.options === "string" ? raw.options : "";
  const parsedOptions = rawOpts
    .split("\n")
    .map((line) => line.replace(/^[A-Ea-e]\)\s*/, "").trim())
    .filter((line) => line.length > 0);

  const rawOptionArray = Array.isArray(raw.options) ? raw.options : [];
  const arrayOptions = rawOptionArray
    .map((opt: unknown) => coerceQuestionText(opt).trim())
    .filter((opt: string) => opt.length > 0);

  let questionText = coerceQuestionText(raw.question);
  let baseOptions: string[] | undefined =
    parsedOptions.length > 0
      ? parsedOptions
      : arrayOptions.length > 0
        ? arrayOptions
        : undefined;

  const onlyPlaceholders =
    !baseOptions ||
    baseOptions.length === 0 ||
    baseOptions.every(isPlaceholderOptionLabel);

  const inlineParsed = extractInlineMcqOptions(questionText);
  if (inlineParsed) {
    if (onlyPlaceholders) {
      questionText = inlineParsed.stem;
      baseOptions = inlineParsed.extractedOptions;
    } else if (baseOptions && baseOptions.length === inlineParsed.extractedOptions.length) {
      // Strip redundant inline (a)..(d) from prompt if options already carry the same texts
      const normSetA = new Set(baseOptions.map((o) => o.replace(/^(?:\(?[A-Ea-e]\)?[.:\-]?\s*)/, "").trim().toLowerCase()));
      const normSetB = new Set(inlineParsed.extractedOptions.map((o) => o.trim().toLowerCase()));
      if (normSetA.size === normSetB.size && Array.from(normSetB).every((t) => normSetA.has(t))) {
        questionText = inlineParsed.stem;
      }
    }
  }

  // Determine correct option text so we can re-map after shuffling
  const rawAnswer: string = coerceQuestionText(raw.correctAnswer ?? raw.answer ?? "");
  const trimmedAns = rawAnswer.trim();
  let correctIdx = -1;
  if (rawOptionArray.length > 0 && trimmedAns) {
    correctIdx = rawOptionArray.findIndex(
      (opt: any) =>
        opt &&
        typeof opt === "object" &&
        String(opt.id ?? "").trim().toLowerCase() === trimmedAns.toLowerCase(),
    );
  }
  if (correctIdx < 0) {
    const letterMatch = trimmedAns.match(/^([A-Ea-e])/);
    correctIdx = letterMatch
      ? letterMatch[1].toUpperCase().charCodeAt(0) - "A".charCodeAt(0)
      : 0;
  }

  // Shuffle options so the correct answer is not always position A
  let finalOptions = baseOptions;
  let finalAnswer = rawAnswer;
  let shuffleOrder: number[] | null = null;
  if (trimmedAns && baseOptions && baseOptions.length > 1) {
    const correctText = baseOptions[correctIdx] ?? baseOptions[0];
    // Fisher-Yates shuffle on index permutation so translations stay aligned
    const indices = baseOptions.map((_, idx) => idx);
    for (let i = indices.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = indices[i]!;
      indices[i] = indices[j]!;
      indices[j] = tmp;
    }
    shuffleOrder = indices;
    const shuffled = indices.map((idx) => baseOptions![idx]!);
    const newIdx = shuffled.indexOf(correctText);
    if (newIdx >= 0 && correctText !== undefined) {
      finalOptions = shuffled;
      // Update answer to reflect new position (keep just the letter so
      // extractCorrectLetter in test-quiz.tsx can parse it)
      finalAnswer = String.fromCharCode("A".charCodeAt(0) + newIdx);
    }
  }

  let normalizedTranslations: Record<string, QuestionTranslation> | undefined;
  if (raw.translations && typeof raw.translations === "object") {
    const out: Record<string, QuestionTranslation> = {};
    for (const [code, trVal] of Object.entries(raw.translations as Record<string, any>)) {
      if (!trVal || typeof trVal !== "object") continue;
      const trQ = coerceQuestionText(trVal.question);
      const rawTrOpts = trVal.options;
      let trOpts: string[] | undefined;
      if (typeof rawTrOpts === "string") {
        trOpts = rawTrOpts
          .split("\n")
          .map((line) => line.replace(/^[A-Ea-e]\)\s*/, "").trim())
          .filter((line) => line.length > 0);
      } else if (Array.isArray(rawTrOpts)) {
        trOpts = rawTrOpts
          .map((opt: unknown) => coerceQuestionText(opt).trim())
          .filter((opt: string) => opt.length > 0);
      }
      if (trOpts && shuffleOrder && trOpts.length === shuffleOrder.length) {
        trOpts = shuffleOrder.map((idx) => trOpts![idx]!);
      }
      const trExpl = coerceQuestionText(trVal.explanation ?? trVal.solution);
      if (trQ || (trOpts && trOpts.length > 0) || trExpl) {
        out[code] = {
          ...(trQ ? { question: trQ } : {}),
          ...(trOpts && trOpts.length > 0 ? { options: trOpts } : {}),
          ...(trExpl ? { explanation: trExpl, solution: trExpl } : {}),
        };
      }
    }
    if (Object.keys(out).length > 0) {
      normalizedTranslations = out;
    }
  }

  // textDiagram: prefer explicit field; fall back to plain string diagram values
  const rawDiagram = raw.diagram ?? null;
  const textDiagram: string | undefined =
    raw.textDiagram ??
    (typeof rawDiagram === "string" &&
    !rawDiagram.startsWith("http") &&
    !rawDiagram.startsWith("data:")
      ? rawDiagram
      : undefined);

  return {
    id: raw.id,
    question: questionText,
    options: finalOptions,
    answer: finalAnswer,
    solution: coerceQuestionText(raw.explanation ?? raw.solution ?? ""),
    explanation: coerceQuestionText(raw.explanation),
    type: raw.questionType ?? raw.type,
    textDiagram,
    diagram: normalizeDiagram(raw),
    diagramId: raw.diagramId ?? null,
    difficulty: raw.difficulty ?? undefined,
    topicId: raw.topicId ?? undefined,
    topicName: raw.topicName ?? undefined,
    ...(normalizedTranslations ? { translations: normalizedTranslations } : {}),
    chapterId: raw.chapterId,
    subjectId: raw.subjectId,
    boardId: raw.boardId,
    standardId: raw.standardId,
    ...(raw.questionCode ? { questionCode: String(raw.questionCode) } : {}),
    ...(raw.qualityRank !== undefined ? { qualityRank: Number(raw.qualityRank) } : {}),
    ...(raw.qualityScore !== undefined ? { qualityScore: Number(raw.qualityScore) } : {}),
    ...(raw.marks !== undefined ? { marks: Number(raw.marks) } : {}),
    ...(raw.chapterName ? { chapterName: raw.chapterName } : {}),
    ...(raw.subjectName ? { subjectName: raw.subjectName } : {}),
  } as Question & Record<string, any>;
}

// ─────────────────────────────────────────────────────────────────────────────
// OTP auth (student login — unchanged)
// ─────────────────────────────────────────────────────────────────────────────

async function otpReq<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(OTP_BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const msg = await r.text().catch(() => "");
    throw new Error(`OTP error ${r.status}: ${msg}`);
  }
  return r.json() as Promise<T>;
}

export interface OtpSendResult {
  success: boolean;
  message?: string;
}

export interface OtpUserProfile {
  name?: string;
  boardId?: string;
  boardName?: string;
  standardId?: string;
  standardName?: string;
  preferredLanguage?: string;
  preferredLanguages?: string[];
}

export interface OtpVerifyResult {
  success: boolean;
  name?: string;
  email?: string;
  token?: string;
  message?: string;
  profile?: OtpUserProfile;
  user?: OtpUserProfile;
}

export const otpApi = {
  sendOtp: (email: string) => otpReq<OtpSendResult>("/send-otp", { email }),
  verifyOtp: (email: string, otp: string) =>
    otpReq<OtpVerifyResult>("/verify-otp", { email, otp }),
  saveProfile: (email: string, profile: OtpUserProfile) =>
    otpReq<{ success: boolean }>("/save-profile", { email, ...profile }),
  getProfile: (email: string) =>
    otpReq<OtpUserProfile & { success?: boolean }>("/get-profile", { email }),
};

// ─────────────────────────────────────────────────────────────────────────────
// SMS OTP — phone number login
// Swap in Firebase Phone Auth or a real SMS gateway in Layer 2.
// ─────────────────────────────────────────────────────────────────────────────

export interface SmsOtpSendResult {
  success: boolean;
  message?: string;
}

export interface SmsOtpVerifyResult {
  success: boolean;
  message?: string;
  name?: string;
  phone?: string;
}

export const smsOtpApi = {
  /** Send OTP to a phone number (E.164 format, e.g. +919876543210) */
  sendOtp: (phone: string): Promise<SmsOtpSendResult> =>
    otpReq<SmsOtpSendResult>("/send-otp", { email: phone }),

  /** Verify the OTP received on the phone */
  verifyOtp: (phone: string, otp: string): Promise<SmsOtpVerifyResult> =>
    otpReq<SmsOtpVerifyResult>("/verify-otp", { email: phone, otp }),
};

// ─────────────────────────────────────────────────────────────────────────────
// Local Express backend (student profile storage)
// ─────────────────────────────────────────────────────────────────────────────

function getLocalBase(): string {
  // Use the local API for profile and payment operations during development.
  return process.env.EXPO_PUBLIC_LOCAL_API_URL ?? YUNORA_BASE;
}

async function localReq<T>(path: string, init?: RequestInit): Promise<T> {
  const cleanPath = path.startsWith("/api/")
    ? path.slice(4)
    : path.startsWith("/")
      ? path
      : `/${path}`;
  const url = getLocalBase() + cleanPath;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000); // 3 s timeout
  try {
    const token = await getYunoraToken();
    const headers: Record<string, string> = { "Content-Type": "application/json", ...init?.headers as any };
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
    const r = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers,
    });
    if (!r.ok) {
      const msg = await r.text().catch(() => "");
      throw new Error(`API error ${r.status}: ${msg}`);
    }
    return r.json() as Promise<T>;
  } finally {
    clearTimeout(timer);
  }
}

export interface UserProfile {
  email: string;
  name?: string | null;
  phone?: string | null;
  preferredLanguage?: string | null;
  preferredLanguages?: string[] | null;
  boardId?: string | null;
  boardName?: string | null;
  standardId?: string | null;
  standardName?: string | null;
  activePlanId?: string | null;
  activePlanName?: string | null;
  clearBoardStandard?: boolean;
}

export const localApi = {
  getProfile: (identifier: string) =>
    localReq<UserProfile>(
      `/user/profile?email=${encodeURIComponent(identifier)}`,
    ).catch(() => null),
  saveProfile: (profile: UserProfile) =>
    localReq<{ success: boolean }>("/user/profile", {
      method: "POST",
      body: JSON.stringify(profile),
    }).catch(() => ({ success: true })),
};

// ─────────────────────────────────────────────────────────────────────────────
// App settings
// ─────────────────────────────────────────────────────────────────────────────

export interface AppSettings {
  aiApiKey?: string;
  razorpayKey?: string;
  razorpayKeyId?: string;
  paymentGateway?: string;
  premiumPrice?: number;
  premiumCurrency?: string;
  appName?: string;
  [key: string]: unknown;
}

// ─────────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────
// Real Curriculum Cache (storing actual API responses only)
// ─────────────────────────────────────────────────────────────────────────────
const REAL_SUBJECTS_CACHE_PREFIX = "@edu:real_subjects_cache:";
const REAL_CHAPTERS_CACHE_PREFIX = "@edu:real_chapters_cache:";
const _realSubjectsMemory = new Map<string, Subject[]>();
const _realChaptersMemory = new Map<string, Chapter[]>();

export function getCachedSubjects(boardId?: string | null, standardId?: string | null): Subject[] | undefined {
  if (!boardId || !standardId) return undefined;
  const cacheKey = `${boardId}:${standardId}`;
  if (_realSubjectsMemory.has(cacheKey)) {
    return _realSubjectsMemory.get(cacheKey);
  }

  if (typeof window !== "undefined" && window.localStorage) {
    try {
      const raw = window.localStorage.getItem(REAL_SUBJECTS_CACHE_PREFIX + cacheKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          _realSubjectsMemory.set(cacheKey, parsed);
          return parsed;
        }
      }
    } catch {}
  }

  return undefined;
}

export function getCachedChapters(subId?: string | null): Chapter[] | undefined {
  if (!subId) return undefined;
  if (_realChaptersMemory.has(subId)) {
    return _realChaptersMemory.get(subId);
  }

  if (typeof window !== "undefined" && window.localStorage) {
    try {
      const raw = window.localStorage.getItem(REAL_CHAPTERS_CACHE_PREFIX + subId);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          _realChaptersMemory.set(subId, parsed);
          return parsed;
        }
      }
    } catch {}
  }

  return undefined;
}

// ─────────────────────────────────────────────────────────────────────────────
// Main edu API — curriculum data, generation, chat & questions
// ─────────────────────────────────────────────────────────────────────────────

export const eduApi = {
  getSettings: () =>
    req<AppSettings>("/settings").catch(() => ({
      appName: "Knowledge Park",
    })),

  getCachedSubjects,
  getCachedChapters,

  // ── Curriculum hierarchy — Yunora backend ──────────────────────────────

  getBoards: () =>
    yunoraList<Board>("/boards").then((items) =>
      items.map((b) => ({ id: b.id, name: b.name, code: (b as any).code })),
    ),

  getStandards: (boardId: string) =>
    yunoraList<Standard>("/standards", { boardId }).then((items) =>
      items.map((s) => ({ id: s.id, name: s.name, level: (s as any).level })),
    ),

  getSubjects: async (boardId: string, stdId: string): Promise<Subject[]> => {
    const cacheKey = `${boardId}:${stdId}`;
    try {
      const items = await yunoraList<Subject>("/subjects", { boardId, standardId: stdId });
      const mapped: Subject[] = items.map((s) => ({
        id: s.id,
        name: s.name,
        code: (s as any).code,
      }));

      _realSubjectsMemory.set(cacheKey, mapped);
      if (typeof window !== "undefined" && window.localStorage) {
        try { window.localStorage.setItem(REAL_SUBJECTS_CACHE_PREFIX + cacheKey, JSON.stringify(mapped)); } catch {}
      }
      AsyncStorage.setItem(REAL_SUBJECTS_CACHE_PREFIX + cacheKey, JSON.stringify(mapped)).catch(() => {});

      return mapped;
    } catch {
      return getCachedSubjects(boardId, stdId) ?? [];
    }
  },

  getChapters: async (_boardId: string, _stdId: string, subId: string): Promise<Chapter[]> => {
    try {
      const items = await yunoraList<Chapter>("/chapters", { subjectId: subId });
      const mapped: Chapter[] = items.map((c) => ({
        id: c.id,
        name: c.name,
        order: (c as any).orderIndex ?? (c as any).order,
      }));

      mapped.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      _realChaptersMemory.set(subId, mapped);
      if (typeof window !== "undefined" && window.localStorage) {
        try { window.localStorage.setItem(REAL_CHAPTERS_CACHE_PREFIX + subId, JSON.stringify(mapped)); } catch {}
      }
      AsyncStorage.setItem(REAL_CHAPTERS_CACHE_PREFIX + subId, JSON.stringify(mapped)).catch(() => {});
      return mapped;
    } catch {
      return getCachedChapters(subId) ?? [];
    }
  },

  getTopics: (
    _boardId: string,
    _stdId: string,
    _subId: string,
    chapId: string,
  ) =>
    yunoraList<Topic>("/topics", { chapterId: chapId }).then((items) =>
      items.map((t) => ({
        id: t.id,
        name: t.name,
        description: (t as any).description,
      })),
    ),

  // ── Question generation & AI ──────────────────────────────────────────

  getTopicDetails: (params: {
    board: string;
    standard: string;
    subject: string;
    chapter: string;
    topic: string;
  }) =>
    yunoraReq<Record<string, unknown>>("/curriculum/topic-details", {
      method: "POST",
      body: JSON.stringify(params),
    }),

  chat: async (params: {
    message: string;
    context?: string;
    boardId?: string;
    standardId?: string;
    subjectId?: string;
    chapterId?: string;
    topicId?: string;
    history?: any[];
    boardName?: string;
    standardName?: string;
    subjectName?: string;
    chapterName?: string;
    topicName?: string;
    studentName?: string;
    systemPrompt?: string;
    imageUrl?: string;
  }) => {
    const response = await postTutorChat({
      message: params.message,
      systemPrompt:
        params.systemPrompt ||
        [
          "You are Knowledge Park AI Tutor for GSEB & CBSE students.",
          params.boardName ? `Board: ${params.boardName}` : "",
          params.standardName ? `Class: ${params.standardName}` : "",
          params.subjectName ? `Subject: ${params.subjectName}` : "",
          params.chapterName ? `Chapter: ${params.chapterName}` : "",
          params.topicName ? `Topic: ${params.topicName}` : "",
          params.studentName ? `Student: ${params.studentName}` : "",
          params.context ? `Context: ${params.context}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
      history: params.history,
      imageUrl: params.imageUrl,
    });
    return { response };
  },

  generateQuestions: (params: {
    board: string;
    standard: string;
    subject: string;
    chapter: string;
    topic?: string;
    language?: string;
    options: { mode: "mcq"; count: number; seed?: number; difficulty?: string };
    freshQuestions?: boolean;
  }) =>
    yunoraReq<Record<string, unknown>>("/generate-questions", {
      method: "POST",
      body: JSON.stringify({ ...params, freshQuestions: true }),
    }),

  submitTest: (params: {
    studentName: string;
    board: string;
    standard: string;
    subject: string;
    score: number;
    totalQuestions: number;
    timestamp: string;
  }) =>
    yunoraReq<void>("/test/submit", {
      method: "POST",
      body: JSON.stringify(params),
    }),

  saveQuestions: (params: {
    boardId: string;
    standardId: string;
    subjectId: string;
    chapterId: string;
    topicId?: string;
    questions: Question[];
  }) =>
    yunoraReq<void>("/questions/save", {
      method: "POST",
      body: JSON.stringify(params),
    }),

  getSavedQuestions: (filters?: { topicId?: string; chapterId?: string }) => {
    const qs = filters
      ? "?" +
        Object.entries(filters)
          .filter(([, v]) => !!v)
          .map(([k, v]) => `${k}=${encodeURIComponent(v!)}`)
          .join("&")
      : "";
    return req<Question[]>(`/questions${qs}`);
  },

  // ── Fetch pre-saved questions from Yunora question bank ────────────────
  getBankQuestions: (filters: {
    boardId?: string;
    standardId?: string;
    subjectId?: string;
    chapterId?: string;
    topicId?: string;
    lang?: string;
    langs?: string;
    limit?: number;
    difficulty?: string;
    random?: boolean;
    hideTotal?: boolean;
    includeSeen?: boolean;
  }): Promise<Question[]> => {
    const params: Record<string, string> = {};
    if (filters.boardId) params.boardId = filters.boardId;
    if (filters.standardId) params.standardId = filters.standardId;
    if (filters.subjectId) params.subjectId = filters.subjectId;
    if (filters.chapterId) params.chapterId = filters.chapterId;
    if (filters.topicId) params.topicId = filters.topicId;
    if (filters.lang && filters.lang !== "en") params.lang = filters.lang;
    if (filters.langs) params.langs = filters.langs;
    if (filters.limit && filters.limit > 0) params.limit = String(filters.limit);
    if (filters.difficulty) params.difficulty = filters.difficulty;
    if (filters.random) params.random = "1";
    if (filters.hideTotal) params.hideTotal = "1";
    if (filters.includeSeen) params.includeSeen = "1";
    return yunoraList<any>("/questions", params).then((items) => {
      // Deduplicate only when both question text AND option contents match (or same record id)
      const seenIds = new Set<string>();
      const seenKeys = new Set<string>();
      const unique = items.filter((raw: any) => {
        if (raw?.id !== undefined && raw?.id !== null) {
          const idKey = String(raw.id);
          if (seenIds.has(idKey)) return false;
          seenIds.add(idKey);
        }
        const qText = coerceQuestionText(raw?.question).trim().toLowerCase();
        if (!qText) return false;
        const optsSig = Array.isArray(raw?.options)
          ? raw.options.map((o: unknown) => coerceQuestionText(o).trim().toLowerCase()).sort().join("|")
          : String(raw?.options ?? "").trim().toLowerCase();
        const key = `${qText}::${optsSig}`;
        if (seenKeys.has(key)) return false;
        seenKeys.add(key);
        return true;
      });
      return unique.map(normalizeYunoraQuestion);
    });
  },

  getQualityCards: async (filters: {
    boardId?: string;
    standardId?: string;
    subjectId?: string;
    chapterId?: string;
    topicId?: string;
    lang?: string;
    difficulty?: string;
    search?: string;
    perCard?: number;
    cardCount?: number;
    includeSeen?: boolean;
  }): Promise<{
    cards: Array<{
      cardIndex: number;
      label: string;
      tier: string;
      minScore: number;
      maxScore: number;
      avgScore: number;
      questions: Array<Question & { qualityRank?: number; questionCode?: string; chapterName?: string; subjectName?: string }>;
    }>;
    perCard: number;
    cardCount: number;
    totalAvailable: number;
    totalShown: number;
    allSeen: boolean;
  }> => {
    const params: Record<string, string> = {};
    if (filters.boardId) params.boardId = filters.boardId;
    if (filters.standardId) params.standardId = filters.standardId;
    if (filters.subjectId) params.subjectId = filters.subjectId;
    if (filters.chapterId) params.chapterId = filters.chapterId;
    if (filters.topicId) params.topicId = filters.topicId;
    if (filters.lang && filters.lang !== "en") params.lang = filters.lang;
    if (filters.difficulty) params.difficulty = filters.difficulty;
    if (filters.search?.trim()) params.search = filters.search.trim();
    if (filters.perCard) params.perCard = String(filters.perCard);
    if (filters.cardCount) params.cardCount = String(filters.cardCount);
    if (filters.includeSeen) params.includeSeen = "1";
    const qs = new URLSearchParams(params).toString();
    const res = await yunoraReq<any>(`/questions/quality-cards?${qs}`);
    return {
      cards: Array.isArray(res?.cards)
        ? res.cards.map((c: any) => ({
            ...c,
            questions: Array.isArray(c?.questions) ? c.questions.map(normalizeYunoraQuestion) : [],
          }))
        : [],
      perCard: Number(res?.perCard || filters.perCard || 5),
      cardCount: Number(res?.cardCount || 0),
      totalAvailable: Number(res?.totalAvailable || 0),
      totalShown: Number(res?.totalShown || 0),
      allSeen: Boolean(res?.allSeen),
    };
  },

  commitSelectedQuestions: async (payload: {
    ids: Array<string | number>;
    lang?: string;
    subjectId?: string;
    chapterId?: string;
    topicId?: string;
  }): Promise<{ data: Question[]; committedCount: number }> => {
    const res = await yunoraReq<any>("/questions/commit-selected", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    emitQuotaUpdated();
    return {
      data: Array.isArray(res?.data) ? res.data.map(normalizeYunoraQuestion) : [],
      committedCount: Number(res?.committedCount || 0),
    };
  },

  resetSeenTopics: async (payload?: {
    topicId?: string | number | null;
    topicIds?: Array<string | number>;
    chapterIds?: Array<string | number>;
  }): Promise<{ success: boolean; message?: string }> => {
    return yunoraReq<{ success: boolean; message?: string }>("/student/seen/reset", {
      method: "POST",
      body: JSON.stringify(payload || {}),
    });
  },

  flagQuestion: async (payload: {
    questionId?: string | number | null;
    question: string;
    options?: string[];
    answer?: string;
    explanation?: string;
    subjectId?: string | number | null;
    subjectName?: string;
    chapterName?: string;
    topicName?: string;
    reason?: string;
    comment: string;
    source?: string;
  }): Promise<{
    success: boolean;
    targetKey: string;
    questionId?: number | null;
    usersReportedCount: number;
    reportsCount: number;
  }> => {
    return yunoraReq("/questions/flag", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
};


// ─────────────────────────────────────────────────────────────────────────────
// Subscription API (Plans, Register, Verify)
// ─────────────────────────────────────────────────────────────────────────────

export interface SubscriptionPlan {
  id: string | number;
  name: string;
  price: number;
  questionLimit: number;
}

export interface RegisterPayload {
  name: string;
  email: string;
  password: string;
  planId: string | number;
}

export interface RegisterResponse {
  token: string;
  user: any;
  order: {
    id: string;
    amount: number;
    currency: string;
  };
}

export interface VerifyPaymentPayload {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
  email?: string;
  activePlanId?: string;
  activePlanName?: string;
}

export interface PlanUsageLogEntry {
  id: number | string;
  action: string;
  questionsConsumed: number;
  questionsUsedAfter: number;
  questionsRemainingAfter: number | null;
  subjectId?: string | number | null;
  chapterId?: string | number | null;
  topicId?: string | number | null;
  usedAt: string;
}

export interface SubscriptionDetails {
  planId: number | string;
  planName: string;
  accessScope?: "all" | "board" | "standard" | "subject" | "chapter";
  unlockedBoardIds?: string[];
  unlockedStandardIds?: string[];
  unlockedSubjectIds?: string[];
  unlockedChapterIds?: string[];
  boardId?: string | number | null;
  standardId?: string | number | null;
  subjectId?: string | number | null;
  chapterId?: string | number | null;
  questionLimit: number | null;
  questionsUsed: number;
  questionsRemaining: number | null;
  isActive: boolean;
  isExpired: boolean;
  isQuotaExhausted?: boolean;
  daysRemaining: number;
  purchasedAt?: string | null;
  activatedAt?: string | null;
  expireAt?: string | null;
  lastUsedAt?: string | null;
  orderId?: string | null;
  paymentId?: string | null;
  amountPaid?: number | null;
  currency?: string | null;
}

export interface PaymentOrderDetails {
  orderId: string;
  paymentId?: string;
  amount: number;
  currency: string;
  status: string;
  planName?: string;
  paidAt?: string;
}

export interface SubscriptionStatusResponse {
  hasActivePlan: boolean;
  isPurchaseDone: boolean;
  isExpired: boolean;
  isQuotaExhausted?: boolean;
  reason?: "NO_ACTIVE_PLAN" | "PLAN_EXPIRED" | "QUOTA_EXCEEDED" | null;
  daysRemaining: number;
  subscription: SubscriptionDetails | null;
  lastOrder: PaymentOrderDetails | null;
  usageLogs?: PlanUsageLogEntry[];
  totalPaidOrders: number;
}

export interface PaymentHistoryItem {
  id: number | string;
  razorpayOrderId: string;
  razorpayPaymentId?: string;
  amount: number;
  currency: string;
  status: string;
  planName?: string;
  paidAt?: any;
}

export const subscriptionApi = {
  getPlans: () =>
    fetch(`${YUNORA_BASE}/plans`, { headers: { "Content-Type": "application/json" } })
      .then((r) => (r.ok ? r.json() : { data: [] }))
      .then((res) => (Array.isArray(res) ? res : res?.data ?? [])),
  getStatus: () =>
    yunoraReq<SubscriptionStatusResponse>("/payments/status"),
  getHistory: () =>
    yunoraReq<any>("/payments/history").then((res) =>
      Array.isArray(res) ? res : res?.data ?? []
    ),
  createOrder: (payload: {
    planId: string | number;
    boardId?: string | number | null;
    standardId?: string | number | null;
    subjectId?: string | number | null;
    chapterId?: string | number | null;
    promoCode?: string;
  }) =>
    yunoraReq<{
      id: string | null;
      orderId: string;
      amount: number;
      amountInPaise?: number;
      currency: string;
      keyId?: string;
      isFreeActivation?: boolean;
      paid?: boolean;
    }>("/payments/create-order", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  checkOrder: (orderId: string) =>
    yunoraReq<{
      paid: boolean;
      failed?: boolean;
      failureReason?: string | null;
      paymentId?: string | null;
      orderId: string;
      subscriptionStatus?: SubscriptionStatusResponse;
    }>("/payments/check-order", {
      method: "POST",
      body: JSON.stringify({ orderId }),
    }),
  register: (payload: RegisterPayload) =>
    yunoraReq<RegisterResponse>("/students/register", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  verifyPayment: (_token: string, payload: VerifyPaymentPayload) =>
    yunoraReq<{ success: boolean; message?: string; subscriptionStatus?: SubscriptionStatusResponse }>("/payments/verify", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};

// ─────────────────────────────────────────────────────────────────────────────
// AI Extractor, Solver, Translation & Analytics API
// ─────────────────────────────────────────────────────────────────────────────

export const aiExtApi = {
  extractFromText: (text: string, mode: "full" | "quick" = "full") =>
    yunoraReq<any>("/ai/extract-from-text", {
      method: "POST",
      body: JSON.stringify({ text, mode }),
    }),
  importExtracted: (payload: {
    chapters?: any[];
    topics?: any[];
    questions?: any[];
  }) =>
    yunoraReq<any>("/ai/import-extracted", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  solveMissingAnswers: (questions: any[]) =>
    yunoraReq<any>("/ai/solve-missing-answers", {
      method: "POST",
      body: JSON.stringify({ questions }),
    }),
  batchTranslateQuestions: (questions: any[], targetLanguage: string) =>
    yunoraReq<any>("/ai/batch-translate-questions", {
      method: "POST",
      body: JSON.stringify({ questions, targetLanguage }),
    }),
  getAiProviders: () => yunoraReq<any>("/ai-providers"),
  getPaymentSettings: () => yunoraReq<any>("/settings/payment"),
  getAnalyticsOverview: () => yunoraReq<any>("/analytics/overview"),
  getCurrentUser: () => yunoraReq<any>("/auth/me"),
};
