export interface Language {
  code: string;
  name: string;
  native: string;
}

export const LANGUAGES: Language[] = [
  { code: 'en', name: 'English', native: 'English' },
  { code: 'hi', name: 'Hindi', native: 'हिन्दी' },
  { code: 'gu', name: 'Gujarati', native: 'ગુજરાતી' },
  { code: 'mr', name: 'Marathi', native: 'मराठी' },
  { code: 'bn', name: 'Bengali', native: 'বাংলা' },
  { code: 'ta', name: 'Tamil', native: 'தமிழ்' },
  { code: 'te', name: 'Telugu', native: 'తెలుగు' },
  { code: 'kn', name: 'Kannada', native: 'ಕನ್ನಡ' },
  { code: 'ml', name: 'Malayalam', native: 'മലയാളം' },
  { code: 'pa', name: 'Punjabi', native: 'ਪੰਜਾਬੀ' },
  { code: 'ur', name: 'Urdu', native: 'اردو' },
];

export const MAX_PREFERRED_LANGUAGES = 2;

const VALID_LANGUAGE_CODES = new Set(LANGUAGES.map((l) => l.code));

export function normalizePreferredLanguages(
  input: unknown,
  max = MAX_PREFERRED_LANGUAGES,
): string[] {
  const rawList = Array.isArray(input)
    ? input
    : typeof input === 'string' && input.trim()
      ? input.split(',')
      : [];
  const unique: string[] = [];
  for (const item of rawList) {
    const code = String(item ?? '').trim().toLowerCase();
    if (!code || !VALID_LANGUAGE_CODES.has(code) || unique.includes(code)) continue;
    unique.push(code);
    if (unique.length >= max) break;
  }
  return unique;
}

export function getAllowedLanguages(preferredLanguages?: string[] | null): Language[] {
  const normalized = normalizePreferredLanguages(preferredLanguages);
  if (normalized.length === 0) return LANGUAGES;
  return normalized
    .map((code) => LANGUAGES.find((l) => l.code === code))
    .filter((l): l is Language => Boolean(l));
}

function splitIntoChunks(text: string, maxLen: number): string[] {
  const chunks: string[] = [];
  let current = '';
  const parts = text.split(/(?<=[.!?\n])\s+/);

  for (const part of parts) {
    const candidate = current ? current + ' ' + part : part;
    if (candidate.length <= maxLen) {
      current = candidate;
    } else {
      if (current) chunks.push(current);
      if (part.length > maxLen) {
        for (let i = 0; i < part.length; i += maxLen) {
          chunks.push(part.slice(i, i + maxLen));
        }
        current = '';
      } else {
        current = part;
      }
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export function detectTextLanguage(text: string): string {
  const txt = String(text || '');
  if (/[\u0A80-\u0AFF]/.test(txt)) return 'gu';
  if (/[\u0900-\u097F]/.test(txt)) return 'hi';
  if (/[\u0980-\u09FF]/.test(txt)) return 'bn';
  if (/[\u0B80-\u0BFF]/.test(txt)) return 'ta';
  if (/[\u0C00-\u0C7F]/.test(txt)) return 'te';
  if (/[\u0C80-\u0CFF]/.test(txt)) return 'kn';
  if (/[\u0D00-\u0D7F]/.test(txt)) return 'ml';
  if (/[\u0A00-\u0A7F]/.test(txt)) return 'pa';
  if (/[\u0600-\u06FF]/.test(txt)) return 'ur';
  return 'en';
}

async function translateChunk(text: string, targetLang: string, sourceLang = 'en'): Promise<string> {
  if (!text.trim() || sourceLang === targetLang) return text;
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(sourceLang)}|${encodeURIComponent(targetLang)}`;
  const res = await fetch(url);
  const data = await res.json();
  const translated: string = data?.responseData?.translatedText ?? text;
  return translated;
}

export async function translateText(
  text: string,
  targetLang: string,
  onProgress?: (pct: number) => void,
  sourceLang?: string,
): Promise<string> {
  if (!text) return text;
  const resolvedSource = (sourceLang || detectTextLanguage(text)).trim().toLowerCase();
  const resolvedTarget = String(targetLang || 'en').trim().toLowerCase();
  if (!resolvedTarget || resolvedSource === resolvedTarget) return text;

  const protectedBlocks: string[] = [];
  const safeText = String(text).replace(
    /<diagram\b[\s\S]*?<\/diagram>|\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\$[^$\r\n]+?\$|\\\([\s\S]*?\\\)/gi,
    (match) => {
      const idx = protectedBlocks.push(match) - 1;
      return `[[BL_${idx}]]`;
    }
  );

  const chunks = splitIntoChunks(safeText, 450);
  const results: string[] = new Array(chunks.length);

  const BATCH = 3;
  for (let i = 0; i < chunks.length; i += BATCH) {
    const batch = chunks.slice(i, i + BATCH);
    const translated = await Promise.all(batch.map((c) => translateChunk(c, resolvedTarget, resolvedSource)));
    translated.forEach((t, j) => { results[i + j] = t; });
    onProgress?.(Math.min(100, Math.round(((i + BATCH) / chunks.length) * 100)));
    if (i + BATCH < chunks.length) {
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  return results
    .join(' ')
    .replace(/\[\[\s*BL_(\d+)\s*\]\]/gi, (_, idx) => protectedBlocks[Number(idx)] ?? '');
}
