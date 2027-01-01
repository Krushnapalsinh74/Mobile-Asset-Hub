import { useApp } from '@/context/AppContext';
import { useColors } from '@/hooks/useColors';
import { eduApi, getId } from '@/services/api';
import type { Topic } from '@/services/api';
import { getAllowedLanguages, translateText } from '@/services/translate';
import { saveQuestions } from '@/store/questionStore';
import { Ionicons } from '@expo/vector-icons';
import { useQueries } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const DIAGRAM_KEYWORDS =
  /\b(diagram|circuit|triangle|rectangle|square|circle|angle|parallel|perpendicular|polygon|geometry|coordinate|graph|ray|lens|mirror|prism|force|vector|velocity|wave|cell|membrane|chromosome|dna|bond|molecule|structure|figure|orbital|refract|reflect|bisect|congruent|similar|hypotenuse|altitude|median|electric|magnetic|field|flux)\b/i;

async function generateDiagramsForQuestions(
  questions: any[],
  board: string,
  standard: string,
  subject: string,
  chapter: string,
): Promise<any[]> {
  const candidates = questions
    .map((q, i) => ({ q, i }))
    .filter(({ q }) => DIAGRAM_KEYWORDS.test(String(q?.question ?? '')));

  if (candidates.length === 0) return questions;

  const prompt = [
    'Generate ASCII text diagrams for quiz questions where a diagram genuinely helps understanding.',
    'Rules: use only plain ASCII chars (-, |, /, \\, +, *, =, >, <, ^, arrows like --> or <--). Max 8 lines per diagram. No markdown code fences.',
    'Return ONLY valid JSON (no extra text): an array where each entry is {"index":<number>,"diagram":"<ascii text>"}.',
    'Only include entries where a visual genuinely aids the question. Skip purely text-based questions.',
    '',
    'Questions:',
    ...candidates.map(({ q, i }) => `${i}. ${String(q.question).slice(0, 200)}`),
  ].join('\n');

  try {
    const res = await (eduApi as any).chat({
      message: prompt,
      history: [],
      board,
      standard,
      filters: { subject, chapter },
    });

    const text = String(
      (res as any)?.response ??
      (res as any)?.message ??
      (res as any)?.content ??
      '',
    ).trim();

    const match = text.match(/\[[\s\S]*\]/);
    if (!match) return questions;

    const entries: { index: number; diagram: string }[] = JSON.parse(match[0]);
    const result = questions.map(q => ({ ...q }));
    for (const { index, diagram } of entries) {
      if (result[index] && typeof diagram === 'string' && diagram.trim()) {
        result[index] = { ...result[index], textDiagram: diagram.trim() };
      }
    }
    return result;
  } catch {
    return questions;
  }
}

const MARKS_OPTIONS = [1, 2, 3, 4];

type Difficulty = 'easy' | 'medium' | 'hard' | 'advanced';

const DIFFICULTY_OPTIONS: { value: Difficulty; label: string; icon: string; color: string }[] = [
  { value: 'easy',     label: 'Easy',     icon: '😊', color: '#4F936C' },
  { value: 'medium',  label: 'Medium',   icon: '🔥', color: '#F59E0B' },
  { value: 'hard',    label: 'Hard',     icon: '💀', color: '#EF4444' },
  { value: 'advanced',label: 'Advanced', icon: '🚀', color: '#C85C3E' },
];

type ChapterConfig = {
  chapterId: string;
  chapterName: string;
  subjectId: string;
  subjectName: string;
  marksPerQ: number;
  difficulties: Difficulty[];
  difficultyBreakdown: Record<Difficulty, number>;
  expanded: boolean;
};

type TestBuildMode = 'chapter' | 'random';

function shuffleArray<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
  }
  return arr;
}

function allocateCountsByPercentage(
  total: number,
  activeDiffs: Difficulty[],
  pcts: Record<Difficulty, number>,
): Record<Difficulty, number> {
  const out: Record<Difficulty, number> = { easy: 0, medium: 0, hard: 0, advanced: 0 };
  if (total <= 0 || activeDiffs.length === 0) return out;

  const rawWeights = activeDiffs.map((d) => Math.max(0, Number(pcts[d]) || 0));
  const sumWeights = rawWeights.reduce((s, w) => s + w, 0);
  const weights = sumWeights > 0 ? rawWeights : activeDiffs.map(() => 1);
  const denom = weights.reduce((s, w) => s + w, 0);

  const floors = weights.map((w) => {
    const exact = (total * w) / denom;
    return { floor: Math.floor(exact), frac: exact - Math.floor(exact) };
  });

  let assigned = 0;
  floors.forEach((f, idx) => {
    out[activeDiffs[idx]!] = f.floor;
    assigned += f.floor;
  });

  let remaining = total - assigned;
  const order = floors
    .map((f, idx) => ({ idx, frac: f.frac }))
    .sort((a, b) => b.frac - a.frac);
  for (let k = 0; k < order.length && remaining > 0; k++) {
    const d = activeDiffs[order[k]!.idx]!;
    out[d] = (out[d] ?? 0) + 1;
    remaining--;
  }
  return out;
}

type TopicState = { selected: boolean };

function getChapterCount(cfg: ChapterConfig): number {
  return cfg.difficulties.reduce((s, d) => s + (cfg.difficultyBreakdown[d] ?? 0), 0);
}

