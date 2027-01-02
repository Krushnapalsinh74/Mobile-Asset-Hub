import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  clearAuthSession,
  exchangeStudentToken,
  getStudentAiStatus,
  localApi,
  onQuotaUpdated,
  otpApi,
  setStudentSessionIdentity,
  StudentAiStatus,
  subscriptionApi,
  SubscriptionStatusResponse,
  type SubscriptionPlan,
} from '@/services/api';
import { normalizePreferredLanguages } from '@/services/translate';
import React, { createContext, useContext, useEffect, useState } from 'react';
import { Platform } from 'react-native';

export interface LastStudied {
  subjectId: string;
  subjectName: string;
  chapterId?: string;
  chapterName?: string;
  topicId?: string;
  topicName?: string;
  timestamp: number;
}

export interface SubjectProgress {
  explored: number;
  total: number;
}

export interface TestQuestionSnapshot {
  questionId?: string;
  question: string;
  options?: string[];
  answer?: string;
  userAnswer?: string;
  isCorrect?: boolean;
  solution?: string;
  explanation?: string;
  tip?: string;
  translations?: Record<string, {
    question?: string;
    options?: string[];
    explanation?: string;
    solution?: string;
  }>;
}

export interface TestResult {
  id?: string;
  subjectId?: string;
  subjectName: string;
  chapterId?: string;
  chapterName?: string;
  mode: string;
  langs?: string[];
  score: number;
  total: number;
  percentage: number | null;
  timestamp: number;
  questions?: TestQuestionSnapshot[];
}

export interface PdfQuestionSnapshot {
  questionId?: string;
  question: string;
  options?: string[];
  answer?: string;
  solution?: string;
  explanation?: string;
  marks?: number;
  chapterName?: string;
  translations?: Record<string, {
    question?: string;
    options?: string[];
    explanation?: string;
    solution?: string;
  }>;
}

export interface DownloadedPdfRecord {
  id: string;
  title: string;
  subjectId?: string;
  subjectName: string;
  chapterName?: string;
  audienceMode?: 'student' | 'teacher';
  language?: string;
  languages?: string[];
  questionCount: number;
  totalMarks?: number;
  answerKeyMode?: 'none' | 'key_end' | 'solutions_end' | 'inline';
  columnLayout?: 'single' | 'double';
  timestamp: number;
  questions: PdfQuestionSnapshot[];
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp?: number;
  imageUri?: string;
}

export interface ChatSession {
  id?: string;
  subjectName: string;
  topicName?: string;
  chapterName?: string;
  timestamp: number;
  messages?: ChatMessage[];
  lastMessage?: string;
  language?: string;
}

export interface SavedQuestion {
  id: string;
  questionId?: string;
  question: string;
  options?: string[];
  answer?: string;
  solution?: string;
  explanation?: string;
  tip?: string;
  subjectName: string;
  chapterName?: string;
  correctOptionIndex: number;
  savedAt: number;
}

export interface MistakeQuestion {
  id: string;
  questionId?: string;
  question: string;
  options?: string[];
  answer?: string;
  solution?: string;
  explanation?: string;
  userAnswer?: string;
  subjectName?: string;
  chapterName?: string;
  timestamp: number;
}

interface AppState {
  studentName: string | null;
  studentEmail: string | null;
  boardId: string | null;
  boardName: string | null;
  standardId: string | null;
  standardName: string | null;
  preferredLanguages: string[];
  lastStudied: LastStudied | null;
  subjectProgress: Record<string, SubjectProgress>;
  testHistory: TestResult[];
  pdfHistory: DownloadedPdfRecord[];
  chatHistory: ChatSession[];
  savedQuestions: SavedQuestion[];
  mistakeQuestions: MistakeQuestion[];
  isLoaded: boolean;
  plans: SubscriptionPlan[];
  activePlanId: string | null;
  unlockedSubjects: (string | number)[];
}

interface AppContextValue extends AppState {
  setStudent: (name: string, email: string) => Promise<void>;
  setBoard: (id: string, name: string) => Promise<void>;
  setStandard: (id: string, name: string) => Promise<void>;
  applyLoginSession: (
    name: string,
    email: string,
    profile?: {
      boardId?: string | null;
      boardName?: string | null;
      standardId?: string | null;
      standardName?: string | null;
      preferredLanguages?: string[] | null;
      activePlanId?: string | null;
    } | null
  ) => Promise<boolean>;
  setBoardAndStandard: (
    bId: string,
    bName: string,
    sId: string,
    sName: string,
    preferredLanguages?: string[]
  ) => Promise<void>;
  setPreferredLanguages: (langs: string[]) => Promise<void>;
  clearBoardAndStandard: () => Promise<void>;
  setLastStudied: (data: LastStudied) => Promise<void>;
  setSubjectTotal: (subjectId: string, total: number) => Promise<void>;
  incrementExplored: (subjectId: string) => Promise<void>;
  addTestResult: (result: TestResult) => Promise<void>;
  addPdfDownload: (record: DownloadedPdfRecord) => Promise<void>;
  addChatSession: (session: ChatSession) => Promise<void>;
  deleteChatSession: (idOrTimestamp: string | number) => Promise<void>;
  saveQuestion: (q: SavedQuestion) => Promise<void>;
  unsaveQuestion: (id: string) => Promise<void>;
  recordMistakes: (mistakes: MistakeQuestion[]) => Promise<void>;
  removeMistake: (id: string) => Promise<void>;
  clearMistakes: () => Promise<void>;
  clearAll: () => Promise<void>;
  isPremium: boolean;
  activePlanId: string | null;
  subscriptionStatus: SubscriptionStatusResponse | null;
  subscriptionVerified: boolean;
  refreshSubscription: () => Promise<SubscriptionStatusResponse | null>;
  aiStatus: StudentAiStatus | null;
  refreshAiStatus: () => Promise<StudentAiStatus | null>;
  setActivePlan: (planId: string) => Promise<void>;
  isSubjectUnlocked: (subjectId: string | number) => boolean;
  unlockSubject: (subjectId: string | number) => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

const KEYS = {
  studentName: '@edu:studentName',
  studentEmail: '@edu:studentEmail',
  boardId: '@edu:boardId',
  boardName: '@edu:boardName',
  standardId: '@edu:standardId',
  standardName: '@edu:standardName',
  preferredLanguages: '@edu:preferredLanguages',
  lastStudied: '@edu:lastStudied',
  subjectProgress: '@edu:subjectProgress',
  testHistory: '@edu:testHistory',
  pdfHistory: '@edu:pdfHistory',
  chatHistory: '@edu:chatHistory',
  savedQuestions: '@edu:savedQuestions',
  mistakeQuestions: '@edu:mistakeQuestions',
  activePlanId: '@edu:activePlanId',
  unlockedSubjects: '@edu:unlockedSubjects',
};

function parse<T>(s: string | null, fallback: T): T {
  try { return s ? JSON.parse(s) : fallback; } catch { return fallback; }
}

function getInitialSyncString(key: string, fallback: string | null = null): string | null {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
    try {
      const val = window.localStorage.getItem(key);
      if (val !== null) return val;
    } catch { }
  }
  return fallback;
}