export default function TestConfigScreen() {
  const {
    subjectId: paramSubjectId,
    subjectName: paramSubjectName,
    chapterId: paramChapterId,
    chapterName: paramChapterName,
    topicNamesByChapter: paramTopicNamesByChapter,
    wholeChapter: paramWholeChapter,
    topicId: paramTopicId,
    topicName: paramTopicName,
  } = useLocalSearchParams<{
    subjectId?: string;
    subjectName?: string;
    chapterId?: string;
    chapterName?: string;
    topicNamesByChapter?: string;
    wholeChapter?: string;
    topicId?: string;
    topicName?: string;
  }>();

  const { boardId, standardId, boardName, standardName, preferredLanguages } = useApp();
  const allowedLanguages = useMemo(
    () => getAllowedLanguages(preferredLanguages),
    [preferredLanguages],
  );
  const colors = useColors();
  const insets = useSafeAreaInsets();

  const chapterIds = useMemo(
    () => (paramChapterId ?? '').split(',').filter(Boolean),
    [paramChapterId],
  );
  const chapterNames = useMemo(
    () => (paramChapterName ?? '').split('|||').filter(Boolean),
    [paramChapterName],
  );
  const subjectIds = useMemo(
    () => (paramSubjectId ?? '').split(',').filter(Boolean),
    [paramSubjectId],
  );
  const subjectNames = useMemo(
    () => (paramSubjectName ?? '').split('|||').filter(Boolean),
    [paramSubjectName],
  );

  const presetTopicNamesByChapterIndex: string[][] = useMemo(() => {
    if (paramWholeChapter === '1') return chapterIds.map(() => []);
    if (paramTopicName) return [[paramTopicName]];
    if (paramTopicNamesByChapter) {
      return paramTopicNamesByChapter.split('::').map(chunk =>
        chunk.split('|||').filter(Boolean)
      );
    }
    return chapterIds.map(() => []);
  }, [paramTopicNamesByChapter, paramWholeChapter, paramTopicName, chapterIds]);

  const [configs, setConfigs] = useState<Record<string, ChapterConfig>>(() => {
    const result: Record<string, ChapterConfig> = {};
    chapterIds.forEach((cid, i) => {
      const sid =
        subjectIds.length > 1
          ? (subjectIds[i] ?? subjectIds[0] ?? '')
          : (subjectIds[0] ?? '');
      const sname =
        subjectNames.length > 1
          ? (subjectNames[i] ?? subjectNames[0] ?? '')
          : (subjectNames[0] ?? '');
      result[cid] = {
        chapterId: cid,
        chapterName: chapterNames[i] ?? cid,
        subjectId: sid,
        subjectName: sname,
        marksPerQ: 1,
        difficulties: ['medium'],
        difficultyBreakdown: { easy: 3, medium: 5, hard: 3, advanced: 3 },
        expanded: false,
      };
    });
    return result;
  });

  const [topicStates, setTopicStates] = useState<Record<string, TopicState>>({});
  const [testMode, setTestMode] = useState<TestBuildMode>('chapter');
  const [randomTotalCount, setRandomTotalCount] = useState<number>(20);
  const [randomDifficulties, setRandomDifficulties] = useState<Difficulty[]>(['easy', 'medium', 'hard']);
  const [useRandomPercentages, setUseRandomPercentages] = useState<boolean>(false);
  const [randomPercentages, setRandomPercentages] = useState<Record<Difficulty, number>>({
    easy: 30,
    medium: 50,
    hard: 20,
    advanced: 0,
  });
  const [selectedLangs, setSelectedLangs] = useState<string[]>(() => [
    allowedLanguages[0]?.code ?? 'en',
  ]);
  useEffect(() => {
    const validCodes = new Set(allowedLanguages.map((l) => l.code));
    const filtered = selectedLangs.filter((c) => validCodes.has(c)).slice(0, 2);
    if (filtered.length === 0) {
      setSelectedLangs([allowedLanguages[0]?.code ?? 'en']);
    } else if (filtered.length !== selectedLangs.length) {
      setSelectedLangs(filtered);
    }
  }, [allowedLanguages]);

  function toggleQuizLanguage(code: string) {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setSelectedLangs((prev) => {
      if (prev.includes(code)) {
        if (prev.length <= 1) return prev;
        return prev.filter((c) => c !== code);
      }
      if (prev.length >= 2) {
        return [prev[1]!, code];
      }
      return [...prev, code];
    });
  }

  function selectBothQuizLanguages() {
    if (allowedLanguages.length < 2) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setSelectedLangs(allowedLanguages.slice(0, 2).map((l) => l.code));
  }
  const [timePreset, setTimePreset] = useState<'auto' | '5' | '10' | '15' | '30' | '60' | 'untimed' | 'custom'>('auto');
  const [customMinutes, setCustomMinutes] = useState('20');
  const [loading, setLoading] = useState(false);
  const [loadingMsg, setLoadingMsg] = useState('');
  const [error, setError] = useState('');

  const [resolvedChapterIds, setResolvedChapterIds] = useState<string[]>(chapterIds);
  const [resolving, setResolving] = useState(false);

  useEffect(() => {
    if (chapterIds.length > 0) {
      setResolvedChapterIds(chapterIds);
      return;
    }
    if (paramSubjectId) {
      router.replace({
        pathname: '/chapters',
        params: {
          subjectId: paramSubjectId,
          ...(paramSubjectName ? { subjectName: paramSubjectName } : {}),
          mode: 'test',
        },
      });
    } else {
      router.replace('/subjects');
    }
  }, [chapterIds, paramSubjectId, paramSubjectName]);

  const topicQueries = useQueries({
    queries: resolvedChapterIds.map((cid) => {
      const cfg = configs[cid] ?? {
        chapterId: cid,
        chapterName: cid,
        subjectId: paramSubjectId ?? '',
        subjectName: paramSubjectName ?? '',
        marksPerQ: 1,
        difficulties: ['medium'],
        difficultyBreakdown: { easy: 3, medium: 5, hard: 3, advanced: 3 },
        expanded: false,
      };
      return {
        queryKey: ['topics', boardId, standardId, cfg.subjectId, cid],
        queryFn: () => eduApi.getTopics(boardId!, standardId!, cfg.subjectId, cid),
        enabled: !!boardId && !!standardId && !!cfg.subjectId && cfg.expanded,
      };
    }),
  });

  const configList = resolvedChapterIds.map((cid) => configs[cid]).filter(Boolean) as ChapterConfig[];
  const totalQuestions = configList.reduce((s, c) => s + getChapterCount(c), 0);
  const totalMarks = configList.reduce((s, c) => s + getChapterCount(c) * c.marksPerQ, 0);
  const effectiveTotalQuestions = testMode === 'random' ? randomTotalCount : totalQuestions;
  const effectiveTotalMarks = testMode === 'random' ? randomTotalCount : totalMarks;
  const randomAllocatedCounts = useMemo(
    () =>
      useRandomPercentages
        ? allocateCountsByPercentage(randomTotalCount, randomDifficulties, randomPercentages)
        : null,
    [useRandomPercentages, randomTotalCount, randomDifficulties, randomPercentages],
  );
  const randomPctSum = useMemo(
    () => randomDifficulties.reduce((s, d) => s + (Math.max(0, Number(randomPercentages[d]) || 0)), 0),
    [randomDifficulties, randomPercentages],
  );

  function toggleRandomDifficulty(d: Difficulty) {
    Haptics.selectionAsync();
    setRandomDifficulties((prev) => {
      if (prev.includes(d)) {
        if (prev.length === 1) return prev;
        return prev.filter((x) => x !== d);
      }
      return [...prev, d];
    });
  }

  function applyEqualRandomPercentages(diffs: Difficulty[] = randomDifficulties) {
    if (diffs.length === 0) return;
    Haptics.selectionAsync();
    const base = Math.floor(100 / diffs.length);
    const rem = 100 - base * diffs.length;
    const next: Record<Difficulty, number> = { easy: 0, medium: 0, hard: 0, advanced: 0 };
    diffs.forEach((d, idx) => {
      next[d] = base + (idx < rem ? 1 : 0);
    });
    setRandomPercentages(next);
  }

  function updateConfig(cid: string, patch: Partial<ChapterConfig>) {
    setConfigs((prev) => ({ ...prev, [cid]: { ...prev[cid]!, ...patch } }));
  }

  function toggleDifficulty(cid: string, d: Difficulty) {
    Haptics.selectionAsync();
    const cfg = configs[cid]!;
    const already = cfg.difficulties.includes(d);
    if (already) {
      if (cfg.difficulties.length === 1) return; // keep at least one
      updateConfig(cid, { difficulties: cfg.difficulties.filter(x => x !== d) });
    } else {
      updateConfig(cid, { difficulties: [...cfg.difficulties, d] });
    }
  }

  function adjustDifficultyCount(cid: string, d: Difficulty, delta: number) {
    Haptics.selectionAsync();
    const cfg = configs[cid]!;
    const current = cfg.difficultyBreakdown[d] ?? 3;
    const next = Math.max(1, Math.min(25, current + delta));
    updateConfig(cid, {
      difficultyBreakdown: { ...cfg.difficultyBreakdown, [d]: next },
    });
  }

  function setSingleCount(cid: string, val: number) {
    const cfg = configs[cid]!;
    const d = cfg.difficulties[0]!;
    updateConfig(cid, {
      difficultyBreakdown: { ...cfg.difficultyBreakdown, [d]: val },
    });
  }

  function setMarksPerQ(cid: string, m: number) {
    Haptics.selectionAsync();
    updateConfig(cid, { marksPerQ: m });
  }

  function toggleExpand(cid: string) {
    Haptics.selectionAsync();
    updateConfig(cid, { expanded: !configs[cid]?.expanded });
  }

  function toggleTopic(tid: string) {
    Haptics.selectionAsync();
    setTopicStates(prev => ({
      ...prev,
      [tid]: { selected: !(prev[tid]?.selected ?? true) },
    }));
  }

  function parseQuestionsFromResponse(res: unknown): { questions: any[]; serverActual?: number } {
    const r = res as any;
    const questions =
      r?.questions ??
      r?.data?.questions ??
      r?.result?.questions ??
      (Array.isArray(r) ? r : []);
    const serverActual: number | undefined =
      r?.actualMcqCount ?? r?.data?.actualMcqCount ?? undefined;
    return { questions, serverActual };
  }

  function filterMcq(qs: any[]): any[] {
    return qs.filter(q => Array.isArray(q?.options) && q.options.length >= 2);
  }

  const handleGenerate = async () => {
    if (resolvedChapterIds.length === 0 || configList.length === 0) {
      setError('No chapters selected.');
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setLoading(true);
    setLoadingMsg('Preparing questions…');
    setError('');

    try {
      const MAX_ATTEMPTS = 3;
      const chapterResults: any[][] = [];
      let allQuestions: any[] = [];
      let aiGeneratedResultsToSave: { cfg: ChapterConfig; questions: any[] }[] = [];

      const queryLang = selectedLangs.length === 1 ? selectedLangs[0]! : 'en';

      if (testMode === 'random') {
        const targetTotal = Math.max(1, Math.min(200, randomTotalCount || 20));
        const activeDiffs: Difficulty[] = randomDifficulties.length > 0 ? randomDifficulties : ['medium'];
        const activeTopicNames = presetTopicNamesByChapterIndex
          .flat()
          .map((t) => t.trim().toLowerCase())
          .filter(Boolean);

        setLoadingMsg(`🎲 Picking ${targetTotal} random question${targetTotal > 1 ? 's' : ''} across ${configList.length} chapter${configList.length > 1 ? 's' : ''}…`);

        let bankPool: any[] = [];
        try {
          const singleTopicId = paramTopicId && resolvedChapterIds.length === 1 ? paramTopicId : undefined;
          const randomFetchLimit = useRandomPercentages
            ? Math.min(200, Math.max(targetTotal * 2, targetTotal + 15))
            : Math.min(200, targetTotal + Math.min(10, Math.ceil(targetTotal * 0.25)));
          const rawBank = await eduApi.getBankQuestions({
            chapterId: resolvedChapterIds.join(','),
            ...(singleTopicId ? { topicId: singleTopicId } : {}),
            ...(activeDiffs.length === 1 ? { difficulty: activeDiffs[0] } : {}),
            lang: queryLang,
            langs: selectedLangs.join(','),
            random: true,
            limit: randomFetchLimit,
            hideTotal: true,
          });
          bankPool = filterMcq(rawBank);
          if (activeTopicNames.length > 0 && !singleTopicId && bankPool.length > 0) {
            const byTopic = bankPool.filter(
              (q) =>
                q.topicName &&
                activeTopicNames.some((tn) => String(q.topicName).toLowerCase().includes(tn)),
            );
            if (byTopic.length > 0) bankPool = byTopic;
          }
        } catch (err: any) {
          if (err?.status === 402) {
            router.replace('/payment' as any);
            return;
          }
          bankPool = [];
        }

        const normalizeDiff = (q: any): Difficulty => {
          const raw = String(q?.difficulty ?? 'medium').toLowerCase().trim();
          if (raw === 'easy' || raw === 'medium' || raw === 'hard' || raw === 'advanced') return raw;
          return 'medium';
        };
        const getQKey = (q: any) =>
          String(q?.question ?? '')
            .toLowerCase()
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 120);

        const picked: any[] = [];
        const usedKeys = new Set<string>();

        if (useRandomPercentages) {
          const targetByDiff = allocateCountsByPercentage(targetTotal, activeDiffs, randomPercentages);
          const buckets: Record<Difficulty, any[]> = { easy: [], medium: [], hard: [], advanced: [] };
          for (const q of shuffleArray(bankPool)) {
            const d = normalizeDiff(q);
            if (activeDiffs.includes(d)) buckets[d].push(q);
          }

          const shortfallByDiff: Partial<Record<Difficulty, number>> = {};
          for (const d of activeDiffs) {
            const want = targetByDiff[d] ?? 0;
            if (want <= 0) continue;
            const diffLabel = DIFFICULTY_OPTIONS.find((o) => o.value === d)?.label ?? d;
            let taken = 0;
            for (const q of buckets[d]) {
              if (taken >= want) break;
              const k = getQKey(q);
              if (!k || usedKeys.has(k)) continue;
              usedKeys.add(k);
              picked.push({ ...q, _difficulty: diffLabel });
              taken++;
            }
            if (taken < want) {
              shortfallByDiff[d] = want - taken;
            }
          }

          const shortfallEntries = Object.entries(shortfallByDiff) as [Difficulty, number][];
          if (shortfallEntries.length > 0) {
            setLoadingMsg('⚡ Generating remaining random questions to match your difficulty split…');
            await Promise.all(
              shortfallEntries.map(async ([diff, missingCount]) => {
                let remaining = missingCount;
                const shuffledConfigs = shuffleArray(configList);
                const diffLabel = DIFFICULTY_OPTIONS.find((o) => o.value === diff)?.label ?? diff;
                for (let ci = 0; ci < shuffledConfigs.length && remaining > 0; ci++) {
                  const cfg = shuffledConfigs[ci]!;
                  const reqCount = ci === shuffledConfigs.length - 1
                    ? remaining
                    : Math.max(1, Math.ceil(remaining / (shuffledConfigs.length - ci)));
                  const raw = await eduApi
                    .generateQuestions({
                      board: boardId ?? boardName ?? '',
                      standard: standardId ?? standardName ?? '',
                      subject: cfg.subjectName,
                      chapter: cfg.chapterName,
                      options: {
                        mode: 'mcq',
                        count: reqCount,
                        seed: Math.floor(Math.random() * 9_000_000) + ci * 137_003,
                        difficulty: diff,
                      },
                      freshQuestions: true,
                    })
                    .catch(() => ({} as Record<string, unknown>));
                  const { questions: rawBatch } = parseQuestionsFromResponse(raw);
                  const batch = filterMcq(rawBatch);
                  const addedForCfg: any[] = [];
                  for (const q of batch) {
                    if (remaining <= 0) break;
                    const k = getQKey(q);
                    if (!k || usedKeys.has(k)) continue;
                    usedKeys.add(k);
                    const enriched = { ...q, _difficulty: diffLabel };
                    picked.push(enriched);
                    addedForCfg.push(enriched);
                    remaining--;
                  }
                  if (addedForCfg.length > 0) {
                    aiGeneratedResultsToSave.push({ cfg, questions: addedForCfg });
                  }
                }
              }),
            );
          }
        } else {
          const matchingBank = shuffleArray(bankPool).filter((q) => activeDiffs.includes(normalizeDiff(q)));
          for (const q of matchingBank) {
            if (picked.length >= targetTotal) break;
            const k = getQKey(q);
            if (!k || usedKeys.has(k)) continue;
            usedKeys.add(k);
            const d = normalizeDiff(q);
            const diffLabel = DIFFICULTY_OPTIONS.find((o) => o.value === d)?.label ?? d;
            picked.push({ ...q, _difficulty: diffLabel });
          }

          let missing = targetTotal - picked.length;
          if (missing > 0) {
            setLoadingMsg(`⚡ Generating ${missing} more random question${missing > 1 ? 's' : ''}…`);
            const shuffledConfigs = shuffleArray(configList);
            for (let ci = 0; ci < shuffledConfigs.length && missing > 0; ci++) {
              const cfg = shuffledConfigs[ci]!;
              const pickedDiff = activeDiffs[ci % activeDiffs.length]!;
              const diffLabel = DIFFICULTY_OPTIONS.find((o) => o.value === pickedDiff)?.label ?? pickedDiff;
              const reqCount = ci === shuffledConfigs.length - 1
                ? missing
                : Math.max(1, Math.ceil(missing / (shuffledConfigs.length - ci)));
              const raw = await eduApi
                .generateQuestions({
                  board: boardId ?? boardName ?? '',
                  standard: standardId ?? standardName ?? '',
                  subject: cfg.subjectName,
                  chapter: cfg.chapterName,
                  options: {
                    mode: 'mcq',
                    count: reqCount,
                    seed: Math.floor(Math.random() * 9_000_000) + ci * 91_771,
                    difficulty: pickedDiff,
                  },
                  freshQuestions: true,
                })
                .catch(() => ({} as Record<string, unknown>));
              const { questions: rawBatch } = parseQuestionsFromResponse(raw);
              const batch = filterMcq(rawBatch);
              const addedForCfg: any[] = [];
              for (const q of batch) {
                if (missing <= 0) break;
                const k = getQKey(q);
                if (!k || usedKeys.has(k)) continue;
                usedKeys.add(k);
                const enriched = { ...q, _difficulty: diffLabel };
                picked.push(enriched);
                addedForCfg.push(enriched);
                missing--;
              }
              if (addedForCfg.length > 0) {
                aiGeneratedResultsToSave.push({ cfg, questions: addedForCfg });
              }
            }
          }
        }

        allQuestions = shuffleArray(picked).slice(0, targetTotal);
      } else {
      const chapterResultsList = await Promise.all(
        configList.map(async (cfg, chapterIdx) => {
          let resolvedTopicName: string | undefined;
          let resolvedTopicIds: string[] = [];

          if (cfg.expanded) {
            const topicQuery = topicQueries[chapterIdx];
            const loadedTopics: Topic[] = topicQuery?.data ?? [];
            const activeTopics = loadedTopics.filter(
              t => topicStates[getId(t)]?.selected !== false,
            );
            if (activeTopics.length > 0 && activeTopics.length < loadedTopics.length) {
              resolvedTopicName = activeTopics.map(t => t.name).join(', ');
              resolvedTopicIds = activeTopics.map(t => getId(t));
            }
          } else {
            const presetForChapter = presetTopicNamesByChapterIndex[chapterIdx] ?? [];
            if (presetForChapter.length > 0) {
              resolvedTopicName = presetForChapter.join(', ');
            }
            if (paramTopicId && resolvedChapterIds.length === 1) {
              resolvedTopicIds = [paramTopicId];
            }
          }

          const activeDiffs = cfg.difficulties.filter(
            d => (cfg.difficultyBreakdown[d] ?? 0) > 0,
          );
          const totalNeededForChapter = activeDiffs.reduce(
            (s, d) => s + Math.min(cfg.difficultyBreakdown[d] ?? 0, 25),
            0,
          );

          // ── Step 1: Fetch only what we need from the question bank ────────
          setLoadingMsg(`📚 Loading questions for "${cfg.chapterName}"…`);

          const pickedFromBank: any[] = [];
          const missingByDiff: Partial<Record<Difficulty, number>> = {};

          try {
            const singleTopicId = resolvedTopicIds.length === 1 ? resolvedTopicIds[0] : undefined;
            const bankFetchLimit = Math.min(
              200,
              activeDiffs.length === 1
                ? totalNeededForChapter + Math.min(6, Math.ceil(totalNeededForChapter * 0.25))
                : Math.max(totalNeededForChapter * 2, totalNeededForChapter + 10),
            );
            const bankQuestions = await eduApi.getBankQuestions({
              chapterId: cfg.chapterId,
              topicId: singleTopicId,
              ...(activeDiffs.length === 1 ? { difficulty: activeDiffs[0] } : {}),
              lang: queryLang,
              langs: selectedLangs.join(','),
              random: true,
              limit: bankFetchLimit,
              hideTotal: true,
            });

            let filtered = bankQuestions;
            if (resolvedTopicName && !singleTopicId && bankQuestions.length > 0) {
              const topicNameSet = resolvedTopicName
                .split(', ')
                .map(t => t.trim().toLowerCase());
              const byTopic = bankQuestions.filter(
                q => q.topicName &&
                  topicNameSet.some(t => q.topicName!.toLowerCase().includes(t)),
              );
              if (byTopic.length > 0) filtered = byTopic;
            }

            if (filtered.length > 0) {
              const byDiff: Record<string, any[]> = {};
              for (const q of filtered) {
                const d = String(q.difficulty ?? 'medium').toLowerCase().trim();
                (byDiff[d] ??= []).push(q);
              }

              const usedIds = new Set<string>();
              const getKey = (q: any) => String(q?.id ?? q?.question ?? '').slice(0, 120);

              for (const diff of activeDiffs) {
                const needed = Math.min(cfg.difficultyBreakdown[diff] ?? 0, 25);
                const diffLabel = DIFFICULTY_OPTIONS.find(o => o.value === diff)?.label ?? diff;
                const shuffled = shuffleArray(byDiff[diff] ?? []);
                let taken = 0;
                for (const q of shuffled) {
                  if (taken >= needed) break;
                  const k = getKey(q);
                  if (usedIds.has(k)) continue;
                  usedIds.add(k);
                  pickedFromBank.push({ ...q, _difficulty: diffLabel });
                  taken++;
                }
                if (taken < needed) {
                  missingByDiff[diff] = needed - taken;
                }
              }

              // Top up remaining shortfall from any other bank questions in this chapter before calling AI
              const totalStillMissing = Object.values(missingByDiff).reduce((s, n) => s + (n ?? 0), 0);
              if (totalStillMissing > 0) {
                const extras = shuffleArray(filtered).filter(q => !usedIds.has(getKey(q)));
                for (const diff of activeDiffs) {
                  let gap = missingByDiff[diff] ?? 0;
                  while (gap > 0 && extras.length > 0) {
                    const q = extras.shift()!;
                    const k = getKey(q);
                    if (usedIds.has(k)) continue;
                    usedIds.add(k);
                    const d = String(q.difficulty ?? diff).toLowerCase().trim();
                    const diffLabel = DIFFICULTY_OPTIONS.find(o => o.value === d)?.label ?? d;
                    pickedFromBank.push({ ...q, _difficulty: diffLabel });
                    gap--;
                  }
                  if (gap > 0) missingByDiff[diff] = gap;
                  else delete missingByDiff[diff];
                }
              }
            } else {
              for (const diff of activeDiffs) {
                missingByDiff[diff] = Math.min(cfg.difficultyBreakdown[diff] ?? 0, 25);
              }
            }
          } catch (err: any) {
            if (err?.status === 402) {
              throw err;
            }
            for (const diff of activeDiffs) {
              missingByDiff[diff] = Math.min(cfg.difficultyBreakdown[diff] ?? 0, 25);
            }
          }

          const shortfallDiffs = Object.keys(missingByDiff) as Difficulty[];
          if (shortfallDiffs.length === 0) {
            return pickedFromBank;
          }

          // ── Step 2: AI-generate ONLY the missing shortfall ────────────────
          setLoadingMsg(
            `⚡ Generating missing questions for "${cfg.chapterName}"…`,
          );

          const globalSeen = new Set<string>(
            pickedFromBank
              .map(q => String(q?.question ?? '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 120))
              .filter(Boolean),
          );

          const diffResults = await Promise.all(
            shortfallDiffs.map(async diff => {
              const needed = missingByDiff[diff] ?? 0;
              if (needed === 0) return [];

              const diffOpt = DIFFICULTY_OPTIONS.find(o => o.value === diff)!;
              const pool: any[] = [];
              const seen = new Set<string>();
              let attempts = 0;
              let serverHitLimit = false;

              while (pool.length < needed && attempts < MAX_ATTEMPTS && !serverHitLimit) {
                attempts++;
                const remaining = needed - pool.length;
                const raw = await eduApi
                  .generateQuestions({
                    board: boardId ?? boardName ?? '',
                    standard: standardId ?? standardName ?? '',
                    subject: cfg.subjectName,
                    chapter: cfg.chapterName,
                    ...(resolvedTopicName ? { topic: resolvedTopicName } : {}),
                    ...(queryLang && queryLang !== 'en' ? { language: queryLang } : {}),
                    options: {
                      mode: 'mcq',
                      count: remaining,
                      seed: Math.floor(Math.random() * 9_000_000) + attempts * 137_003,
                      difficulty: diff,
                    },
                    freshQuestions: true,
                  })
                  .catch(() => ({} as Record<string, unknown>));

                const { questions: rawBatch, serverActual } = parseQuestionsFromResponse(raw);
                const batch = filterMcq(rawBatch);

                if (serverActual !== undefined && serverActual < remaining) {
                  serverHitLimit = true;
                }

                let newInBatch = 0;
                for (const q of batch) {
                  const key = String(q?.question ?? '')
                    .toLowerCase()
                    .replace(/\s+/g, ' ')
                    .trim()
                    .slice(0, 120);
                  if (!key) continue;
                  if (!seen.has(key) && !globalSeen.has(key)) {
                    seen.add(key);
                    pool.push({ ...q, _difficulty: diffOpt.label });
                    newInBatch++;
                  }
                }

                if (batch.length > 0 && newInBatch === 0 && pool.length > 0) break;
              }

              return pool.slice(0, needed);
            }),
          );

          const allForChapter: any[] = [...pickedFromBank];
          for (const pool of diffResults) {
            for (const q of pool) {
              const key = String(q?.question ?? '')
                .toLowerCase()
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, 120);
              if (key && !globalSeen.has(key)) {
                globalSeen.add(key);
                allForChapter.push(q);
              }
            }
          }

          return allForChapter;
        }),
      );

      chapterResults.push(...chapterResultsList);
      allQuestions = chapterResults.flat();
      }

      if (allQuestions.length === 0) {
        setError('No MCQ questions could be generated. Try different chapters or a smaller count.');
        return;
      }

      // Skip blocking LLM diagram generation & MyMemory bulk translation loops so quiz opens immediately.
      // Existing DB diagrams and stored translations render immediately in /test-quiz.

      const sessionId = saveQuestions(allQuestions);

      const doLaunch = () => {
        const first = configList[0];
        if (!first) return;
        const resolvedMinutesParam =
          timePreset === 'untimed'
            ? '0'
            : timePreset === 'auto'
              ? ''
              : timePreset === 'custom'
                ? String(Math.min(300, Math.max(1, Number.parseInt(customMinutes, 10) || 20)))
                : timePreset;
        router.push({
          pathname: '/test-quiz' as any,
          params: {
            sessionId,
            subjectId: first.subjectId,
            subjectName: first.subjectName,
            chapterId: resolvedChapterIds.join(','),
            chapterName: resolvedChapterIds.map((cid) => configs[cid]?.chapterName || cid).join('|||'),
            mode: 'mcq',
            langs: selectedLangs.join(','),
            ...(resolvedMinutesParam !== '' ? { timeLimitMinutes: resolvedMinutesParam } : {}),
          },
        });
        const queryLang = selectedLangs.length === 1 ? selectedLangs[0]! : 'en';

      if (testMode === 'random') {
          aiGeneratedResultsToSave.forEach(({ cfg, questions: qs }) => {
            if (qs.length === 0) return;
            eduApi
              .saveQuestions({
                boardId: boardId ?? '',
                standardId: standardId ?? '',
                subjectId: cfg.subjectId,
                chapterId: cfg.chapterId,
                questions: qs as any[],
              })
              .catch(() => {});
          });
        } else {
          chapterResults.forEach((qs, i) => {
            const cfg = configList[i];
            if (!cfg || qs.length === 0) return;
            eduApi
              .saveQuestions({
                boardId: boardId ?? '',
                standardId: standardId ?? '',
                subjectId: cfg.subjectId,
                chapterId: cfg.chapterId,
                questions: qs as any[],
              })
              .catch(() => {});
          });
        }
      };

      if (allQuestions.length < effectiveTotalQuestions) {
        setLoading(false);
        setLoadingMsg('');
        Alert.alert(
          'Fewer Questions Available',
          `The API only has ${allQuestions.length} unique MCQ questions for this selection (you asked for ${effectiveTotalQuestions}).\n\nThe test will start with all ${allQuestions.length} available questions.`,
          [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Start Anyway', style: 'default', onPress: doLaunch },
          ],
        );
        return;
      }

      doLaunch();
    } catch (err: any) {
      if (err?.status === 402) {
        router.replace('/payment' as any);
        return;
      }
      setError('Failed to generate questions. Check your connection and try again.');
    } finally {
      setLoading(false);
      setLoadingMsg('');
    }
  };

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/chapters');
    }
  };

  const topPad = insets.top + (Platform.OS === 'web' ? 67 : 0) + 14;

  if (resolving) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.background, padding: 24, alignItems: 'center', justifyContent: 'center', gap: 14 }}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={{ color: colors.text, fontSize: 16, fontWeight: '700', textAlign: 'center' }}>
          Configuring practice test...
        </Text>
        <Text style={{ color: colors.mutedForeground, fontSize: 13, textAlign: 'center' }}>
          Loading curriculum questions for {paramChapterName || paramSubjectName || 'your topic'}
        </Text>
      </View>
    );
  }

  if (resolvedChapterIds.length === 0) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.background, padding: 24, alignItems: 'center', justifyContent: 'center' }}>
        <Ionicons name="documents-outline" size={48} color={colors.mutedForeground} />
        <Text style={{ color: colors.text, fontSize: 16, fontFamily: 'Inter_600SemiBold', fontWeight: '600', marginTop: 16, textAlign: 'center' }}>
          No chapters selected
        </Text>
        <Text style={{ color: colors.mutedForeground, fontSize: 13, fontFamily: 'Inter_400Regular', marginTop: 8, textAlign: 'center' }}>
          Choose a subject or chapter to configure your test.
        </Text>
        <View style={{ flexDirection: 'row', gap: 10, marginTop: 20 }}>
          <Pressable
            style={{ backgroundColor: colors.primary, paddingHorizontal: 20, paddingVertical: 12, borderRadius: 14 }}
            onPress={() => router.replace('/chapters')}
          >
            <Text style={{ color: '#FFF', fontWeight: '700' }}>Browse Chapters</Text>
          </Pressable>
          <Pressable
            style={{ backgroundColor: colors.secondary, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 20, paddingVertical: 12, borderRadius: 14 }}
            onPress={handleBack}
          >
            <Text style={{ color: colors.text, fontWeight: '600' }}>Go Back</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      {/* ── GRADIENT HEADER ── */}
      <LinearGradient
        colors={['#6B382C', '#C85C3E', '#C85C3E']}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={[styles.header, { paddingTop: topPad }]}
      >
        <View style={styles.headerBlob1} />
        <View style={styles.headerBlob2} />
        <View style={styles.headerRow}>
          <Pressable onPress={handleBack}>
            <View style={styles.backCircle}>
              <Ionicons name="arrow-back" size={20} color="#FFFFFF" />
            </View>
          </Pressable>
          <View style={{ flex: 1 }}>
            <Text style={styles.headerTitle}>Generate Test</Text>
            <Text style={styles.headerSub}>
              {resolvedChapterIds.length} chapter{resolvedChapterIds.length > 1 ? 's' : ''} · MCQ
            </Text>
          </View>
          <View style={styles.mcqBadge}>
            <Ionicons name="trophy-outline" size={14} color="#FFFFFF" />
            <Text style={styles.mcqBadgeText}>MCQ</Text>
          </View>
        </View>

        <View style={styles.statChips}>
          <View style={styles.statChip}>
            <Ionicons name="help-circle-outline" size={13} color="rgba(255,255,255,0.85)" />
            <Text style={styles.statChipText}>{effectiveTotalQuestions} Questions</Text>
          </View>
          <View style={styles.statChipDot} />
          <View style={styles.statChip}>
            <Ionicons name="star-outline" size={13} color="rgba(255,255,255,0.85)" />
            <Text style={styles.statChipText}>{effectiveTotalMarks} Marks</Text>
          </View>
          <View style={styles.statChipDot} />
          <View style={styles.statChip}>
            <Ionicons name="layers-outline" size={13} color="rgba(255,255,255,0.85)" />
            <Text style={styles.statChipText}>{resolvedChapterIds.length} Chapter{resolvedChapterIds.length > 1 ? 's' : ''}</Text>
          </View>
        </View>

        {presetTopicNamesByChapterIndex.some(arr => arr.length > 0) && paramWholeChapter !== '1' && (
          <View style={styles.topicScopePill}>
            <Ionicons name="bookmark-outline" size={12} color="rgba(255,255,255,0.9)" />
            <Text style={styles.topicScopeText} numberOfLines={1}>
              {presetTopicNamesByChapterIndex.flat().length === 1
                ? `Topic: ${presetTopicNamesByChapterIndex.flat()[0]}`
                : `${presetTopicNamesByChapterIndex.flat().length} topics selected`}
            </Text>
          </View>
        )}
      </LinearGradient>

      {/* ── SCROLLABLE CONTENT ── */}
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: insets.bottom + (Platform.OS === 'web' ? 34 : 0) + 100 },
        ]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {/* ── Test Generation Mode Switcher ── */}
        <View style={[styles.modeSwitcherWrap, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Pressable
            style={[
              styles.modeSwitcherTab,
              testMode === 'chapter' && { backgroundColor: colors.primary },
            ]}
            onPress={() => {
              Haptics.selectionAsync();
              setTestMode('chapter');
            }}
          >
            <Ionicons name="list-outline" size={15} color={testMode === 'chapter' ? '#FFF' : colors.mutedForeground} />
            <Text style={[styles.modeSwitcherText, { color: testMode === 'chapter' ? '#FFF' : colors.text }]}>
              By Chapter
            </Text>
          </Pressable>
          <Pressable
            style={[
              styles.modeSwitcherTab,
              testMode === 'random' && { backgroundColor: colors.primary },
            ]}
            onPress={() => {
              Haptics.selectionAsync();
              setTestMode('random');
            }}
          >
            <Ionicons name="shuffle-outline" size={15} color={testMode === 'random' ? '#FFF' : colors.mutedForeground} />
            <Text style={[styles.modeSwitcherText, { color: testMode === 'random' ? '#FFF' : colors.text }]}>
              Random Mix
            </Text>
          </Pressable>
        </View>

        {testMode === 'random' ? (
          <View style={[styles.chapterCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={styles.chapterTop}>
              <View style={[styles.numBadge, { backgroundColor: colors.primary + '15' }]}>
                <Ionicons name="shuffle" size={18} color={colors.primary} />
              </View>
              <View style={styles.chapterNameWrap}>
                <Text style={[styles.chapterName, { color: colors.text }]}>
                  Random Question Mix
                </Text>
                <Text style={[styles.chapterSubject, { color: colors.mutedForeground }]}>
                  Across {resolvedChapterIds.length} selected chapter{resolvedChapterIds.length > 1 ? 's' : ''}
                  {presetTopicNamesByChapterIndex.flat().length > 0 ? ` · ${presetTopicNamesByChapterIndex.flat().length} topic(s)` : ''}
                </Text>
              </View>
            </View>

            {/* Total Random Questions Needed */}
            <View style={[styles.controlRow, { borderTopColor: colors.border }]}>
              <Text style={[styles.controlLabel, { color: colors.text }]}>Total Questions</Text>
              <View style={styles.stepperWrap}>
                <Pressable
                  style={[styles.stepBtn, { backgroundColor: colors.secondary, borderColor: colors.border }]}
                  onPress={() => {
                    Haptics.selectionAsync();
                    setRandomTotalCount((prev) => Math.max(1, prev - 5));
                  }}
                >
                  <Ionicons name="remove" size={16} color={colors.text} />
                </Pressable>
                <TextInput
                  style={[styles.stepInput, { color: colors.text, borderColor: colors.primary + '60', backgroundColor: colors.primaryLight }]}
                  keyboardType="number-pad"
                  value={String(randomTotalCount)}
                  onChangeText={(t) => {
                    const n = parseInt(t.replace(/[^0-9]/g, ''), 10);
                    if (!isNaN(n)) setRandomTotalCount(Math.max(1, Math.min(200, n)));
                  }}
                  maxLength={3}
                  returnKeyType="done"
                  selectTextOnFocus
                />
                <Pressable
                  style={[styles.stepBtn, { backgroundColor: colors.secondary, borderColor: colors.border }]}
                  onPress={() => {
                    Haptics.selectionAsync();
                    setRandomTotalCount((prev) => Math.min(200, prev + 5));
                  }}
                >
                  <Ionicons name="add" size={16} color={colors.text} />
                </Pressable>
              </View>
            </View>

            {/* Quick Total Presets */}
            <View style={[styles.quickCountRow, { borderTopColor: colors.border }]}>
              {[10, 15, 20, 30, 50, 100].map((preset) => {
                const active = randomTotalCount === preset;
                return (
                  <Pressable
                    key={preset}
                    style={[
                      styles.quickCountChip,
                      {
                        backgroundColor: active ? colors.primary : colors.secondary,
                        borderColor: active ? colors.primary : colors.border,
                      },
                    ]}
                    onPress={() => {
                      Haptics.selectionAsync();
                      setRandomTotalCount(preset);
                    }}
                  >
                    <Text style={[styles.quickCountText, { color: active ? '#FFF' : colors.text }]}>
                      {preset} Qs
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {/* Difficulty Filter — multi-select */}
            <View style={[styles.controlRow, { borderTopColor: colors.border, flexWrap: 'wrap', gap: 8 }]}>
              <Text style={[styles.controlLabel, { color: colors.text }]}>Difficulty Filter</Text>
              <View style={styles.diffRow}>
                {DIFFICULTY_OPTIONS.map((d) => {
                  const active = randomDifficulties.includes(d.value);
                  return (
                    <Pressable
                      key={d.value}
                      style={[
                        styles.diffChip,
                        {
                          backgroundColor: active ? d.color + '22' : colors.secondary,
                          borderColor: active ? d.color : colors.border,
                          borderWidth: active ? 1.5 : 1,
                        },
                      ]}
                      onPress={() => toggleRandomDifficulty(d.value)}
                    >
                      <Text style={styles.diffChipIcon}>{d.icon}</Text>
                      <Text style={[styles.diffChipText, { color: active ? d.color : colors.mutedForeground, fontWeight: active ? '700' : '400' }]}>
                        {d.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* Optional Difficulty Percentage Split Toggle */}
            <Pressable
              style={[styles.topicsToggleRow, { borderTopColor: colors.border, justifyContent: 'space-between' }]}
              onPress={() => {
                Haptics.selectionAsync();
                setUseRandomPercentages((prev) => !prev);
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, flex: 1 }}>
                <Ionicons
                  name={useRandomPercentages ? 'pie-chart' : 'pie-chart-outline'}
                  size={16}
                  color={useRandomPercentages ? colors.primary : colors.mutedForeground}
                />
                <Text style={[styles.topicsToggleText, { color: useRandomPercentages ? colors.primary : colors.text }]}>
                  Difficulty % Mix (Optional)
                </Text>
              </View>
              <View style={[
                styles.optBadgePill,
                { backgroundColor: useRandomPercentages ? colors.primary : colors.secondary, borderColor: useRandomPercentages ? colors.primary : colors.border },
              ]}>
                <Text style={{ fontSize: 10, fontWeight: '700', color: useRandomPercentages ? '#FFF' : colors.mutedForeground }}>
                  {useRandomPercentages ? 'ON' : 'OFF'}
                </Text>
              </View>
            </Pressable>

            {useRandomPercentages && (
              <View style={[styles.breakdownSection, { borderTopColor: colors.border, backgroundColor: colors.primaryLight }]}>
                <View style={[styles.breakdownHeader, { justifyContent: 'space-between' }]}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Ionicons name="options-outline" size={13} color={colors.primary} />
                    <Text style={[styles.breakdownTitle, { color: colors.primary }]}>
                      Percentage per difficulty
                    </Text>
                  </View>
                  <Pressable onPress={() => applyEqualRandomPercentages()}>
                    <Text style={{ fontSize: 11, fontWeight: '700', color: colors.primary }}>
                      Equal Split
                    </Text>
                  </Pressable>
                </View>

                {DIFFICULTY_OPTIONS.filter((d) => randomDifficulties.includes(d.value)).map((d) => {
                  const pct = randomPercentages[d.value] ?? 0;
                  const estCount = randomAllocatedCounts?.[d.value] ?? 0;
                  return (
                    <View key={d.value} style={[styles.breakdownRow, { borderTopColor: colors.border + '80' }]}>
                      <View style={styles.breakdownLabelWrap}>
                        <Text style={styles.breakdownIcon}>{d.icon}</Text>
                        <View>
                          <Text style={[styles.breakdownLabel, { color: d.color }]}>{d.label}</Text>
                          <Text style={{ fontSize: 10, color: colors.mutedForeground }}>
                            {estCount} question{estCount === 1 ? '' : 's'}
                          </Text>
                        </View>
                      </View>
                      <View style={styles.breakdownStepper}>
                        <Pressable
                          style={[styles.miniStepBtn, { backgroundColor: colors.card, borderColor: colors.border }]}
                          onPress={() => {
                            Haptics.selectionAsync();
                            setRandomPercentages((prev) => ({
                              ...prev,
                              [d.value]: Math.max(0, (prev[d.value] ?? 0) - 5),
                            }));
                          }}
                        >
                          <Ionicons name="remove" size={14} color={colors.text} />
                        </Pressable>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
                          <TextInput
                            style={[
                              styles.miniStepVal,
                              {
                                width: 46,
                                textAlign: 'center',
                                fontSize: 13,
                                fontWeight: '800',
                                color: d.color,
                                backgroundColor: colors.card,
                                borderColor: d.color + '50',
                              },
                            ]}
                            keyboardType="number-pad"
                            maxLength={3}
                            value={String(pct)}
                            onChangeText={(txt) => {
                              const n = parseInt(txt.replace(/[^0-9]/g, ''), 10);
                              setRandomPercentages((prev) => ({
                                ...prev,
                                [d.value]: isNaN(n) ? 0 : Math.min(100, Math.max(0, n)),
                              }));
                            }}
                          />
                          <Text style={{ fontSize: 12, fontWeight: '700', color: d.color }}>%</Text>
                        </View>
                        <Pressable
                          style={[styles.miniStepBtn, { backgroundColor: colors.card, borderColor: colors.border }]}
                          onPress={() => {
                            Haptics.selectionAsync();
                            setRandomPercentages((prev) => ({
                              ...prev,
                              [d.value]: Math.min(100, (prev[d.value] ?? 0) + 5),
                            }));
                          }}
                        >
                          <Ionicons name="add" size={14} color={colors.text} />
                        </Pressable>
                      </View>
                    </View>
                  );
                })}

                <View style={[styles.breakdownTotal, { borderTopColor: colors.border }]}>
                  <Text style={[styles.breakdownTotalLabel, { color: colors.mutedForeground }]}>
                    {randomPctSum === 100
                      ? 'Total mix: 100%'
                      : `Entered: ${randomPctSum}% (auto-balanced to ${randomTotalCount} Qs)`}
                  </Text>
                  <Text style={[styles.breakdownTotalVal, { color: colors.primary }]}>{randomTotalCount} Qs</Text>
                </View>
              </View>
            )}
          </View>
        ) : (
        <>
        <Text style={[styles.sectionLabel, { color: colors.mutedForeground }]}>
          QUESTIONS PER CHAPTER
        </Text>

        {resolvedChapterIds.map((cid, idx) => {
          const cfg = configs[cid] ?? {
            chapterId: cid,
            chapterName: cid,
            subjectId: paramSubjectId ?? '',
            subjectName: paramSubjectName ?? '',
            marksPerQ: 1,
            difficulties: ['medium'],
            difficultyBreakdown: { easy: 3, medium: 5, hard: 3, advanced: 3 },
            expanded: false,
          };
          const topicQuery = topicQueries[idx];
          const topics: Topic[] = topicQuery?.data ?? [];
          const topicsLoading = topicQuery?.isLoading ?? false;
          const isMultiDiff = cfg.difficulties.length > 1;
          const chapterTotal = getChapterCount(cfg);

          return (
            <View
              key={cid}
              style={[styles.chapterCard, { backgroundColor: colors.card, borderColor: colors.border }]}
            >
              {/* Chapter title */}
              <View style={styles.chapterTop}>
                <View style={[styles.numBadge, { backgroundColor: colors.primary + '15' }]}>
                  <Text style={[styles.numBadgeText, { color: colors.primary }]}>{idx + 1}</Text>
                </View>
                <View style={styles.chapterNameWrap}>
                  <Text style={[styles.chapterName, { color: colors.text }]} numberOfLines={2}>
                    {cfg.chapterName}
                  </Text>
                  <Text style={[styles.chapterSubject, { color: colors.mutedForeground }]} numberOfLines={1}>
                    {cfg.subjectName}
                  </Text>
                </View>
              </View>

              {/* Questions stepper — only when single difficulty */}
              {!isMultiDiff && (
                <View style={[styles.controlRow, { borderTopColor: colors.border }]}>
                  <Text style={[styles.controlLabel, { color: colors.text }]}>Questions</Text>
                  <View style={styles.stepperWrap}>
                    <Pressable
                      style={[styles.stepBtn, { backgroundColor: colors.secondary, borderColor: colors.border }]}
                      onPress={() => adjustDifficultyCount(cid, cfg.difficulties[0]!, -5)}
                      onLongPress={() => adjustDifficultyCount(cid, cfg.difficulties[0]!, -1)}
                    >
                      <Ionicons name="remove" size={16} color={colors.text} />
                    </Pressable>
                    <TextInput
                      style={[styles.stepInput, { color: colors.text, borderColor: colors.primary + '60', backgroundColor: colors.primaryLight }]}
                      keyboardType="number-pad"
                      value={String(cfg.difficultyBreakdown[cfg.difficulties[0]!] ?? 5)}
                      onChangeText={t => {
                        const n = parseInt(t.replace(/[^0-9]/g, ''), 10);
                        if (!isNaN(n) && n >= 1 && n <= 100) setSingleCount(cid, n);
                      }}
                      maxLength={3}
                      returnKeyType="done"
                      selectTextOnFocus
                    />
                    <Pressable
                      style={[styles.stepBtn, { backgroundColor: colors.secondary, borderColor: colors.border }]}
                      onPress={() => adjustDifficultyCount(cid, cfg.difficulties[0]!, 5)}
                      onLongPress={() => adjustDifficultyCount(cid, cfg.difficulties[0]!, 1)}
                    >
                      <Ionicons name="add" size={16} color={colors.text} />
                    </Pressable>
                  </View>
                </View>
              )}

              {/* Marks per question */}
              <View style={[styles.controlRow, { borderTopColor: colors.border }]}>
                <Text style={[styles.controlLabel, { color: colors.text }]}>Marks / question</Text>
                <View style={styles.marksRow}>
                  {MARKS_OPTIONS.map(m => (
                    <Pressable
                      key={m}
                      style={[
                        styles.markChip,
                        {
                          backgroundColor: cfg.marksPerQ === m ? colors.primary : colors.secondary,
                          borderColor: cfg.marksPerQ === m ? colors.primary : colors.border,
                        },
                      ]}
                      onPress={() => setMarksPerQ(cid, m)}
                    >
                      <Text style={[styles.markChipText, { color: cfg.marksPerQ === m ? '#FFF' : colors.text }]}>
                        {m}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>

              {/* Difficulty level — multi-select */}
              <View style={[styles.controlRow, { borderTopColor: colors.border, flexWrap: 'wrap', gap: 8 }]}>
                <Text style={[styles.controlLabel, { color: colors.text }]}>Difficulty</Text>
                <View style={styles.diffRow}>
                  {DIFFICULTY_OPTIONS.map(d => {
                    const active = cfg.difficulties.includes(d.value);
                    return (
                      <Pressable
                        key={d.value}
                        style={[
                          styles.diffChip,
                          {
                            backgroundColor: active ? d.color + '22' : colors.secondary,
                            borderColor: active ? d.color : colors.border,
                            borderWidth: active ? 1.5 : 1,
                          },
                        ]}
                        onPress={() => toggleDifficulty(cid, d.value)}
                      >
                        <Text style={styles.diffChipIcon}>{d.icon}</Text>
                        <Text style={[styles.diffChipText, { color: active ? d.color : colors.mutedForeground, fontWeight: active ? '700' : '400' }]}>
                          {d.label}
                        </Text>
                        {active && isMultiDiff && (
                          <View style={[styles.diffActiveDot, { backgroundColor: d.color }]} />
                        )}
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              {/* Per-level question count — only when multiple difficulties selected */}
              {isMultiDiff && (
                <View style={[styles.breakdownSection, { borderTopColor: colors.border, backgroundColor: colors.primaryLight }]}>
                  <View style={styles.breakdownHeader}>
                    <Ionicons name="options-outline" size={13} color={colors.primary} />
                    <Text style={[styles.breakdownTitle, { color: colors.primary }]}>
                      Questions per difficulty level
                    </Text>
                  </View>
                  {DIFFICULTY_OPTIONS.filter(d => cfg.difficulties.includes(d.value)).map(d => (
                    <View key={d.value} style={[styles.breakdownRow, { borderTopColor: colors.border + '80' }]}>
                      <View style={styles.breakdownLabelWrap}>
                        <Text style={styles.breakdownIcon}>{d.icon}</Text>
                        <Text style={[styles.breakdownLabel, { color: d.color }]}>{d.label}</Text>
                      </View>
                      <View style={styles.breakdownStepper}>
                        <Pressable
                          style={[styles.miniStepBtn, { backgroundColor: colors.card, borderColor: colors.border }]}
                          onPress={() => adjustDifficultyCount(cid, d.value, -1)}
                        >
                          <Ionicons name="remove" size={14} color={colors.text} />
                        </Pressable>
                        <View style={[styles.miniStepVal, { backgroundColor: d.color + '18', borderColor: d.color + '40' }]}>
                          <Text style={[styles.miniStepText, { color: d.color }]}>
                            {cfg.difficultyBreakdown[d.value] ?? 3}
                          </Text>
                        </View>
                        <Pressable
                          style={[styles.miniStepBtn, { backgroundColor: colors.card, borderColor: colors.border }]}
                          onPress={() => adjustDifficultyCount(cid, d.value, 1)}
                        >
                          <Ionicons name="add" size={14} color={colors.text} />
                        </Pressable>
                      </View>
                    </View>
                  ))}
                  <View style={[styles.breakdownTotal, { borderTopColor: colors.border }]}>
                    <Text style={[styles.breakdownTotalLabel, { color: colors.mutedForeground }]}>Total questions</Text>
                    <Text style={[styles.breakdownTotalVal, { color: colors.primary }]}>{chapterTotal}</Text>
                  </View>
                </View>
              )}

              {/* Subtotal */}
              <View style={[styles.subtotalRow, { borderTopColor: colors.border, backgroundColor: isMultiDiff ? colors.card : colors.primaryLight }]}>
                <Text style={[styles.subtotalLabel, { color: colors.mutedForeground }]}>
                  {chapterTotal} q × {cfg.marksPerQ} mark{cfg.marksPerQ > 1 ? 's' : ''}
                </Text>
                <Text style={[styles.subtotalValue, { color: colors.primary }]}>
                  = {chapterTotal * cfg.marksPerQ} marks
                </Text>
              </View>

              {/* Topics toggle */}
              <Pressable
                style={[styles.topicsToggleRow, { borderTopColor: colors.border }]}
                onPress={() => toggleExpand(cid)}
              >
                <Ionicons
                  name={cfg.expanded ? 'chevron-up-circle-outline' : 'chevron-down-circle-outline'}
                  size={16}
                  color={cfg.expanded ? colors.primary : colors.mutedForeground}
                />
                <Text style={[styles.topicsToggleText, { color: cfg.expanded ? colors.primary : colors.mutedForeground }]}>
                  {cfg.expanded ? 'Hide topics' : 'Filter by topics (optional)'}
                </Text>
              </Pressable>

              {/* Topics list */}
              {cfg.expanded && (
                <View style={[styles.topicsSection, { borderTopColor: colors.border }]}>
                  {topicsLoading ? (
                    <View style={styles.topicsLoadRow}>
                      <ActivityIndicator size="small" color={colors.primary} />
                      <Text style={[styles.topicsLoadText, { color: colors.mutedForeground }]}>
                        Loading topics…
                      </Text>
                    </View>
                  ) : topics.length === 0 ? (
                    <Text style={[styles.noTopicsText, { color: colors.mutedForeground }]}>
                      No topics found for this chapter.
                    </Text>
                  ) : (
                    <>
                      <View style={[styles.topicsHint, { backgroundColor: colors.secondary }]}>
                        <Text style={[styles.topicsHintText, { color: colors.mutedForeground }]}>
                          All topics selected by default. Tap to deselect.
                        </Text>
                      </View>
                      {topics.map((topic, ti) => {
                        const tid = getId(topic);
                        const isSelected = topicStates[tid]?.selected ?? true;
                        return (
                          <Pressable
                            key={tid}
                            style={[
                              styles.topicRow,
                              {
                                borderBottomColor: colors.border,
                                borderBottomWidth: ti < topics.length - 1 ? 1 : 0,
                                backgroundColor: isSelected ? colors.primaryLight : 'transparent',
                              },
                            ]}
                            onPress={() => toggleTopic(tid)}
                          >
                            <View style={[
                              styles.topicCheck,
                              {
                                backgroundColor: isSelected ? colors.primary : 'transparent',
                                borderColor: isSelected ? colors.primary : colors.border,
                              },
                            ]}>
                              {isSelected && <Ionicons name="checkmark" size={11} color="#FFF" />}
                            </View>
                            <Text
                              style={[styles.topicName, { color: isSelected ? colors.primary : colors.text }]}
                              numberOfLines={2}
                            >
                              {topic.name}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </>
                  )}
                </View>
              )}
            </View>
          );
        })}
        </>
        )}

        {/* ── Language Selector ── */}
        <View style={[styles.langCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={styles.langHeader}>
            <Ionicons name="language-outline" size={16} color={colors.primary} />
            <Text style={[styles.langTitle, { color: colors.text }]}>Question Language</Text>
            {selectedLangs.length > 1 ? (
              <View style={[styles.langAiBadge, { backgroundColor: colors.primary + '15' }]}>
                <Ionicons name="sparkles-outline" size={11} color={colors.primary} />
                <Text style={[styles.langAiBadgeText, { color: colors.primary }]}>2 Languages</Text>
              </View>
            ) : selectedLangs[0] !== 'en' ? (
              <View style={[styles.langAiBadge, { backgroundColor: colors.primary + '15' }]}>
                <Ionicons name="sparkles-outline" size={11} color={colors.primary} />
                <Text style={[styles.langAiBadgeText, { color: colors.primary }]}>Translated</Text>
              </View>
            ) : null}
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.langRow}
          >
            {allowedLanguages.map(lang => {
              const active = selectedLangs.includes(lang.code);
              return (
                <Pressable
                  key={lang.code}
                  style={[
                    styles.langChip,
                    {
                      backgroundColor: active ? colors.primary : colors.secondary,
                      borderColor: active ? colors.primary : colors.border,
                      borderWidth: active ? 1.5 : 1,
                    },
                  ]}
                  onPress={() => toggleQuizLanguage(lang.code)}
                >
                  <Text style={[styles.langChipNative, { color: active ? '#FFF' : colors.text }]}>
                    {lang.native}
                  </Text>
                  {lang.code !== 'en' && (
                    <Text style={[styles.langChipSub, { color: active ? 'rgba(255,255,255,0.75)' : colors.mutedForeground }]}>
                      {lang.name}
                    </Text>
                  )}
                </Pressable>
              );
            })}
            {allowedLanguages.length === 2 && (
              <Pressable
                style={[
                  styles.langChip,
                  {
                    backgroundColor: selectedLangs.length === 2 ? colors.primary : colors.secondary,
                    borderColor: selectedLangs.length === 2 ? colors.primary : colors.border,
                    borderWidth: selectedLangs.length === 2 ? 1.5 : 1,
                  },
                ]}
                onPress={selectBothQuizLanguages}
              >
                <Text style={[styles.langChipNative, { fontSize: 13, color: selectedLangs.length === 2 ? '#FFF' : colors.text }]}>
                  Both (2)
                </Text>
                <Text style={[styles.langChipSub, { color: selectedLangs.length === 2 ? 'rgba(255,255,255,0.75)' : colors.mutedForeground }]}>
                  Bilingual
                </Text>
              </Pressable>
            )}
          </ScrollView>

          {(selectedLangs.length > 1 || selectedLangs[0] !== 'en') && (
            <View style={[styles.langHintRow, { borderTopColor: colors.border }]}>
              <Ionicons name="information-circle-outline" size={13} color={colors.mutedForeground} />
              <Text style={[styles.langHintText, { color: colors.mutedForeground }]}>
                {selectedLangs.length > 1
                  ? 'Bilingual quiz: switch languages anytime or view both side-by-side.'
                  : 'Questions will be shown in your selected language.'}
              </Text>
            </View>
          )}
        </View>

        {/* ── Test Time Selector ── */}
        <View style={[styles.langCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={styles.langHeader}>
            <Ionicons name="time-outline" size={16} color={colors.primary} />
            <Text style={[styles.langTitle, { color: colors.text }]}>Test Time Limit</Text>
            <View style={[styles.langAiBadge, { backgroundColor: colors.primary + '15' }]}>
              <Text style={[styles.langAiBadgeText, { color: colors.primary }]}>
                {timePreset === 'untimed'
                  ? 'No Limit'
                  : timePreset === 'auto'
                    ? `${Math.max(1, Math.ceil((effectiveTotalQuestions * 90) / 60))} min (Auto)`
                    : timePreset === 'custom'
                      ? `${Math.min(300, Math.max(1, Number.parseInt(customMinutes, 10) || 20))} min`
                      : `${timePreset} min`}
              </Text>
            </View>
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.langRow}
          >
            {([
              { id: 'auto', label: 'Auto', sub: '90s / Q' },
              { id: '5', label: '5 min', sub: 'Quick' },
              { id: '10', label: '10 min', sub: 'Sprint' },
              { id: '15', label: '15 min', sub: 'Standard' },
              { id: '30', label: '30 min', sub: 'Medium' },
              { id: '60', label: '60 min', sub: 'Full' },
              { id: 'untimed', label: 'No Timer', sub: 'Practice' },
              { id: 'custom', label: 'Custom', sub: 'Pick mins' },
            ] as const).map((opt) => {
              const active = timePreset === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  style={[
                    styles.langChip,
                    {
                      backgroundColor: active ? colors.primary : colors.secondary,
                      borderColor: active ? colors.primary : colors.border,
                      borderWidth: active ? 1.5 : 1,
                    },
                  ]}
                  onPress={() => {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                    setTimePreset(opt.id);
                  }}
                >
                  <Text style={[styles.langChipNative, { fontSize: 13, color: active ? '#FFF' : colors.text }]}>
                    {opt.label}
                  </Text>
                  <Text style={[styles.langChipSub, { color: active ? 'rgba(255,255,255,0.75)' : colors.mutedForeground }]}>
                    {opt.sub}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          {timePreset === 'custom' && (
            <View style={[styles.langHintRow, { borderTopColor: colors.border, alignItems: 'center' }]}>
              <Text style={[styles.langHintText, { color: colors.text, fontWeight: '600' }]}>
                Enter duration (minutes, 1–300):
              </Text>
              <TextInput
                style={{
                  minWidth: 64,
                  height: 32,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.secondary,
                  color: colors.text,
                  textAlign: 'center',
                  fontWeight: '700',
                  fontSize: 13,
                  paddingHorizontal: 8,
                }}
                value={customMinutes}
                onChangeText={(v) => setCustomMinutes(v.replace(/[^0-9]/g, '').slice(0, 3))}
                keyboardType="number-pad"
                placeholder="20"
                placeholderTextColor={colors.mutedForeground}
              />
            </View>
          )}
        </View>

        {!!error && (
          <View style={[styles.errorBanner, { backgroundColor: colors.destructive + '18' }]}>
            <Ionicons name="alert-circle-outline" size={16} color={colors.destructive} />
            <Text style={[styles.errorText, { color: colors.destructive }]}>{error}</Text>
          </View>
        )}
      </ScrollView>

      {/* ── BOTTOM SUMMARY + GENERATE ── */}
      {loading && !!loadingMsg && (
        <View style={{
          backgroundColor: colors.card,
          borderTopWidth: 1,
          borderTopColor: colors.border,
          paddingHorizontal: 16,
          paddingVertical: 8,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
        }}>
          <ActivityIndicator color={colors.primary} size="small" />
          <Text
            style={{ flex: 1, fontSize: 12, fontWeight: '600', color: colors.text }}
            numberOfLines={1}
            ellipsizeMode="tail"
          >
            {loadingMsg}
          </Text>
        </View>
      )}
      <View style={[styles.bottomBar, {
        backgroundColor: colors.card,
        borderTopColor: colors.border,
        paddingBottom: insets.bottom + (Platform.OS === 'web' ? 20 : 0) + 8,
      }]}>
        <View style={styles.totalsGroup}>
          <View style={styles.totalItem}>
            <Text style={[styles.totalNum, { color: colors.text }]}>{effectiveTotalQuestions}</Text>
            <Text style={[styles.totalLbl, { color: colors.mutedForeground }]}>Questions</Text>
          </View>
          <View style={[styles.totalDivider, { backgroundColor: colors.border }]} />
          <View style={styles.totalItem}>
            <Text style={[styles.totalNum, { color: colors.primary }]}>{effectiveTotalMarks}</Text>
            <Text style={[styles.totalLbl, { color: colors.mutedForeground }]}>Marks</Text>
          </View>
          <View style={[styles.totalDivider, { backgroundColor: colors.border }]} />
          <View style={styles.totalItem}>
            <Text style={[styles.totalNum, { color: colors.text }]}>{resolvedChapterIds.length}</Text>
            <Text style={[styles.totalLbl, { color: colors.mutedForeground }]}>Chapters</Text>
          </View>
        </View>

        <Pressable
          style={[styles.generateBtn, { backgroundColor: colors.primary, opacity: loading ? 0.72 : 1 }]}
          onPress={handleGenerate}
          disabled={loading}
        >
          {loading ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <ActivityIndicator color="#FFF" size="small" />
              <Text style={[styles.generateBtnText, { fontSize: 14 }]}>Generating…</Text>
            </View>
          ) : (
            <>
              <Ionicons name="play-circle-outline" size={20} color="#FFF" />
              <Text style={styles.generateBtnText}>Generate</Text>
            </>
          )}
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    paddingHorizontal: 16, paddingBottom: 16,
    overflow: 'hidden', gap: 10,
  },
  headerBlob1: {
    position: 'absolute', width: 200, height: 200, borderRadius: 100,
    backgroundColor: 'rgba(255,255,255,0.07)', top: -60, right: -40,
  },
  headerBlob2: {
    position: 'absolute', width: 120, height: 120, borderRadius: 60,
    backgroundColor: 'rgba(255,255,255,0.05)', bottom: -20, left: -30,
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  backCircle: {
    width: 40, height: 40, borderRadius: 14,
    backgroundColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center', justifyContent: 'center',
  },
  headerTitle: { fontSize: 19, fontWeight: '800', color: '#FFFFFF' },
  headerSub: { fontSize: 12, color: 'rgba(255,255,255,0.75)', marginTop: 1 },
  mcqBadge: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: 'rgba(255,255,255,0.2)',
    paddingHorizontal: 12, paddingVertical: 7, borderRadius: 20,
  },
  mcqBadgeText: { fontSize: 12, fontWeight: '700', color: '#FFFFFF' },
  statChips: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  statChip: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  statChipText: { fontSize: 12, color: 'rgba(255,255,255,0.85)', fontWeight: '600' },
  statChipDot: { width: 3, height: 3, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.4)' },
  topicScopePill: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: 'rgba(255,255,255,0.15)',
    paddingHorizontal: 12, paddingVertical: 6, borderRadius: 20, alignSelf: 'flex-start',
  },
  topicScopeText: { fontSize: 11, color: 'rgba(255,255,255,0.9)', fontWeight: '600', maxWidth: 260 },
  modeSwitcherWrap: {
    flexDirection: 'row',
    borderRadius: 14,
    borderWidth: 1,
    padding: 4,
    gap: 6,
  },
  modeSwitcherTab: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    borderRadius: 10,
  },
  modeSwitcherText: {
    fontSize: 13,
    fontWeight: '700',
    fontFamily: 'Inter_700Bold',
  },
  quickCountRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderTopWidth: 1,
  },
  quickCountChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 9,
    borderWidth: 1,
  },
  quickCountText: {
    fontSize: 11,
    fontWeight: '700',
    fontFamily: 'Inter_600SemiBold',
  },
  optBadgePill: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
  },
  scrollContent: { padding: 16, gap: 12 },
  sectionLabel: {
    fontSize: 10, letterSpacing: 0.8,
    fontFamily: 'Inter_600SemiBold', fontWeight: '600', marginBottom: 4,
  },
  chapterCard: {
    borderRadius: 20, borderWidth: 1, overflow: 'hidden',
    shadowColor: '#000', shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04, shadowRadius: 8, elevation: 1,
  },
  chapterTop: {
    flexDirection: 'row', alignItems: 'flex-start', gap: 12, padding: 14,
  },
  numBadge: {
    width: 34, height: 34, borderRadius: 10,
    alignItems: 'center', justifyContent: 'center', flexShrink: 0, marginTop: 1,
  },
  numBadgeText: { fontSize: 14, fontWeight: '800', fontFamily: 'Inter_700Bold' },
  chapterNameWrap: { flex: 1 },
  chapterName: { fontSize: 14, fontWeight: '600', fontFamily: 'Inter_600SemiBold', lineHeight: 20 },
  chapterSubject: { fontSize: 11, fontFamily: 'Inter_400Regular', marginTop: 2 },
  controlRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 14, paddingVertical: 10, borderTopWidth: 1,
  },
  controlLabel: { fontSize: 13, fontFamily: 'Inter_500Medium', fontWeight: '500' },
  stepperWrap: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stepBtn: {
    width: 34, height: 34, borderRadius: 10, borderWidth: 1,
    alignItems: 'center', justifyContent: 'center',
  },
  stepInput: {
    width: 52, height: 34, borderRadius: 10, borderWidth: 1.5,
    textAlign: 'center', fontSize: 16, fontWeight: '700', fontFamily: 'Inter_700Bold',
  },
  marksRow: { flexDirection: 'row', gap: 6 },
  markChip: {
    width: 38, height: 34, borderRadius: 10, borderWidth: 1,
    alignItems: 'center', justifyContent: 'center',
  },
  markChipText: { fontSize: 13, fontWeight: '700', fontFamily: 'Inter_700Bold' },
  diffRow: { flexDirection: 'row', gap: 5, flexWrap: 'wrap' },
  diffChip: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingHorizontal: 9, paddingVertical: 7, borderRadius: 10, borderWidth: 1,
  },
  diffChipIcon: { fontSize: 13 },
  diffChipText: { fontSize: 12, fontFamily: 'Inter_600SemiBold' },
  diffActiveDot: {
    width: 5, height: 5, borderRadius: 3, marginLeft: 1,
  },

  breakdownSection: {
    borderTopWidth: 1, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 4,
  },
  breakdownHeader: {
    flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 8,
  },
  breakdownTitle: {
    fontSize: 11, fontWeight: '700', fontFamily: 'Inter_600SemiBold', letterSpacing: 0.3,
  },
  breakdownRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingVertical: 7, borderTopWidth: 1,
  },
  breakdownLabelWrap: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  breakdownIcon: { fontSize: 15 },
  breakdownLabel: { fontSize: 13, fontWeight: '600', fontFamily: 'Inter_600SemiBold' },
  breakdownStepper: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  miniStepBtn: {
    width: 28, height: 28, borderRadius: 8, borderWidth: 1,
    alignItems: 'center', justifyContent: 'center',
  },
  miniStepVal: {
    minWidth: 36, height: 28, borderRadius: 8, borderWidth: 1,
    alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6,
  },
  miniStepText: { fontSize: 14, fontWeight: '800', fontFamily: 'Inter_700Bold' },
  breakdownTotal: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingTop: 8, paddingBottom: 4, marginTop: 4, borderTopWidth: 1,
  },
  breakdownTotalLabel: { fontSize: 12, fontFamily: 'Inter_400Regular' },
  breakdownTotalVal: { fontSize: 15, fontWeight: '800', fontFamily: 'Inter_700Bold' },

  subtotalRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 14, paddingVertical: 7, borderTopWidth: 1,
  },
  subtotalLabel: { fontSize: 12, fontFamily: 'Inter_400Regular' },
  subtotalValue: { fontSize: 13, fontWeight: '700', fontFamily: 'Inter_700Bold' },
  topicsToggleRow: {
    flexDirection: 'row', alignItems: 'center', gap: 7,
    paddingHorizontal: 14, paddingVertical: 10, borderTopWidth: 1,
  },
  topicsToggleText: { fontSize: 12, fontFamily: 'Inter_500Medium', fontWeight: '500' },
  topicsSection: { borderTopWidth: 1 },
  topicsLoadRow: {
    flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12,
  },
  topicsLoadText: { fontSize: 13, fontFamily: 'Inter_400Regular' },
  noTopicsText: { fontSize: 13, fontFamily: 'Inter_400Regular', padding: 12 },
  topicsHint: { paddingHorizontal: 14, paddingVertical: 7 },
  topicsHintText: { fontSize: 11, fontFamily: 'Inter_400Regular' },
  topicRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingHorizontal: 14, paddingVertical: 10,
  },
  topicCheck: {
    width: 20, height: 20, borderRadius: 6, borderWidth: 1.5,
    alignItems: 'center', justifyContent: 'center', flexShrink: 0,
  },
  topicName: { flex: 1, fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 18 },
  langCard: {
    borderRadius: 20, borderWidth: 1, overflow: 'hidden',
    shadowColor: '#000', shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04, shadowRadius: 8, elevation: 1,
  },
  langHeader: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingHorizontal: 14, paddingVertical: 12,
  },
  langTitle: { fontSize: 13, fontFamily: 'Inter_600SemiBold', fontWeight: '600', flex: 1 },
  langAiBadge: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingHorizontal: 8, paddingVertical: 3, borderRadius: 20,
  },
  langAiBadgeText: { fontSize: 10, fontFamily: 'Inter_600SemiBold', fontWeight: '700' },
  langRow: {
    flexDirection: 'row', gap: 8,
    paddingHorizontal: 14, paddingBottom: 12,
  },
  langChip: {
    alignItems: 'center', borderRadius: 12, borderWidth: 1,
    paddingHorizontal: 12, paddingVertical: 8, gap: 2,
  },
  langChipNative: { fontSize: 14, fontFamily: 'Inter_600SemiBold', fontWeight: '700' },
  langChipSub: { fontSize: 9, fontFamily: 'Inter_400Regular' },
  langHintRow: {
    flexDirection: 'row', alignItems: 'flex-start', gap: 6,
    paddingHorizontal: 14, paddingVertical: 10, borderTopWidth: 1,
  },
  langHintText: { flex: 1, fontSize: 11, fontFamily: 'Inter_400Regular', lineHeight: 16 },

  errorBanner: {
    flexDirection: 'row', alignItems: 'flex-start', gap: 8,
    padding: 14, borderRadius: 14,
  },
  errorText: { flex: 1, fontSize: 13, fontFamily: 'Inter_400Regular' },
  bottomBar: {
    borderTopWidth: 1,
    paddingHorizontal: 14, paddingTop: 12,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10,
  },
  totalsGroup: {
    flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10,
  },
  totalItem: { alignItems: 'center', gap: 1 },
  totalDivider: { width: 1, height: 30 },
  totalNum: { fontSize: 20, fontWeight: '800', fontFamily: 'Inter_700Bold' },
  totalLbl: { fontSize: 10, fontFamily: 'Inter_400Regular' },
  generateBtn: {
    flexShrink: 0,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    paddingHorizontal: 16, paddingVertical: 13, borderRadius: 14,
  },
  generateBtnText: { color: '#FFF', fontSize: 15, fontWeight: '700', fontFamily: 'Inter_700Bold' },
});