function getInitialSync<T>(key: string, fallback: T): T {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
    try {
      const val = window.localStorage.getItem(key);
      if (val !== null) return parse(val, fallback);
    } catch { }
  }
  return fallback;
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AppState>(() => {
    const defaultBoardId = getInitialSyncString(KEYS.boardId, null);
    const defaultBoardName = getInitialSyncString(KEYS.boardName, null);
    const defaultStdId = getInitialSyncString(KEYS.standardId, null);
    const defaultStdName = getInitialSyncString(KEYS.standardName, null);

    return {
      studentName: getInitialSyncString(KEYS.studentName, null),
      studentEmail: getInitialSyncString(KEYS.studentEmail, null),
      boardId: defaultBoardId,
      boardName: defaultBoardName,
      standardId: defaultStdId,
      standardName: defaultStdName,
      preferredLanguages: normalizePreferredLanguages(getInitialSync(KEYS.preferredLanguages, [])),
      lastStudied: getInitialSync(KEYS.lastStudied, null),
      subjectProgress: getInitialSync(KEYS.subjectProgress, {}),
      testHistory: getInitialSync(KEYS.testHistory, []),
      pdfHistory: getInitialSync(KEYS.pdfHistory, []),
      chatHistory: getInitialSync(KEYS.chatHistory, []),
      savedQuestions: getInitialSync(KEYS.savedQuestions, []),
      mistakeQuestions: getInitialSync(KEYS.mistakeQuestions, []),
      isLoaded: Platform.OS === 'web',
      plans: [],
      activePlanId: getInitialSyncString(KEYS.activePlanId, null),
      unlockedSubjects: getInitialSync(KEYS.unlockedSubjects, []),
    };
  });

  const [subscriptionStatus, setSubscriptionStatus] = useState<SubscriptionStatusResponse | null>(null);
  const [subscriptionVerified, setSubscriptionVerified] = useState<boolean>(false);
  const [aiStatus, setAiStatus] = useState<StudentAiStatus | null>(null);

  const refreshAiStatus = async (overrideEmail?: string | null): Promise<StudentAiStatus | null> => {
    try {
      const targetEmail = overrideEmail ?? state.studentEmail ?? (await AsyncStorage.getItem(KEYS.studentEmail));
      if (!targetEmail) {
        setAiStatus(null);
        return null;
      }
      const res = await getStudentAiStatus();
      setAiStatus(res ?? null);
      return res ?? null;
    } catch {
      return null;
    }
  };

  const refreshSubscription = async (overrideEmail?: string | null, overrideName?: string | null): Promise<SubscriptionStatusResponse | null> => {
    try {
      const targetEmail = overrideEmail ?? state.studentEmail ?? (await AsyncStorage.getItem(KEYS.studentEmail));
      const targetName = overrideName ?? state.studentName ?? (await AsyncStorage.getItem(KEYS.studentName));
      if (!targetEmail) {
        setSubscriptionStatus(null);
        setAiStatus(null);
        setSubscriptionVerified(true);
        return null;
      }
      setStudentSessionIdentity(targetEmail, targetName);
      const [status, aiRes] = await Promise.all([
        subscriptionApi.getStatus(),
        getStudentAiStatus().catch(() => null),
      ]);
      setSubscriptionStatus(status ?? null);
      if (aiRes) setAiStatus(aiRes);
      if (status?.hasActivePlan && status.subscription?.planId) {
        await AsyncStorage.setItem(KEYS.activePlanId, String(status.subscription.planId));
        setState(s => ({ ...s, activePlanId: String(status.subscription?.planId) }));
      } else {
        await AsyncStorage.removeItem(KEYS.activePlanId);
        setState(s => ({ ...s, activePlanId: null, unlockedSubjects: [] }));
      }
      return status ?? null;
    } catch {
      return null;
    } finally {
      setSubscriptionVerified(true);
    }
  };

  useEffect(() => {
    const unsubQuota = onQuotaUpdated(() => {
      refreshSubscription().catch(() => { });
    });

    AsyncStorage.multiGet(Object.values(KEYS)).then(async (pairs) => {
      const map: Record<string, string | null> = {};
      pairs.forEach(([k, v]) => { map[k] = v; });
      const loadedEmail = map[KEYS.studentEmail] ?? state.studentEmail;
      const loadedName = map[KEYS.studentName] ?? state.studentName;
      if (loadedEmail) {
        setStudentSessionIdentity(loadedEmail, loadedName);
      }
      setState((prev) => ({
        studentName: map[KEYS.studentName] ?? prev.studentName,
        studentEmail: map[KEYS.studentEmail] ?? prev.studentEmail,
        boardId: map[KEYS.boardId] ?? prev.boardId,
        boardName: map[KEYS.boardName] ?? prev.boardName,
        standardId: map[KEYS.standardId] ?? prev.standardId,
        standardName: map[KEYS.standardName] ?? prev.standardName,
        preferredLanguages: map[KEYS.preferredLanguages] !== undefined && map[KEYS.preferredLanguages] !== null
          ? normalizePreferredLanguages(parse(map[KEYS.preferredLanguages], prev.preferredLanguages))
          : prev.preferredLanguages,
        lastStudied: parse(map[KEYS.lastStudied], prev.lastStudied),
        subjectProgress: parse(map[KEYS.subjectProgress], prev.subjectProgress),
        testHistory: parse(map[KEYS.testHistory], prev.testHistory),
        pdfHistory: parse(map[KEYS.pdfHistory], prev.pdfHistory),
        chatHistory: parse(map[KEYS.chatHistory], prev.chatHistory),
        savedQuestions: parse(map[KEYS.savedQuestions], prev.savedQuestions),
        mistakeQuestions: parse(map[KEYS.mistakeQuestions], prev.mistakeQuestions),
        activePlanId: null,
        unlockedSubjects: [],
        isLoaded: true,
        plans: prev.plans,
      }));
      await refreshSubscription(loadedEmail, loadedName);
    });

    subscriptionApi.getPlans()
      .then(fetchedPlans => {
        setState(s => ({ ...s, plans: fetchedPlans }));
      })
      .catch(() => {
        setState(s => ({ ...s, plans: [] }));
      });

    return () => { unsubQuota(); };
  }, []);

  const setStudent = async (name: string, email: string) => {
    setSubscriptionVerified(false);
    await AsyncStorage.multiSet([[KEYS.studentName, name], [KEYS.studentEmail, email]]);
    await exchangeStudentToken(email, name).catch(() => { });
    setState(s => ({ ...s, studentName: name, studentEmail: email }));
    localApi.saveProfile({ email, name }).catch(() => { });
    otpApi.saveProfile(email, { name }).catch(() => { });
    await refreshSubscription(email, name);
  };

  const applyLoginSession = async (
    name: string,
    email: string,
    profile?: {
      boardId?: string | null;
      boardName?: string | null;
      standardId?: string | null;
      standardName?: string | null;
      preferredLanguages?: string[] | null;
      activePlanId?: string | null;
    } | null
  ): Promise<boolean> => {
    const hasProfileBoard = Boolean(profile?.boardId && profile?.standardId);
    const nextBoardId = hasProfileBoard ? String(profile!.boardId) : null;
    const nextBoardName = hasProfileBoard ? String(profile!.boardName || '') : null;
    const nextStdId = hasProfileBoard ? String(profile!.standardId) : null;
    const nextStdName = hasProfileBoard ? String(profile!.standardName || '') : null;
    const nextLangs = normalizePreferredLanguages(profile?.preferredLanguages);
    const nextPlanId = profile?.activePlanId ? String(profile.activePlanId) : null;

    const toSet: Array<[string, string]> = [
      [KEYS.studentName, name],
      [KEYS.studentEmail, email],
    ];
    const toRemove: string[] = [];

    if (hasProfileBoard) {
      toSet.push(
        [KEYS.boardId, nextBoardId!],
        [KEYS.boardName, nextBoardName!],
        [KEYS.standardId, nextStdId!],
        [KEYS.standardName, nextStdName!]
      );
    } else {
      toRemove.push(KEYS.boardId, KEYS.boardName, KEYS.standardId, KEYS.standardName);
    }
    if (nextLangs.length > 0) {
      toSet.push([KEYS.preferredLanguages, JSON.stringify(nextLangs)]);
    } else {
      toRemove.push(KEYS.preferredLanguages);
    }
    if (nextPlanId) {
      toSet.push([KEYS.activePlanId, nextPlanId]);
    } else {
      toRemove.push(KEYS.activePlanId);
    }

    setSubscriptionVerified(false);
    await AsyncStorage.multiSet(toSet);
    if (toRemove.length > 0) {
      await AsyncStorage.multiRemove(toRemove);
      if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
        try {
          toRemove.forEach((k) => window.localStorage.removeItem(k));
        } catch { }
      }
    }

    await exchangeStudentToken(email, name).catch(() => { });

    setState(s => ({
      ...s,
      studentName: name,
      studentEmail: email,
      boardId: nextBoardId,
      boardName: nextBoardName,
      standardId: nextStdId,
      standardName: nextStdName,
      preferredLanguages: nextLangs,
      activePlanId: null,
      unlockedSubjects: [],
    }));

    localApi.saveProfile({ email, name }).catch(() => { });
    otpApi.saveProfile(email, { name }).catch(() => { });
    await refreshSubscription(email, name);
    return hasProfileBoard;
  };

  const setBoardAndStandard = async (
    bId: string,
    bName: string,
    sId: string,
    sName: string,
    preferredLanguages?: string[]
  ) => {
    const normalizedLangs = preferredLanguages !== undefined
      ? normalizePreferredLanguages(preferredLanguages)
      : state.preferredLanguages;
    const pairs: Array<[string, string]> = [
      [KEYS.boardId, String(bId)],
      [KEYS.boardName, String(bName)],
      [KEYS.standardId, String(sId)],
      [KEYS.standardName, String(sName)],
    ];
    if (preferredLanguages !== undefined) {
      pairs.push([KEYS.preferredLanguages, JSON.stringify(normalizedLangs)]);
    }
    await AsyncStorage.multiSet(pairs);
    const email = state.studentEmail ?? '';
    setState(s => ({
      ...s,
      boardId: String(bId),
      boardName: String(bName),
      standardId: String(sId),
      standardName: String(sName),
      preferredLanguages: normalizedLangs,
    }));
    if (email) {
      await localApi.saveProfile({
        email,
        boardId: String(bId),
        boardName: String(bName),
        standardId: String(sId),
        standardName: String(sName),
        ...(normalizedLangs.length > 0
          ? { preferredLanguages: normalizedLangs, preferredLanguage: normalizedLangs[0] }
          : {}),
      });
      otpApi.saveProfile(email, {
        boardId: String(bId),
        boardName: String(bName),
        standardId: String(sId),
        standardName: String(sName),
        ...(normalizedLangs.length > 0
          ? { preferredLanguages: normalizedLangs, preferredLanguage: normalizedLangs[0] }
          : {}),
      }).catch(() => { });
    }
  };

  const setPreferredLanguages = async (langs: string[]) => {
    const normalizedLangs = normalizePreferredLanguages(langs);
    await AsyncStorage.setItem(KEYS.preferredLanguages, JSON.stringify(normalizedLangs));
    const email = state.studentEmail ?? '';
    setState(s => ({ ...s, preferredLanguages: normalizedLangs }));
    if (email && normalizedLangs.length > 0) {
      await localApi.saveProfile({
        email,
        preferredLanguages: normalizedLangs,
        preferredLanguage: normalizedLangs[0],
      });
      otpApi.saveProfile(email, {
        preferredLanguages: normalizedLangs,
        preferredLanguage: normalizedLangs[0],
      }).catch(() => { });
    }
  };

  const clearBoardAndStandard = async () => {
    const keysToClear = [KEYS.boardId, KEYS.boardName, KEYS.standardId, KEYS.standardName];
    await AsyncStorage.multiRemove(keysToClear);
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      try {
        keysToClear.forEach((k) => window.localStorage.removeItem(k));
      } catch { }
    }
    const email = state.studentEmail ?? '';
    setState(s => ({
      ...s,
      boardId: null,
      boardName: null,
      standardId: null,
      standardName: null,
    }));
    if (email) {
      await localApi.saveProfile({ email, clearBoardStandard: true });
    }
  };

  const setBoard = async (id: string, name: string) => {
    await AsyncStorage.multiSet([[KEYS.boardId, String(id)], [KEYS.boardName, String(name)]]);
    setState(s => {
      const email = s.studentEmail ?? '';
      localApi.saveProfile({ email, boardId: id, boardName: name }).catch(() => { });
      otpApi.saveProfile(email, { boardId: id, boardName: name }).catch(() => { });
      return { ...s, boardId: id, boardName: name };
    });
  };

  const setStandard = async (id: string, name: string) => {
    await AsyncStorage.multiSet([[KEYS.standardId, String(id)], [KEYS.standardName, String(name)]]);
    setState(s => {
      const email = s.studentEmail ?? '';
      localApi.saveProfile({ email, standardId: id, standardName: name }).catch(() => { });
      otpApi.saveProfile(email, { standardId: id, standardName: name }).catch(() => { });
      return { ...s, standardId: id, standardName: name };
    });
  };

  const setLastStudied = async (data: LastStudied) => {
    await AsyncStorage.setItem(KEYS.lastStudied, JSON.stringify(data));
    setState(s => ({ ...s, lastStudied: data }));
  };

  const setSubjectTotal = async (subjectId: string, total: number) => {
    setState(s => {
      const next = {
        ...s.subjectProgress,
        [subjectId]: { explored: s.subjectProgress[subjectId]?.explored ?? 0, total },
      };
      AsyncStorage.setItem(KEYS.subjectProgress, JSON.stringify(next));
      return { ...s, subjectProgress: next };
    });
  };

  const incrementExplored = async (subjectId: string) => {
    setState(s => {
      const current = s.subjectProgress[subjectId] ?? { explored: 0, total: 1 };
      const next = {
        ...s.subjectProgress,
        [subjectId]: { ...current, explored: Math.min(current.explored + 1, current.total) },
      };
      AsyncStorage.setItem(KEYS.subjectProgress, JSON.stringify(next));
      return { ...s, subjectProgress: next };
    });
  };

  const addTestResult = async (result: TestResult) => {
    setState(s => {
      const next = [result, ...s.testHistory].slice(0, 50);
      try {
        AsyncStorage.setItem(KEYS.testHistory, JSON.stringify(next)).catch(() => {
          const compact = next.map((item, idx) => (idx >= 15 ? { ...item, questions: undefined } : item));
          AsyncStorage.setItem(KEYS.testHistory, JSON.stringify(compact)).catch(() => { });
        });
      } catch { }
      return { ...s, testHistory: next };
    });
  };

  const addPdfDownload = async (record: DownloadedPdfRecord) => {
    setState(s => {
      const next = [record, ...s.pdfHistory].slice(0, 25);
      try {
        AsyncStorage.setItem(KEYS.pdfHistory, JSON.stringify(next)).catch(() => {
          const trimmed = next.slice(0, 12);
          AsyncStorage.setItem(KEYS.pdfHistory, JSON.stringify(trimmed)).catch(() => { });
        });
      } catch { }
      return { ...s, pdfHistory: next };
    });
  };

  const addChatSession = async (session: ChatSession) => {
    setState(s => {
      const idx = s.chatHistory.findIndex(
        cs => (session.id && cs.id && cs.id === session.id) || cs.timestamp === session.timestamp
      );
      let next: ChatSession[];
      if (idx >= 0) {
        next = [...s.chatHistory];
        next[idx] = { ...next[idx], ...session };
      } else {
        next = [session, ...s.chatHistory].slice(0, 50);
      }
      AsyncStorage.setItem(KEYS.chatHistory, JSON.stringify(next));
      return { ...s, chatHistory: next };
    });
  };

  const deleteChatSession = async (idOrTimestamp: string | number) => {
    setState(s => {
      const next = s.chatHistory.filter(
        cs => cs.id !== String(idOrTimestamp) && cs.timestamp !== idOrTimestamp
      );
      AsyncStorage.setItem(KEYS.chatHistory, JSON.stringify(next));
      return { ...s, chatHistory: next };
    });
  };

  const saveQuestion = async (q: SavedQuestion) => {
    setState(s => {
      if (s.savedQuestions.find(sq => sq.id === q.id)) return s;
      const next = [q, ...s.savedQuestions].slice(0, 300);
      AsyncStorage.setItem(KEYS.savedQuestions, JSON.stringify(next));
      return { ...s, savedQuestions: next };
    });
  };

  const unsaveQuestion = async (id: string) => {
    setState(s => {
      const next = s.savedQuestions.filter(q => q.id !== id);
      AsyncStorage.setItem(KEYS.savedQuestions, JSON.stringify(next));
      return { ...s, savedQuestions: next };
    });
  };

  const recordMistakes = async (mistakes: MistakeQuestion[]) => {
    setState(s => {
      const existingIds = new Set(s.mistakeQuestions.map(m => m.id));
      const newItems = mistakes.filter(m => !existingIds.has(m.id));
      const next = [...newItems, ...s.mistakeQuestions].slice(0, 500);
      AsyncStorage.setItem(KEYS.mistakeQuestions, JSON.stringify(next));
      return { ...s, mistakeQuestions: next };
    });
  };

  const removeMistake = async (id: string) => {
    setState(s => {
      const next = s.mistakeQuestions.filter(m => m.id !== id);
      AsyncStorage.setItem(KEYS.mistakeQuestions, JSON.stringify(next));
      return { ...s, mistakeQuestions: next };
    });
  };

  const clearMistakes = async () => {
    await AsyncStorage.removeItem(KEYS.mistakeQuestions);
    setState(s => ({ ...s, mistakeQuestions: [] }));
  };

  const setActivePlan = async (planId: string) => {
    await AsyncStorage.setItem(KEYS.activePlanId, planId);
    setState(s => ({ ...s, activePlanId: planId }));
  };


  const isPremium = Boolean(
    subscriptionStatus?.hasActivePlan &&
    (subscriptionStatus.subscription?.questionsRemaining === null ||
      subscriptionStatus.subscription?.questionsRemaining === undefined ||
      subscriptionStatus.subscription.questionsRemaining > 0)
  );

  const isSubjectUnlocked = (subjectId: string | number) => {
    if (!isPremium || !subscriptionStatus?.subscription) {
      return false;
    }
    const sub = subscriptionStatus.subscription;
    const scope = sub.accessScope || 'all';
    if (scope === 'all') {
      return true;
    }
    if (scope === 'board') {
      const unlockedBoards = sub.unlockedBoardIds || (sub.boardId ? [String(sub.boardId)] : []);
      if (unlockedBoards.length === 0) return true;
      return state.boardId ? unlockedBoards.map(String).includes(String(state.boardId)) : true;
    }
    if (scope === 'standard') {
      const unlockedStds = sub.unlockedStandardIds || (sub.standardId ? [String(sub.standardId)] : []);
      if (unlockedStds.length === 0) return true;
      return state.standardId ? unlockedStds.map(String).includes(String(state.standardId)) : true;
    }
    // For 'subject' and 'chapter', unlock the matching subject card
    const sId = String(subjectId);
    const unlocked = sub.unlockedSubjectIds || (sub.subjectId ? [String(sub.subjectId)] : []);
    return unlocked.map(String).includes(sId);
  };

  const unlockSubject = async (_subjectId: string | number) => {
    await refreshSubscription();
  };

  const clearAll = async () => {
    try {
      const { signOut } = await import('firebase/auth');
      const { firebaseAuth } = await import('@/services/firebase');
      await signOut(firebaseAuth).catch(() => { });
    } catch { }
    clearAuthSession();
    await AsyncStorage.multiRemove(Object.values(KEYS));
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      try {
        Object.values(KEYS).forEach((k) => window.localStorage.removeItem(k));
      } catch { }
    }
    setSubscriptionStatus(null);
    setAiStatus(null);
    setSubscriptionVerified(true);
    setState({
      studentName: null, studentEmail: null, boardId: null, boardName: null,
      standardId: null, standardName: null, preferredLanguages: [], lastStudied: null, subjectProgress: {},
      testHistory: [], pdfHistory: [], chatHistory: [], savedQuestions: [], mistakeQuestions: [],
      isLoaded: true, plans: state.plans, activePlanId: null, unlockedSubjects: [],
    });
  };

  return (
    <AppContext.Provider value={{
      ...state, setStudent, applyLoginSession, setBoard, setStandard, setBoardAndStandard, setPreferredLanguages, clearBoardAndStandard, setLastStudied,
      setSubjectTotal, incrementExplored, addTestResult, addPdfDownload, addChatSession,
      deleteChatSession,
      saveQuestion, unsaveQuestion, recordMistakes, removeMistake, clearMistakes,
      clearAll, isPremium, setActivePlan,
      subscriptionStatus, subscriptionVerified, refreshSubscription, aiStatus, refreshAiStatus, isSubjectUnlocked, unlockSubject,
    }}>
      {children}
    </AppContext.Provider>
  );
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}
