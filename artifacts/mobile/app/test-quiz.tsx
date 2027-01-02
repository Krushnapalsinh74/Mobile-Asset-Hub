import { useApp } from '@/context/AppContext';
import type { MistakeQuestion, SavedQuestion, TestQuestionSnapshot } from '@/context/AppContext';
import DiagramView from '@/components/DiagramView';
import MathText from '@/components/MathText';
import ReportQuestionModal, { type ReportQuestionTarget } from '@/components/ReportQuestionModal';
import { useColors } from '@/hooks/useColors';
import { aiExtApi, eduApi } from '@/services/api';
import type { Question } from '@/services/api';
import { clearQuestions, loadQuestions, saveQuestions } from '@/store/questionStore';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { detectTextLanguage, LANGUAGES, translateText } from '@/services/translate';

const OPTION_LABELS = ['A', 'B', 'C', 'D', 'E'];
const APP_NAME = 'Knowledge Park';

function makeQId(question: string): string {
  let h = 0;
  for (let i = 0; i < question.length; i++) {
    h = (Math.imul(31, h) + question.charCodeAt(i)) | 0;
  }
  return `q${Math.abs(h)}`;
}

function extractCorrectLetter(q: Question): string | null {
  if (q.answer) {
    const m = q.answer.trim().match(/^([A-Da-d])/);
    if (m) return m[1].toUpperCase();
  }
  if (q.solution) {
    const patterns = [
      /correct(?:\s+option)?(?:\s+answer)?(?:\s+is)?[:\s]+(?:option\s+)?([A-Da-d])[.)\s,]/i,
      /answer\s+is\s+(?:option\s+)?([A-Da-d])[.)\s,]/i,
      /option\s+([A-Da-d])\s+is\s+(?:the\s+)?correct/i,
      /\(([A-Da-d])\)\s+is\s+(?:the\s+)?correct/i,
      /therefore[^A-Da-d]*([A-Da-d])\s+is\s+(?:the\s+)?(?:correct|right)/i,
    ];
    for (const p of patterns) {
      const match = q.solution.match(p);
      if (match) return match[1].toUpperCase();
    }
  }
  return null;
}

function getCorrectOptionIndex(q: Question): number {
  const letter = extractCorrectLetter(q);
  if (!letter) return -1;
  return letter.charCodeAt(0) - 'A'.charCodeAt(0);
}

function isAnswerCorrect(q: Question, selectedOpt: string): boolean {
  const idx = getCorrectOptionIndex(q);
  if (idx < 0 || !q.options) return false;
  return selectedOpt === q.options[idx];
}

function formatTime(s: number) {
  const mins = Math.floor(Math.abs(s) / 60);
  const secs = Math.abs(s) % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function getGrade(pct: number): { grade: string; gpa: string; color: string; bg: string } {
  if (pct >= 90) return { grade: 'A+', gpa: '10.0', color: '#065F46', bg: '#D1FAE5' };
  if (pct >= 80) return { grade: 'A',  gpa: '9.0',  color: '#4F936C', bg: '#ECFDF5' };
  if (pct >= 70) return { grade: 'B+', gpa: '8.0',  color: '#C85C3E', bg: '#EFF6FF' };
  if (pct >= 60) return { grade: 'B',  gpa: '7.0',  color: '#D97855', bg: '#EFF6FF' };
  if (pct >= 50) return { grade: 'C',  gpa: '6.0',  color: '#D97706', bg: '#FEF3C7' };
  if (pct >= 40) return { grade: 'D',  gpa: '5.0',  color: '#EA580C', bg: '#FFF7ED' };
  return              { grade: 'F',  gpa: '0.0',  color: '#DC2626', bg: '#FEE2E2' };
}

function getDateString() {
  return new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export default function TestQuizScreen() {
  const { sessionId, questionsJson, subjectId, subjectName, chapterId, chapterName, markingScheme: paramScheme, timeLimitMinutes, langs } = useLocalSearchParams<{
    sessionId?: string;
    questionsJson?: string;
    subjectId?: string;
    subjectName?: string;
    chapterId?: string;
    chapterName?: string;
    markingScheme?: 'board' | 'neet' | 'jee';
    timeLimitMinutes?: string;
    langs?: string;
  }>();
  const {
    studentName, boardId, boardName, standardId, standardName,
    addTestResult, saveQuestion, unsaveQuestion, savedQuestions,
    recordMistakes,
  } = useApp();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isMobile = width < 768;

  const quizLangs = useMemo(
    () => (langs || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 2),
    [langs]
  );
  const isBilingual = quizLangs.length === 2;
  const primaryLang = quizLangs[0] ?? 'en';
  const secondaryLang = quizLangs[1] ?? '';
  const [langViewMode, setLangViewMode] = useState<'both' | string>('both');
  const activeLangView = isBilingual
    ? (langViewMode === 'both' || quizLangs.includes(langViewMode) ? langViewMode : 'both')
    : primaryLang;
  const showBothLangs = isBilingual && activeLangView === 'both';

  const getLangDisplay = useCallback((code: string) => {
    const found = LANGUAGES.find((l) => l.code === code);
    return found ? { short: found.code.toUpperCase(), name: found.native || found.name } : { short: code.toUpperCase(), name: code.toUpperCase() };
  }, []);

  const getLocalizedContent = useCallback((item: Question, langCode?: string) => {
    const tr = langCode ? item.translations?.[langCode] : undefined;
    const baseOpts = item.options ?? [];
    const trOpts = tr?.options && tr.options.length === baseOpts.length ? tr.options : baseOpts;
    return {
      question: tr?.question || item.question,
      options: trOpts,
      solution: tr?.explanation || tr?.solution || item.solution,
    };
  }, []);

  const [questions, setQuestions] = useState<Question[]>(() => {
    // Primary: load from in-memory store via sessionId (avoids URL length limits)
    if (sessionId) {
      const stored = loadQuestions(sessionId);
      if (stored && stored.length > 0) {
        return stored;
      }
    }
    // Fallback: legacy questionsJson URL param
    try {
      const parsed = JSON.parse(questionsJson ?? '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch { return []; }
  });

  const [currentIndex, setCurrentIndex] = useState(0);
  const questionsRef = useRef(questions);
  questionsRef.current = questions;
  const translatingKeysRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const [translatingCurrent, setTranslatingCurrent] = useState(false);
  const [reportTarget, setReportTarget] = useState<ReportQuestionTarget | null>(null);
  const [reportedKeys, setReportedKeys] = useState<Set<string>>(new Set());

  const openQuizReport = (qItem: Question, idx: number, source: string) => {
    const key = qItem.id ? String(qItem.id) : makeQId(qItem.question);
    setReportTarget({
      localKey: `${key}-${idx}`,
      questionId: qItem.id ?? null,
      question: qItem.question,
      options: qItem.options,
      answer: qItem.answer,
      explanation: qItem.explanation || qItem.solution,
      subjectId,
      subjectName,
      chapterName: chapterName?.split('|||')[0],
      source,
    });
  };

  const quizLangKey = quizLangs.join(',');
  useEffect(() => {
    const targetLangs = quizLangKey ? quizLangKey.split(',').filter(Boolean) : [];
    const currentQuestions = questionsRef.current;
    if (!currentQuestions.length || targetLangs.length === 0) return;

    const windowEnd = Math.min(currentQuestions.length, currentIndex + 4);
    const missingByLang: Record<string, number[]> = {};
    for (let idx = currentIndex; idx < windowEnd; idx++) {
      const item = currentQuestions[idx];
      if (!item) continue;
      const srcLang = detectTextLanguage(item.question);
      for (const langCode of targetLangs) {
        if (langCode === srcLang) continue;
        const hasTr = Boolean(
          item.translations?.[langCode]?.question?.trim() &&
          item.translations[langCode]!.question!.trim() !== item.question.trim()
        );
        const cacheKey = `${idx}:${langCode}`;
        if (!hasTr && !translatingKeysRef.current.has(cacheKey)) {
          translatingKeysRef.current.add(cacheKey);
          (missingByLang[langCode] ??= []).push(idx);
        }
      }
    }

    const langEntries = Object.entries(missingByLang);
    if (langEntries.length === 0) return;

    const affectsCurrent = langEntries.some(([, idxs]) => idxs.includes(currentIndex));
    if (affectsCurrent) setTranslatingCurrent(true);

    Promise.all(
      langEntries.map(async ([langCode, indices]) => {
        const snapshot = questionsRef.current;
        const payload = indices.map((qi) => {
          const qItem = snapshot[qi]!;
          return {
            id: qItem.id,
            question: qItem.question,
            options: (qItem.options ?? []).map((optText, oi) => ({
              id: String.fromCharCode(65 + oi),
              text: String(optText || ''),
            })),
            explanation: qItem.solution || qItem.explanation || '',
          };
        });

        let resolvedList: Array<{ question: string; options: string[]; explanation?: string }> | null = null;
        try {
          const batchRes = await aiExtApi.batchTranslateQuestions(payload, langCode);
          const rawList = Array.isArray(batchRes?.questions) ? batchRes.questions : [];
          if (rawList.length === indices.length) {
            resolvedList = rawList.map((r: any, rIdx: number) => {
              const tr = r?.translations?.[langCode];
              const orig = snapshot[indices[rIdx]!]!;
              const trQuestion = String(tr?.question || '').trim();
              const rawOpts = Array.isArray(tr?.options) ? tr.options : [];
              const trOpts = rawOpts.length === (orig.options?.length ?? 0)
                ? rawOpts.map((o: any) => (typeof o === 'string' ? o : String(o?.text ?? '')))
                : (orig.options ?? []);
              return {
                question: trQuestion && trQuestion !== orig.question.trim() ? trQuestion : orig.question,
                options: trOpts,
                explanation: String(tr?.explanation || orig.solution || orig.explanation || '').trim(),
              };
            });
          }
        } catch {}

        const finalized = await Promise.all(
          indices.map(async (qi, rIdx) => {
            const orig = snapshot[qi]!;
            const srcLang = detectTextLanguage(orig.question);
            const candidate = resolvedList?.[rIdx];
            if (candidate && candidate.question.trim() && candidate.question.trim() !== orig.question.trim()) {
              return { qi, entry: candidate };
            }
            try {
              const [tQ, tOpts, tSol] = await Promise.all([
                translateText(orig.question, langCode, undefined, srcLang),
                Promise.all((orig.options ?? []).map((o) => translateText(String(o || ''), langCode, undefined, srcLang))),
                orig.solution || orig.explanation
                  ? translateText(String(orig.solution || orig.explanation), langCode, undefined, srcLang)
                  : Promise.resolve(''),
              ]);
              return {
                qi,
                entry: {
                  question: tQ || orig.question,
                  options: tOpts,
                  explanation: tSol || orig.solution || orig.explanation || '',
                },
              };
            } catch {
              return null;
            }
          })
        );

        if (!mountedRef.current) return;
        setQuestions((prev) => {
          const next = [...prev];
          let changed = false;
          for (const item of finalized) {
            if (!item) continue;
            const cur = next[item.qi];
            if (!cur) continue;
            next[item.qi] = {
              ...cur,
              translations: {
                ...(cur.translations ?? {}),
                [langCode]: item.entry,
              },
            };
            changed = true;
          }
          return changed ? next : prev;
        });
      })
    ).finally(() => {
      if (mountedRef.current && affectsCurrent) setTranslatingCurrent(false);
    });
  }, [currentIndex, questions.length, quizLangKey]);

  useEffect(() => {
    return () => {
      if (sessionId) {
        setTimeout(() => clearQuestions(sessionId), 60000);
      }
    };
  }, [sessionId]);

  const isUntimed = timeLimitMinutes === '0';
  const parsedCustomMinutes =
    timeLimitMinutes !== undefined && timeLimitMinutes !== ''
      ? Number.parseInt(timeLimitMinutes, 10)
      : NaN;
  const totalTime = isUntimed
    ? 0
    : Number.isFinite(parsedCustomMinutes) && parsedCustomMinutes > 0
      ? parsedCustomMinutes * 60
      : questions.length * 90;
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [score, setScore] = useState(0);
  const [timeLeft, setTimeLeft] = useState(totalTime);
  const [elapsed, setElapsed] = useState(0);
  const [showSubmitModal, setShowSubmitModal] = useState(false);
  const [expandedReview, setExpandedReview] = useState<Set<number>>(new Set());

  // Exam Marking Scheme State: Board (+1/0), NEET (+4/-1), JEE (+4/-1)
  const [markingScheme, setMarkingScheme] = useState<'board' | 'neet' | 'jee'>(
    paramScheme === 'neet' || paramScheme === 'jee' ? paramScheme : 'board'
  );

  // 1-Tap "Ask AI Tutor" about a single question
  const handleAskAiTutor = useCallback((q: Question, index: number) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const userAns = answers[index];
    const correctIdx = getCorrectOptionIndex(q);
    const correctOpt =
      correctIdx >= 0 && q.options?.[correctIdx]
        ? q.options[correctIdx]
        : q.answer || 'Correct Option';

    const prompt = `I am practicing ${subjectName || 'Science'}${chapterName ? ` (${chapterName.split('|||')[0]})` : ''} and need help diagnosing this question from my test:

Question: ${q.question}
${q.options?.map((opt, i) => `${OPTION_LABELS[i]}) ${opt}`).join('\n') || ''}

My Choice: ${userAns ? userAns : 'Skipped / Left Unattempted'}
Correct Answer: ${correctOpt}
${q.solution ? `\nSolution Provided: ${q.solution}` : ''}

Please help me with:
1. Step-by-step breakdown of why "${correctOpt}" is the correct answer.
2. ${userAns ? `Why choosing "${userAns}" is incorrect and what conceptual misconception led to this choice.` : 'The fundamental theory/formula required to crack this problem.'}
3. A quick mnemonic, formula trick, or shortcut to never miss this in future exams.`;

    router.push({
      pathname: '/chat',
      params: {
        subjectId: subjectId ?? '',
        subjectName: subjectName ?? '',
        chapterId: chapterId ?? '',
        chapterName: (chapterName || '').split('|||')[0],
        initialPrompt: prompt,
        autoSend: '1',
      },
    });
  }, [answers, subjectId, subjectName, chapterId, chapterName]);

  // 1-Tap "Diagnose All Mistakes with AI Tutor"
  const handleDiagnoseMistakesWithAi = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const incorrectList = questions
      .map((q, idx) => ({ q, ans: answers[idx], idx }))
      .filter(({ q, ans }) => !ans || !isAnswerCorrect(q, ans));

    if (!incorrectList.length) return;

    const summaryText = incorrectList.slice(0, 5).map(({ q, ans, idx }) => {
      const correctIdx = getCorrectOptionIndex(q);
      const correctOpt =
        correctIdx >= 0 && q.options?.[correctIdx]
          ? q.options[correctIdx]
          : q.answer;
      return `[Q${idx + 1}] ${q.question}\nMy Choice: ${ans || 'Skipped'} | Correct: ${correctOpt}`;
    }).join('\n\n');

    const prompt = `I just completed a practice assessment on ${subjectName || 'Science'} (${(chapterName || '').split('|||')[0]}). I scored ${score}/${questions.length}, making mistakes or skipping ${incorrectList.length} questions.

Here is a sample of questions I struggled with:
${summaryText}

Please give me an overarching diagnostic of my weak areas in this chapter, explain the core principles behind these questions, and suggest a 10-minute revision plan to master them.`;

    router.push({
      pathname: '/chat',
      params: {
        subjectId: subjectId ?? '',
        subjectName: subjectName ?? '',
        chapterId: chapterId ?? '',
        chapterName: (chapterName || '').split('|||')[0],
        initialPrompt: prompt,
        autoSend: '1',
      },
    });
  }, [questions, answers, score, subjectId, subjectName, chapterId, chapterName]);

  // NTA Style State
  const [visited, setVisited] = useState<Set<number>>(new Set([0]));
  const [markedForReview, setMarkedForReview] = useState<Set<number>>(new Set());
  const [showGrid, setShowGrid] = useState(false);

  useEffect(() => {
    setVisited(prev => {
      if (prev.has(currentIndex)) return prev;
      const next = new Set(prev);
      next.add(currentIndex);
      return next;
    });
  }, [currentIndex]);

  const savedIds = useMemo(
    () => new Set(savedQuestions.map(q => q.id)),
    [savedQuestions],
  );

  const handleSaveQ = useCallback((q: Question) => {
    const id = makeQId(q.question);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (savedIds.has(id)) {
      unsaveQuestion(id);
    } else {
      const correctIdx = getCorrectOptionIndex(q);
      const sq: SavedQuestion = {
        id,
        questionId: q.id,
        question: q.question,
        options: q.options,
        answer: q.answer,
        solution: q.solution,
        explanation: q.explanation,
        tip: q.tip,
        subjectName: subjectName ?? '',
        chapterName: chapterName,
        correctOptionIndex: correctIdx,
        savedAt: Date.now(),
      };
      saveQuestion(sq);
    }
  }, [savedIds, saveQuestion, unsaveQuestion, subjectName, chapterName]);

  // Store answers in a ref so doSubmit doesn't need it as a dep
  // (prevents timer from restarting on every answer selection)
  const answersRef = useRef(answers);
  useEffect(() => { answersRef.current = answers; }, [answers]);

  const doSubmit = useCallback(async () => {
    if (submitting || submitted) return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setSubmitting(true);
    setShowSubmitModal(false);

    const currentAnswers = answersRef.current;
    let correct = 0;
    const mistakes: MistakeQuestion[] = [];
    const questionSnapshots: TestQuestionSnapshot[] = questions.map((q, i) => {
      const userAns = currentAnswers[i];
      const ok = Boolean(userAns && isAnswerCorrect(q, userAns));
      if (ok) {
        correct++;
      } else {
        mistakes.push({
          id: makeQId(q.question),
          questionId: q.id,
          question: q.question,
          options: q.options,
          answer: q.answer,
          solution: q.solution,
          explanation: q.explanation,
          userAnswer: userAns,
          subjectName: subjectName ?? '',
          chapterName: chapterName,
          timestamp: Date.now(),
        });
      }
      return {
        questionId: q.id,
        question: q.question,
        options: q.options,
        answer: q.answer,
        userAnswer: userAns,
        isCorrect: ok,
        solution: q.solution,
        explanation: q.explanation,
        tip: q.tip,
        translations: q.translations,
      };
    });
    setScore(correct);

    if (mistakes.length > 0) {
      recordMistakes(mistakes).catch(() => {});
    }

    const pct = Math.round((correct / questions.length) * 100);

    try {
      await eduApi.submitTest({
        studentName: studentName ?? 'Student',
        board: boardId ?? boardName ?? '',
        standard: standardId ?? standardName ?? '',
        subject: subjectName ?? '',
        score: correct,
        totalQuestions: questions.length,
        timestamp: new Date().toISOString(),
      });
    } catch {}

    addTestResult({
      id: `test-${Date.now()}`,
      subjectId,
      subjectName: subjectName ?? '',
      chapterId,
      chapterName,
      mode: 'mcq',
      langs: quizLangs,
      score: correct,
      total: questions.length,
      percentage: pct,
      timestamp: Date.now(),
      questions: questionSnapshots,
    }).catch(() => {});

    setSubmitted(true);
    setSubmitting(false);
    // answersRef intentionally not in deps — use ref to avoid timer restart on every answer
  }, [submitting, submitted, questions, studentName, boardId, boardName, standardId, standardName, subjectId, subjectName, chapterId, chapterName, quizLangs, addTestResult, recordMistakes]);

  // Countdown timer — stable dep on doSubmit (no longer changes per answer)
  useEffect(() => {
    if (submitted) return;
    const id = setInterval(() => {
      if (!isUntimed) {
        setTimeLeft(prev => {
          if (prev <= 1) { clearInterval(id); doSubmit(); return 0; }
          return prev - 1;
        });
      }
      setElapsed(e => e + 1);
    }, 1000);
    return () => clearInterval(id);
  }, [submitted, doSubmit, isUntimed]);

  const answeredCount = Object.keys(answers).length;
  const isLowTime = !isUntimed && timeLeft < 120;

  const setAnswer = (answer: string) => {
    if (submitted) return;
    Haptics.selectionAsync();
    setAnswers(prev => ({ ...prev, [currentIndex]: answer }));
  };

  const goNext = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (currentIndex < questions.length - 1) {
      setCurrentIndex(i => i + 1);
    } else {
      setShowSubmitModal(true);
    }
  };

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/test-config');
    }
  };

  if (questions.length === 0) {
    return (
      <View style={[styles.center, { flex: 1, backgroundColor: colors.background }]}>
        <View style={[styles.emptyIconWrap, { backgroundColor: colors.secondary }]}>
          <Ionicons name="alert-circle-outline" size={40} color={colors.destructive} />
        </View>
        <Text style={[styles.errorTitle, { color: colors.text }]}>No questions found</Text>
        <Text style={[styles.errorSub, { color: colors.mutedForeground }]}>
          Try selecting a different chapter or question type
        </Text>
        <Pressable onPress={handleBack} style={styles.actionBtn}>
          <LinearGradient colors={['#C85C3E', '#C85C3E']} style={styles.actionBtnGrad}>
            <Text style={styles.actionBtnText}>Go Back</Text>
          </LinearGradient>
        </Pressable>
      </View>
    );
  }

  const percentage = submitted ? Math.round((score / questions.length) * 100) : 0;

  /* ════════════════════════════════════
     RESULT SCREEN — Knowledge Park Official
  ════════════════════════════════════ */
  if (submitted) {
    const wrong = Math.max(0, questions.length - score - (questions.length - answeredCount));
    const skipped = questions.length - answeredCount;

    // Exam Marking Scheme Calculations (Board: +1/0, NEET: +4/-1, JEE: +4/-1)
    const isNegativeScheme = markingScheme === 'neet' || markingScheme === 'jee';
    const maxMarks = isNegativeScheme ? questions.length * 4 : questions.length;
    const grossPositiveMarks = isNegativeScheme ? score * 4 : score;
    const penaltyMarks = isNegativeScheme ? wrong * 1 : 0;
    const netMarks = grossPositiveMarks - penaltyMarks;
    const effectivePercentage = Math.max(0, Math.round((netMarks / maxMarks) * 100));

    const gradeInfo = getGrade(effectivePercentage);
    const isPassing = effectivePercentage >= 40;

    const passGrad: [string, string, string] = ['#064E3B', '#047857', '#4F936C'];
    const warnGrad: [string, string, string] = ['#78350F', '#92400E', '#B45309'];
    const failGrad: [string, string, string] = ['#6B382C', '#C85C3E', '#6366F1'];
    const headerGrad = effectivePercentage >= 70 ? passGrad : effectivePercentage >= 40 ? warnGrad : failGrad;
    const accentColor = effectivePercentage >= 70 ? '#4F936C' : effectivePercentage >= 40 ? '#D97706' : '#C85C3E';

    return (
      <View style={[styles.container, { backgroundColor: '#EDEEFF' }]}>
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: insets.bottom + 40 }}>

          {/* ══════════════════════════════════════
              CERTIFICATE HEADER
          ══════════════════════════════════════ */}
          <LinearGradient
            colors={headerGrad}
            start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
            style={[styles.certHeader, { paddingTop: insets.top + (Platform.OS === 'web' ? 67 : 0) + 16 }]}
          >
            {/* decorative blobs */}
            <View style={styles.certBlob1} />
            <View style={styles.certBlob2} />

            {/* top bar — back + branding */}
            <View style={styles.certTopBar}>
              <Pressable style={styles.certBackBtn} onPress={() => router.replace('/subjects' as any)}>
                <Ionicons name="close" size={18} color="rgba(255,255,255,0.9)" />
              </Pressable>
              <View style={styles.certBranding}>
                <View style={styles.certLogoBox}>
                  <Ionicons name="school" size={16} color="#FFFFFF" />
                </View>
                <View>
                  <Text style={styles.certBrandName}>{APP_NAME}</Text>
                  <Text style={styles.certBrandSub}>AI Assessment System</Text>
                </View>
              </View>
              <View style={[styles.certStatusBadge, {
                backgroundColor: isPassing ? 'rgba(16,185,129,0.25)' : 'rgba(239,68,68,0.25)',
                borderColor: isPassing ? '#6EE7B7' : '#FCA5A5',
              }]}>
                <Text style={[styles.certStatusText, { color: isPassing ? '#A7F3D0' : '#FEE2E2' }]}>
                  {isPassing ? 'PASS' : 'FAIL'}
                </Text>
              </View>
            </View>

            {/* separator */}
            <View style={styles.certSep} />

            {/* big score + grade */}
            <View style={styles.certScoreRow}>
              {/* percentage ring */}
              <View style={styles.certRingWrap}>
                <View style={styles.certRingOuter}>
                  <View style={styles.certRingInner}>
                    <Text style={styles.certPct}>{effectivePercentage}</Text>
                    <Text style={styles.certPctSym}>%</Text>
                  </View>
                </View>
              </View>

              {/* right info */}
              <View style={styles.certScoreRight}>
                <Text style={styles.certScoreLabel}>
                  {isNegativeScheme ? `${netMarks} / ${maxMarks} marks` : `${score} / ${questions.length} correct`}
                </Text>
                <View style={styles.certProgressBar}>
                  <View style={[styles.certProgressFill, { width: `${effectivePercentage}%` as any, backgroundColor: isPassing ? '#6EE7B7' : '#FCA5A5' }]} />
                </View>
                <Text style={styles.certScoreSub}>
                  {isNegativeScheme
                    ? `+${grossPositiveMarks} earned · -${penaltyMarks} penalty · ${skipped} skipped`
                    : `${answeredCount} attempted · ${skipped} skipped · ${wrong} wrong`}
                </Text>

                {/* grade pill */}
                <View style={[styles.certGradePill, { backgroundColor: gradeInfo.bg }]}>
                  <Text style={[styles.certGradeVal, { color: gradeInfo.color }]}>{gradeInfo.grade}</Text>
                  <Text style={[styles.certGradeSub, { color: gradeInfo.color }]}>GPA {gradeInfo.gpa}/10</Text>
                </View>
              </View>
            </View>

            {/* student meta row */}
            <View style={styles.certMeta}>
              {[
                { icon: 'person-outline', val: studentName || 'Student' },
                { icon: 'book-outline', val: subjectName },
                { icon: 'time-outline', val: formatTime(elapsed) },
              ].map((m, i) => (
                <View key={i} style={styles.certMetaChip}>
                  <Ionicons name={m.icon as any} size={10} color="rgba(255,255,255,0.7)" />
                  <Text style={styles.certMetaText} numberOfLines={1}>{m.val}</Text>
                </View>
              ))}
            </View>
          </LinearGradient>

          {/* ══════════════════════════════════════
              OFFICIAL MARKSHEET CARD
          ══════════════════════════════════════ */}
          <View style={styles.marksheetCard}>

            {/* card top accent bar */}
            <LinearGradient
              colors={headerGrad}
              start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }}
              style={styles.cardAccentBar}
            />

            {/* card header */}
            <View style={styles.cardHeader}>
              <View>
                <Text style={styles.cardHeaderTitle}>OFFICIAL RESULT CARD</Text>
                <Text style={styles.cardHeaderSub}>Knowledge Park · AI Assessment</Text>
              </View>
              <View style={[styles.cardSeal, { borderColor: accentColor }]}>
                <Ionicons name="shield-checkmark" size={18} color={accentColor} />
              </View>
            </View>

            {/* ── STUDENT DETAILS TABLE ── */}
            <View style={styles.tableSection}>
              <Text style={styles.tableSectionTitle}>STUDENT DETAILS</Text>
              {[
                { label: 'Name', value: studentName || 'Student' },
                { label: 'Board', value: boardName || boardId || '—' },
                { label: 'Standard', value: standardName || standardId || '—' },
                { label: 'Subject', value: subjectName || '—' },
                { label: 'Chapter', value: (chapterName || '—').split('|||')[0] || '—' },
                { label: 'Date', value: getDateString() },
                { label: 'Duration', value: formatTime(elapsed) },
                { label: 'Marking Preset', value: markingScheme === 'neet' ? 'NEET (+4 / -1)' : markingScheme === 'jee' ? 'JEE (+4 / -1)' : 'Board (+1 / 0)' },
              ].map((row, i) => (
                <View key={i} style={[styles.tableRow, { backgroundColor: i % 2 === 0 ? '#FAFAFA' : '#FFFFFF' }]}>
                  <Text style={styles.tableRowLabel}>{row.label}</Text>
                  <View style={styles.tableRowDivider} />
                  <Text style={styles.tableRowValue} numberOfLines={1}>{row.value}</Text>
                </View>
              ))}
            </View>

            {/* ── MARKS TABLE ── */}
            <View style={styles.marksSection}>
              <View style={styles.marksHeaderRow}>
                <Text style={styles.tableSectionTitle}>MARKS SUMMARY</Text>
                <View style={styles.schemeBadge}>
                  <Text style={styles.schemeBadgeText}>
                    {markingScheme === 'neet' ? 'NEET Scheme' : markingScheme === 'jee' ? 'JEE Scheme' : 'Board Scheme'}
                  </Text>
                </View>
              </View>

              {/* Segmented Scheme Preset Tabs */}
              <View style={styles.schemeTabsRow}>
                {[
                  { id: 'board', label: 'Board (+1 / 0)' },
                  { id: 'neet', label: 'NEET (+4 / -1)' },
                  { id: 'jee', label: 'JEE (+4 / -1)' },
                ].map((s) => (
                  <Pressable
                    key={s.id}
                    style={[styles.schemeTab, markingScheme === s.id && styles.schemeTabActive]}
                    onPress={() => {
                      Haptics.selectionAsync();
                      setMarkingScheme(s.id as any);
                    }}
                  >
                    <Text style={[styles.schemeTabText, markingScheme === s.id && styles.schemeTabTextActive]}>
                      {s.label}
                    </Text>
                  </Pressable>
                ))}
              </View>

              {/* column headers */}
              <View style={styles.marksTableHead}>
                <Text style={styles.marksHeadCell}>CATEGORY</Text>
                <Text style={[styles.marksHeadCell, { textAlign: 'center' }]}>MARKS</Text>
                <Text style={[styles.marksHeadCell, { textAlign: 'right' }]}>STATUS</Text>
              </View>

              {[
                { label: 'Total Questions', marks: `${questions.length} Qs`, icon: 'help-circle-outline', color: '#C85C3E', barPct: 100 },
                { label: 'Attempted', marks: `${answeredCount} Qs`, icon: 'pencil-outline', color: '#0284C7', barPct: Math.round((answeredCount / questions.length) * 100) },
                {
                  label: isNegativeScheme ? 'Correct (+4 each)' : 'Correct Answers',
                  marks: isNegativeScheme ? `+${grossPositiveMarks}` : `${score}`,
                  icon: 'checkmark-circle-outline',
                  color: '#4F936C',
                  barPct: Math.round((score / questions.length) * 100),
                },
                {
                  label: isNegativeScheme ? 'Wrong (-1 penalty)' : 'Wrong Answers',
                  marks: isNegativeScheme ? `-${penaltyMarks}` : `${wrong}`,
                  icon: 'close-circle-outline',
                  color: '#DC2626',
                  barPct: Math.round((wrong / questions.length) * 100),
                },
                {
                  label: 'Skipped (0 marks)',
                  marks: `${skipped}`,
                  icon: 'remove-circle-outline',
                  color: '#D97706',
                  barPct: Math.round((skipped / questions.length) * 100),
                },
              ].map((r, i) => (
                <View key={i} style={[styles.marksRow, { backgroundColor: i % 2 === 0 ? '#F9FAFB' : '#FFFFFF' }]}>
                  <View style={styles.marksRowLeft}>
                    <View style={[styles.marksRowIcon, { backgroundColor: r.color + '18' }]}>
                      <Ionicons name={r.icon as any} size={13} color={r.color} />
                    </View>
                    <Text style={styles.marksRowLabel}>{r.label}</Text>
                  </View>
                  <Text style={[styles.marksRowVal, { color: r.color }]}>{r.marks}</Text>
                  <View style={styles.marksRowBar}>
                    <View style={[styles.marksRowBarFill, {
                      width: `${r.barPct}%` as any,
                      backgroundColor: r.color,
                      opacity: 0.55,
                    }]} />
                  </View>
                </View>
              ))}

              {/* score row */}
              <View style={[styles.marksScoreRow, { backgroundColor: gradeInfo.bg, borderColor: gradeInfo.color + '30' }]}>
                <View>
                  <Text style={[styles.marksScoreLabel, { color: gradeInfo.color }]}>NET SCORE ({markingScheme.toUpperCase()})</Text>
                  {isNegativeScheme && penaltyMarks > 0 && (
                    <Text style={styles.negativeLostSub}>⚠️ -{penaltyMarks} marks lost to wrong guesses</Text>
                  )}
                </View>
                <Text style={[styles.marksScorePct, { color: gradeInfo.color }]}>
                  {isNegativeScheme ? `${netMarks}/${maxMarks}` : `${score}/${questions.length}`} ({effectivePercentage}%)
                </Text>
              </View>
            </View>

            {/* ── GRADE PANEL ── */}
            <View style={[styles.gradePanel, { backgroundColor: gradeInfo.bg, borderColor: gradeInfo.color + '25' }]}>
              <View style={styles.gradePanelLeft}>
                <Text style={[styles.gradePanelTitle, { color: gradeInfo.color }]}>OVERALL GRADE</Text>
                <Text style={[styles.gradePanelGpa, { color: gradeInfo.color + 'CC' }]}>GPA: {gradeInfo.gpa} / 10.0</Text>
                <Text style={[styles.gradePanelStatus, { color: isPassing ? '#4F936C' : '#DC2626' }]}>
                  {isPassing ? '✓ PASSED' : '✗ NOT PASSED'}
                </Text>
              </View>
              <View style={[styles.gradeSeal, { borderColor: gradeInfo.color }]}>
                <Text style={[styles.gradeSealLetter, { color: gradeInfo.color }]}>{gradeInfo.grade}</Text>
              </View>
            </View>

            {/* ── ACTION BUTTONS ── */}
            {wrong + skipped > 0 && (
              <>
                <Pressable
                  style={styles.drillMistakesBanner}
                  onPress={() => {
                    const incorrectQuestions = questions.filter((q, i) => {
                      const userAns = answers[i];
                      return !userAns || !isAnswerCorrect(q, userAns);
                    });
                    if (!incorrectQuestions.length) return;
                    const drillSessionId = saveQuestions(incorrectQuestions);
                    router.push({
                      pathname: '/test-quiz',
                      params: {
                        sessionId: drillSessionId,
                        subjectName: subjectName ?? '',
                        chapterName: `${(chapterName || subjectName || 'Subject').split('|||')[0]} (Mistake Drill)`,
                      },
                    });
                  }}
                >
                  <LinearGradient
                    colors={['#C85C3E', '#A84932']}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 0 }}
                    style={styles.drillMistakesGrad}
                  >
                    <View style={styles.drillMistakesLeft}>
                      <Ionicons name="flash" size={18} color="#FFF" />
                      <View>
                        <Text style={styles.drillMistakesTitle}>Drill My Mistakes ({wrong + skipped} Qs)</Text>
                        <Text style={styles.drillMistakesSub}>Practice only incorrect & skipped questions</Text>
                      </View>
                    </View>
                    <Ionicons name="arrow-forward-circle" size={22} color="#FFF" />
                  </LinearGradient>
                </Pressable>

                <Pressable
                  style={styles.diagnoseMistakesBanner}
                  onPress={handleDiagnoseMistakesWithAi}
                >
                  <LinearGradient
                    colors={['#7C3AED', '#5B21B6']}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 0 }}
                    style={styles.drillMistakesGrad}
                  >
                    <View style={styles.drillMistakesLeft}>
                      <Ionicons name="sparkles" size={18} color="#FFF" />
                      <View>
                        <Text style={styles.drillMistakesTitle}>AI Tutor Diagnostic ({wrong + skipped} Questions)</Text>
                        <Text style={styles.drillMistakesSub}>Diagnose mistakes and master weak concepts</Text>
                      </View>
                    </View>
                    <Ionicons name="arrow-forward-circle" size={22} color="#FFF" />
                  </LinearGradient>
                </Pressable>
              </>
            )}

            <View style={styles.resultActions}>
              <Pressable
                style={[styles.resultBtnOutline, { borderColor: '#C85C3E' }]}
                onPress={() => router.replace('/subjects' as any)}
              >
                <Ionicons name="home-outline" size={15} color="#C85C3E" />
                <Text style={[styles.resultBtnOutlineText, { color: '#C85C3E' }]}>Home</Text>
              </Pressable>
              <Pressable
                style={[styles.resultBtnOutline, { borderColor: '#7653A4' }]}
                onPress={() => router.push('/report-card' as any)}
              >
                <Ionicons name="document-text-outline" size={15} color="#7653A4" />
                <Text style={[styles.resultBtnOutlineText, { color: '#7653A4' }]}>Report Card</Text>
              </Pressable>
              <Pressable style={styles.resultBtnFill} onPress={handleBack}>
                <LinearGradient colors={['#C85C3E', '#C85C3E']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.resultBtnGrad}>
                  <Ionicons name="refresh" size={15} color="#FFF" />
                  <Text style={styles.resultBtnFillText}>Try Again</Text>
                </LinearGradient>
              </Pressable>
            </View>

            {/* ── OFFICIAL FOOTER ── */}
            <View style={styles.certFooter}>
              <View style={styles.certFooterLine} />
              <View style={styles.certFooterContent}>
                <View style={[styles.certFooterLogo, { backgroundColor: '#F6DFD2' }]}>
                  <Ionicons name="school" size={13} color="#C85C3E" />
                </View>
                <View>
                  <Text style={styles.certFooterTitle}>{APP_NAME} · AI Assessment System</Text>
                  <Text style={styles.certFooterSub}>
                    This result is officially generated and certified by the {APP_NAME} platform.
                  </Text>
                </View>
              </View>
              <Text style={styles.certFooterDate}>{getDateString()}</Text>
            </View>
          </View>

          {/* ══════════════════════════════════════
              QUESTION-WISE REVIEW
          ══════════════════════════════════════ */}
          <View style={styles.reviewSection}>
            <View style={styles.reviewSectionHeader}>
              <LinearGradient colors={['#C85C3E', '#C85C3E']} style={styles.reviewHeaderIcon}>
                <Ionicons name="list" size={14} color="#FFFFFF" />
              </LinearGradient>
              <Text style={styles.reviewSectionTitle}>Question-wise Review</Text>
              <View style={[styles.reviewCountBadge, { backgroundColor: '#F6DFD2' }]}>
                <Text style={[styles.reviewCountText, { color: '#C85C3E' }]}>{questions.length} Qs</Text>
              </View>
            </View>

            {questions.map((q, index) => {
              const userAns = answers[index];
              const correctIdx = getCorrectOptionIndex(q);
              const userCorrect = userAns ? isAnswerCorrect(q, userAns) : false;
              const isExpanded = expandedReview.has(index);
              const status = userAns ? (userCorrect ? 'correct' : 'wrong') : 'skipped';
              const statusColor = status === 'correct' ? '#4F936C' : status === 'wrong' ? '#DC2626' : '#D97706';
              const statusBg = status === 'correct' ? '#D1FAE5' : status === 'wrong' ? '#FEE2E2' : '#FEF3C7';
              const statusIcon = status === 'correct' ? 'checkmark-circle' : status === 'wrong' ? 'close-circle' : 'remove-circle-outline';

              return (
                <View
                  key={index}
                  style={[styles.reviewCard, { borderLeftColor: statusColor, borderColor: '#F3F4F6' }]}
                >
                  <View style={styles.reviewCardHeader}>
                    <Pressable
                      style={styles.reviewCardExpandZone}
                      onPress={() => {
                        Haptics.selectionAsync();
                        setExpandedReview(prev => {
                          const next = new Set(prev);
                          if (next.has(index)) next.delete(index); else next.add(index);
                          return next;
                        });
                      }}
                    >
                      <View style={[styles.reviewQNum, { backgroundColor: statusBg }]}>
                        <Text style={[styles.reviewQNumText, { color: statusColor }]}>{index + 1}</Text>
                      </View>
                      <MathText
                        text={getLocalizedContent(q, showBothLangs ? primaryLang : activeLangView).question}
                        style={styles.reviewQuestion}
                        numberOfLines={isExpanded ? undefined : 2}
                      />
                      <View style={styles.reviewCardIcons}>
                        <Ionicons name={statusIcon as any} size={20} color={statusColor} />
                        <Ionicons name={isExpanded ? 'chevron-up' : 'chevron-down'} size={12} color="#9CA3AF" />
                      </View>
                    </Pressable>
                    <Pressable
                      onPress={() => openQuizReport(q, index, 'quiz-review')}
                      hitSlop={10}
                      style={styles.saveQBtn}
                      accessibilityLabel="Report issue in question"
                    >
                      <Ionicons
                        name={reportedKeys.has(`${q.id ? String(q.id) : makeQId(q.question)}-${index}`) ? 'flag' : 'flag-outline'}
                        size={17}
                        color={reportedKeys.has(`${q.id ? String(q.id) : makeQId(q.question)}-${index}`) ? '#DC2626' : '#9CA3AF'}
                      />
                    </Pressable>
                    <Pressable
                      onPress={() => handleSaveQ(q)}
                      hitSlop={10}
                      style={styles.saveQBtn}
                    >
                      <Ionicons
                        name={savedIds.has(makeQId(q.question)) ? 'bookmark' : 'bookmark-outline'}
                        size={18}
                        color={savedIds.has(makeQId(q.question)) ? '#C85C3E' : '#9CA3AF'}
                      />
                    </Pressable>
                  </View>

                  {isExpanded && (
                    <View style={styles.reviewExpanded}>
                      <DiagramView
                        textDiagram={(q as any).textDiagram}
                        diagram={(q as any).diagram}
                        diagramId={(q as any).diagramId}
                      />
                      {(q.options ?? []).map((opt, oi) => {
                        const isCorrectOpt = oi === correctIdx;
                        const isUserChoice = userAns === opt;
                        const isWrong = isUserChoice && !userCorrect;
                        const pOpt = getLocalizedContent(q, showBothLangs ? primaryLang : activeLangView).options[oi] ?? opt;
                        const sOpt = showBothLangs ? (getLocalizedContent(q, secondaryLang).options[oi] ?? '') : '';
                        const hasSecondaryOpt = showBothLangs && !!sOpt && sOpt.trim() !== pOpt.trim();
                        return (
                          <View key={oi} style={[styles.reviewOption, {
                            backgroundColor: isCorrectOpt ? '#D1FAE5' : isWrong ? '#FEE2E2' : '#F9FAFB',
                            borderColor: isCorrectOpt ? '#4F936C' : isWrong ? '#DC2626' : '#E5E7EB',
                          }]}>
                            <View style={[styles.optionLetter, {
                              backgroundColor: isCorrectOpt ? '#4F936C' : isWrong ? '#DC2626' : '#E5E7EB',
                            }]}>
                              <Text style={[styles.optionLetterText, { color: (isCorrectOpt || isWrong) ? '#FFFFFF' : '#6B7280' }]}>
                                {OPTION_LABELS[oi]}
                              </Text>
                            </View>
                            <View style={{ flex: 1, gap: 2 }}>
                              <MathText
                                text={pOpt}
                                style={[styles.reviewOptText, { color: isCorrectOpt ? '#065F46' : isWrong ? '#991B1B' : '#374151' }]}
                              />
                              {hasSecondaryOpt && (
                                <MathText
                                  text={sOpt}
                                  style={[styles.reviewOptText, { fontSize: 12, color: isCorrectOpt ? '#047857' : isWrong ? '#B91C1C' : '#6B7280' }]}
                                />
                              )}
                            </View>
                            {isCorrectOpt && <Ionicons name="checkmark-circle" size={14} color="#4F936C" />}
                            {isWrong && <Ionicons name="close-circle" size={14} color="#DC2626" />}
                          </View>
                        );
                      })}
                      {(q.solution || q.tip) && (
                        <View style={styles.solutionBox}>
                          <View style={styles.solutionHeader}>
                            <Ionicons name="bulb" size={13} color="#C85C3E" />
                            <Text style={styles.solutionLabel}>Explanation</Text>
                          </View>
                          {(() => {
                            const pSol = getLocalizedContent(q, showBothLangs ? primaryLang : activeLangView).solution;
                            const sSol = showBothLangs ? getLocalizedContent(q, secondaryLang).solution : '';
                            return (
                              <>
                                {pSol && <MathText text={pSol} style={styles.solutionText} />}
                                {showBothLangs && sSol && sSol.trim() !== (pSol || '').trim() && (
                                  <MathText text={sSol} style={[styles.solutionText, { marginTop: 6, color: '#6B7280' }]} />
                                )}
                              </>
                            );
                          })()}
                          {q.tip && <MathText text={`💡 ${q.tip}`} style={styles.tipText} />}
                        </View>
                      )}

                      {/* 1-Tap Ask AI Tutor Button */}
                      <Pressable
                        style={styles.askAiTutorCardBtn}
                        onPress={() => handleAskAiTutor(q, index)}
                      >
                        <LinearGradient
                          colors={['#7C3AED', '#6D28D9']}
                          start={{ x: 0, y: 0 }}
                          end={{ x: 1, y: 0 }}
                          style={styles.askAiTutorGrad}
                        >
                          <Ionicons name="sparkles" size={14} color="#FFF" />
                          <Text style={styles.askAiTutorText}>
                            {status === 'wrong'
                              ? 'Ask AI Tutor to Explain My Mistake'
                              : status === 'skipped'
                              ? 'Ask AI Tutor How to Solve This'
                              : 'Ask AI Tutor for In-Depth Concept'}
                          </Text>
                          <Ionicons name="chevron-forward" size={13} color="#FFF" />
                        </LinearGradient>
                      </Pressable>
                    </View>
                  )}
                </View>
              );
            })}
          </View>
        </ScrollView>

        <ReportQuestionModal
          visible={Boolean(reportTarget)}
          target={reportTarget}
          onClose={() => setReportTarget(null)}
          onSubmitted={(t) => {
            if (t.localKey) setReportedKeys((prev) => new Set(prev).add(t.localKey!));
          }}
        />
      </View>
    );
  }

  /* ════════════════════════════════════
     QUIZ SCREEN — One question at a time
  ════════════════════════════════════ */
  const q = questions[currentIndex]!;
  const userAns = answers[currentIndex];
  const isLastQ = currentIndex === questions.length - 1;
  const primaryContent = getLocalizedContent(q, showBothLangs ? primaryLang : activeLangView);
  const secondaryContent = showBothLangs ? getLocalizedContent(q, secondaryLang) : null;
  const hasSecondaryQuestion = Boolean(
    showBothLangs &&
    secondaryContent &&
    secondaryContent.question.trim() !== primaryContent.question.trim()
  );
  const primaryMeta = getLangDisplay(primaryLang);
  const secondaryMeta = getLangDisplay(secondaryLang);

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      {/* ── GRADIENT HEADER ── */}
      <LinearGradient
        colors={['#6B382C', '#C85C3E', '#C85C3E']}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={[
          styles.quizHeader,
          isMobile && styles.quizHeaderCompact,
          { paddingTop: insets.top + (isMobile ? 8 : 12) },
        ]}
      >
        <View style={styles.quizHeaderBlob1} />
        <View style={styles.quizHeaderBlob2} />

        <View style={styles.quizHeaderRow}>
          <Pressable
            style={[styles.qCloseBtn, isMobile && { width: 32, height: 32, borderRadius: 10 }]}
            onPress={handleBack}
          >
            <Ionicons name="close" size={isMobile ? 16 : 18} color="#FFFFFF" />
          </Pressable>

          <View style={styles.qHeaderCenter}>
            {isMobile ? (
              <Text style={styles.qHeaderTitle} numberOfLines={1}>
                Q {currentIndex + 1}/{questions.length} · {APP_NAME}
              </Text>
            ) : (
              <>
                <Text style={styles.qHeaderTitle} numberOfLines={1}>
                  {APP_NAME}
                </Text>
                <Text style={styles.qHeaderSub}>
                  Question {currentIndex + 1} of {questions.length}
                </Text>
              </>
            )}
          </View>

          <View style={[styles.qTimerPill, { backgroundColor: isLowTime ? '#DC2626' : 'rgba(255,255,255,0.2)' }]}>
            {isLowTime && <Ionicons name="alert-circle" size={11} color="#FFFFFF" />}
            <Text style={styles.qTimerText}>{formatTime(isUntimed ? elapsed : timeLeft)}</Text>
          </View>
        </View>

        {/* Progress dots (hidden on compact mobile views with many questions or bilingual mode to save vertical space) */}
        {(!isMobile || (!isBilingual && questions.length <= 15)) && (
          <View style={styles.progressDots}>
            {questions.map((_, i) => (
              <View
                key={i}
                style={[
                  styles.progressDot,
                  {
                    backgroundColor: i < currentIndex
                      ? 'rgba(255,255,255,0.9)'
                      : i === currentIndex
                      ? '#FFFFFF'
                      : 'rgba(255,255,255,0.3)',
                    width: i === currentIndex ? 22 : 7,
                  },
                ]}
              />
            ))}
          </View>
        )}

        {/* Progress bar */}
        <View style={styles.quizProgressTrack}>
          <View style={[styles.quizProgressFill, {
            width: `${Math.max(2, ((currentIndex + (userAns ? 1 : 0)) / questions.length) * 100)}%` as any,
          }]} />
        </View>
      </LinearGradient>

      {/* ── BILINGUAL VIEW SWITCHER (Always reachable without scrolling) ── */}
      {isBilingual && (
        <View style={[styles.langSwitcherBar, { backgroundColor: colors.card, borderBottomColor: colors.border }]}>
          {[
            { key: primaryLang, label: primaryMeta.name },
            { key: secondaryLang, label: secondaryMeta.name },
            { key: 'both', label: 'Both' },
          ].map((tab) => {
            const active = activeLangView === tab.key;
            return (
              <Pressable
                key={tab.key}
                style={[
                  styles.langSwitcherTab,
                  {
                    backgroundColor: active ? '#C85C3E' : colors.muted,
                    borderColor: active ? '#C85C3E' : colors.border,
                  },
                ]}
                onPress={() => {
                  Haptics.selectionAsync();
                  setLangViewMode(tab.key);
                }}
              >
                <Text
                  style={[
                    styles.langSwitcherTabText,
                    { color: active ? '#FFFFFF' : colors.mutedForeground },
                  ]}
                  numberOfLines={1}
                >
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}

      <ScrollView
        style={{ flex: 1 }}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.quizScroll,
          isMobile && styles.quizScrollCompact,
          { paddingBottom: 20 },
        ]}
      >
        {/* Question card */}
        <View
          style={[
            styles.questionCard,
            isMobile && isBilingual && styles.questionCardCompact,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
        >
          <View style={[styles.questionCardTop, isMobile && isBilingual && { marginBottom: 8 }]}>
            <LinearGradient colors={['#C85C3E', '#C85C3E']} style={[styles.qNumBadge, isMobile && isBilingual && { paddingHorizontal: 10, paddingVertical: 3 }]}>
              <Text style={[styles.qNumBadgeText, isMobile && isBilingual && { fontSize: 11 }]}>Q {currentIndex + 1}</Text>
            </LinearGradient>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              {isBilingual && (
                <View style={[styles.mcqPill, { backgroundColor: '#F6DFD2' }]}>
                  <Text style={[styles.mcqPillText, { color: '#C85C3E', fontWeight: '700' }]}>
                    {showBothLangs ? `${primaryMeta.short} + ${secondaryMeta.short}` : getLangDisplay(activeLangView).name}
                    {translatingCurrent ? ' · Translating…' : ''}
                  </Text>
                </View>
              )}
              <View style={[styles.mcqPill, { backgroundColor: colors.muted }]}>
                <Text style={[styles.mcqPillText, { color: colors.mutedForeground }]}>MCQ</Text>
              </View>
              <Pressable
                onPress={() => openQuizReport(q, currentIndex, 'quiz')}
                hitSlop={8}
                style={[styles.mcqPill, { backgroundColor: reportedKeys.has(`${q.id ? String(q.id) : makeQId(q.question)}-${currentIndex}`) ? '#FEE2E2' : colors.muted, flexDirection: 'row', alignItems: 'center', gap: 4 }]}
                accessibilityLabel="Report issue in question"
              >
                <Ionicons
                  name={reportedKeys.has(`${q.id ? String(q.id) : makeQId(q.question)}-${currentIndex}`) ? 'flag' : 'flag-outline'}
                  size={12}
                  color={reportedKeys.has(`${q.id ? String(q.id) : makeQId(q.question)}-${currentIndex}`) ? '#DC2626' : colors.mutedForeground}
                />
                <Text style={[styles.mcqPillText, { color: reportedKeys.has(`${q.id ? String(q.id) : makeQId(q.question)}-${currentIndex}`) ? '#DC2626' : colors.mutedForeground }]}>
                  {reportedKeys.has(`${q.id ? String(q.id) : makeQId(q.question)}-${currentIndex}`) ? 'Reported' : 'Report'}
                </Text>
              </Pressable>
            </View>
          </View>

          {showBothLangs && hasSecondaryQuestion && secondaryContent ? (
            isMobile ? (
              <View style={styles.bilingualStack}>
                <View style={styles.bilingualBlock}>
                  <Text style={styles.langMiniTag}>{primaryMeta.name}</Text>
                  <MathText
                    text={primaryContent.question}
                    style={[styles.questionTextCompact, { color: colors.text }]}
                  />
                </View>
                <View style={[styles.bilingualDividerH, { backgroundColor: colors.border }]} />
                <View style={styles.bilingualBlock}>
                  <Text style={[styles.langMiniTag, { color: '#6B7280' }]}>{secondaryMeta.name}</Text>
                  <MathText
                    text={secondaryContent.question}
                    style={[styles.questionTextSecondaryCompact, { color: colors.text }]}
                  />
                </View>
              </View>
            ) : (
              <View style={styles.bilingualRow}>
                <View style={styles.bilingualCol}>
                  <Text style={styles.langMiniTag}>{primaryMeta.name}</Text>
                  <MathText text={primaryContent.question} style={[styles.questionText, { color: colors.text }]} />
                </View>
                <View style={[styles.bilingualDividerV, { backgroundColor: colors.border }]} />
                <View style={styles.bilingualCol}>
                  <Text style={[styles.langMiniTag, { color: '#6B7280' }]}>{secondaryMeta.name}</Text>
                  <MathText text={secondaryContent.question} style={[styles.questionText, { color: colors.text }]} />
                </View>
              </View>
            )
          ) : (
            <MathText
              text={primaryContent.question}
              style={[
                isMobile && isBilingual ? styles.questionTextCompact : styles.questionText,
                { color: colors.text },
              ]}
            />
          )}

          {chapterName && (
            <Text style={[styles.questionMeta, isMobile && isBilingual && { marginTop: 6 }, { color: colors.mutedForeground }]}>
              {chapterName.split('|||')[0] || chapterName}
            </Text>
          )}
        </View>

        {/* Diagram (text or structured from API) */}
        <DiagramView
          textDiagram={(q as any).textDiagram}
          diagram={(q as any).diagram}
          diagramId={(q as any).diagramId}
        />

        {/* Options */}
        <View style={[styles.optionsWrap, isMobile && isBilingual && { gap: 8 }]}>
          {(q.options ?? []).map((canonicalOpt, oi) => {
            const label = OPTION_LABELS[oi] ?? String(oi + 1);
            const isSelected = userAns === canonicalOpt;
            const pOpt = primaryContent.options[oi] ?? canonicalOpt;
            const sOpt = secondaryContent?.options[oi] ?? '';
            const hasSecondaryOpt = Boolean(showBothLangs && sOpt && sOpt.trim() !== pOpt.trim());

            return (
              <Pressable
                key={oi}
                style={[
                  styles.option,
                  isMobile && isBilingual && styles.optionCompact,
                  {
                    backgroundColor: isSelected ? '#F6DFD2' : colors.card,
                    borderColor: isSelected ? '#C85C3E' : colors.border,
                    borderWidth: isSelected ? 2 : 1,
                  },
                ]}
                onPress={() => setAnswer(canonicalOpt)}
              >
                {isSelected ? (
                  <LinearGradient
                    colors={['#C85C3E', '#C85C3E']}
                    style={[styles.optionLetter, isMobile && isBilingual && styles.optionLetterCompact]}
                  >
                    <Text style={[styles.optionLetterText, isMobile && isBilingual && { fontSize: 12 }, { color: '#FFFFFF' }]}>{label}</Text>
                  </LinearGradient>
                ) : (
                  <View style={[styles.optionLetter, isMobile && isBilingual && styles.optionLetterCompact, { backgroundColor: colors.muted }]}>
                    <Text style={[styles.optionLetterText, isMobile && isBilingual && { fontSize: 12 }, { color: colors.mutedForeground }]}>{label}</Text>
                  </View>
                )}

                {hasSecondaryOpt ? (
                  isMobile ? (
                    <View style={styles.optionBilingualStack}>
                      <MathText
                        text={pOpt}
                        style={[
                          styles.optionTextCompact,
                          { color: colors.text, fontWeight: isSelected ? '700' : '500' },
                        ]}
                      />
                      <MathText
                        text={sOpt}
                        style={[
                          styles.optionTextSecondaryCompact,
                          { color: colors.mutedForeground, fontWeight: isSelected ? '600' : '400' },
                        ]}
                      />
                    </View>
                  ) : (
                    <View style={styles.optionBilingualRow}>
                      <MathText
                        text={pOpt}
                        style={[styles.optionText, { color: colors.text, fontWeight: isSelected ? '700' : '400' }]}
                      />
                      <View style={[styles.optionDividerV, { backgroundColor: colors.border }]} />
                      <MathText
                        text={sOpt}
                        style={[styles.optionText, { color: colors.text, fontWeight: isSelected ? '700' : '400' }]}
                      />
                    </View>
                  )
                ) : (
                  <MathText
                    text={pOpt}
                    style={[
                      isMobile && isBilingual ? styles.optionTextCompact : styles.optionText,
                      { color: colors.text, fontWeight: isSelected ? '700' : '400' },
                    ]}
                  />
                )}

                {isSelected && <Ionicons name="checkmark-circle" size={isMobile && isBilingual ? 18 : 20} color="#C85C3E" />}
              </Pressable>
            );
          })}
        </View>

        {/* Skip hint */}
        {!userAns && (
          <Pressable style={styles.skipHint} onPress={goNext}>
            <Text style={[styles.skipHintText, { color: colors.mutedForeground }]}>
              Skip this question →
            </Text>
          </Pressable>
        )}
      </ScrollView>

      {/* ── COMPACT SINGLE-ROW BOTTOM NAV ── */}
      <View style={[styles.bottomNav, {
        backgroundColor: colors.background,
        borderTopColor: colors.border,
        paddingBottom: insets.bottom + (isMobile ? 8 : 10),
      }]}>
        <View style={styles.bottomNavMainRow}>
           {/* Previous button */}
           <Pressable
             style={[styles.navBtnPrev, isMobile && styles.navBtnCompact, { opacity: currentIndex === 0 ? 0.4 : 1, backgroundColor: colors.muted, borderColor: colors.border }]}
             onPress={() => { if (currentIndex > 0) { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); setCurrentIndex(i => i - 1); } }}
             disabled={currentIndex === 0}
             accessibilityLabel="Previous question"
           >
             <Ionicons name="chevron-back" size={18} color={colors.text} />
           </Pressable>

           {/* Mark for Review compact toggle */}
           <Pressable
             style={[
               styles.navIconActionBtn,
               isMobile && styles.navBtnCompact,
               { borderColor: colors.border, backgroundColor: colors.card },
               markedForReview.has(currentIndex) && { backgroundColor: '#F3E8FF', borderColor: '#D8B4FE' },
             ]}
             onPress={() => {
               Haptics.selectionAsync();
               setMarkedForReview(prev => {
                 const next = new Set(prev);
                 if (next.has(currentIndex)) next.delete(currentIndex);
                 else next.add(currentIndex);
                 return next;
               });
             }}
             accessibilityLabel={markedForReview.has(currentIndex) ? 'Marked for Review' : 'Mark for Review'}
           >
             <Ionicons name="flag" size={15} color={markedForReview.has(currentIndex) ? '#9333EA' : colors.mutedForeground} />
             {!isMobile && (
               <Text style={[styles.reviewToggleText, { color: markedForReview.has(currentIndex) ? '#9333EA' : colors.mutedForeground }]}>
                 {markedForReview.has(currentIndex) ? 'Marked' : 'Review'}
               </Text>
             )}
           </Pressable>

           {/* Question Grid compact button */}
           <Pressable
             style={[
               styles.navIconActionBtn,
               isMobile && styles.navBtnCompact,
               { backgroundColor: '#F6DFD2', borderColor: '#F1C6B2' },
             ]}
             onPress={() => { Haptics.selectionAsync(); setShowGrid(true); }}
             accessibilityLabel="Question Grid"
           >
             <Ionicons name="grid" size={15} color="#C85C3E" />
             {!isMobile && <Text style={styles.gridBtnText}>Grid</Text>}
           </Pressable>

           {/* Next/Submit Button */}
           <View style={{ flex: 1 }}>
              {isLastQ ? (
                <Pressable
                  style={[styles.nextBtn, { opacity: submitting ? 0.6 : 1 }]}
                  onPress={() => setShowSubmitModal(true)}
                  disabled={submitting}
                >
                  <LinearGradient
                    colors={['#4F936C', '#4F936C']}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 0 }}
                    style={[styles.nextBtnGrad, isMobile && { height: 42 }]}
                  >
                    <Ionicons name="checkmark-circle" size={17} color="#FFFFFF" />
                    <Text style={[styles.nextBtnText, isMobile && { fontSize: 14 }]}>Submit Test</Text>
                  </LinearGradient>
                </Pressable>
              ) : (
                <Pressable
                  style={styles.nextBtn}
                  onPress={goNext}
                >
                  <LinearGradient
                    colors={['#C85C3E', '#C85C3E']}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 0 }}
                    style={[styles.nextBtnGrad, isMobile && { height: 42 }]}
                  >
                    <Text style={[styles.nextBtnText, isMobile && { fontSize: 14 }]}>Save & Next</Text>
                    <Ionicons name="chevron-forward" size={17} color="#FFFFFF" />
                  </LinearGradient>
                </Pressable>
              )}
           </View>
        </View>
      </View>

      {/* ── SUBMIT MODAL ── */}
      <Modal
        visible={showSubmitModal}
        transparent
        animationType="slide"
        onRequestClose={() => setShowSubmitModal(false)}
      >
        <Pressable style={styles.modalOverlay} onPress={() => setShowSubmitModal(false)}>
          <Pressable
            style={[styles.modalSheet, { backgroundColor: colors.card }]}
            onPress={e => e.stopPropagation()}
          >
            <View style={styles.modalHandle} />

            {/* KP branding in modal */}
            <View style={styles.modalBrand}>
              <LinearGradient colors={['#C85C3E', '#C85C3E']} style={styles.modalBrandIcon}>
                <Ionicons name="school" size={18} color="#FFFFFF" />
              </LinearGradient>
              <Text style={[styles.modalBrandText, { color: colors.text }]}>{APP_NAME}</Text>
            </View>

            <Text style={[styles.modalTitle, { color: colors.text }]}>Submit Test?</Text>
            <Text style={[styles.modalSub, { color: colors.mutedForeground }]}>
              {answeredCount} of {questions.length} questions answered
              {questions.length - answeredCount > 0 && (
                <Text style={{ color: '#EF4444', fontWeight: '700' }}>
                  {' · '}{questions.length - answeredCount} unanswered
                </Text>
              )}
            </Text>

            <View style={styles.modalStats}>
              {[
                { label: 'Answered', val: answeredCount, color: '#4F936C', bg: '#D1FAE5' },
                { label: 'Unanswered', val: questions.length - answeredCount, color: '#DC2626', bg: '#FEE2E2' },
              ].map(({ label, val, color, bg }) => (
                <View key={label} style={[styles.modalStatBox, { backgroundColor: bg }]}>
                  <Text style={[styles.modalStatVal, { color }]}>{val}</Text>
                  <Text style={[styles.modalStatLabel, { color }]}>{label}</Text>
                </View>
              ))}
            </View>

            <Pressable
              style={[styles.modalSubmitBtn, { opacity: submitting ? 0.65 : 1 }]}
              onPress={doSubmit}
              disabled={submitting}
            >
              <LinearGradient
                colors={['#4F936C', '#4F936C']}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 0 }}
                style={styles.modalSubmitBtnGrad}
              >
                <Ionicons name="checkmark-circle" size={20} color="#FFFFFF" />
                <Text style={styles.modalSubmitBtnText}>
                  {submitting ? 'Submitting…' : 'Yes, Submit & See Results'}
                </Text>
              </LinearGradient>
            </Pressable>

            <Pressable
              style={[styles.modalCancelBtn, { borderColor: colors.border }]}
              onPress={() => setShowSubmitModal(false)}
            >
              <Text style={[styles.modalCancelBtnText, { color: colors.text }]}>Continue Answering</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
      {/* ── NTA QUESTION GRID MODAL ── */}
      <Modal
        visible={showGrid}
        transparent
        animationType="slide"
        onRequestClose={() => setShowGrid(false)}
      >
        <Pressable style={styles.modalOverlay} onPress={() => setShowGrid(false)}>
          <Pressable
            style={[styles.modalSheet, { backgroundColor: colors.background, padding: 0, overflow: 'hidden' }]}
            onPress={e => e.stopPropagation()}
          >
            <View style={{ padding: 20, paddingBottom: 10 }}>
              <View style={styles.modalHandle} />
              
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                <Text style={[styles.modalTitle, { color: colors.text, marginBottom: 0, textAlign: 'left' }]}>Question Grid</Text>
                <Pressable onPress={() => setShowGrid(false)} style={{ padding: 4, backgroundColor: colors.muted, borderRadius: 12 }}>
                  <Ionicons name="close" size={20} color={colors.text} />
                </Pressable>
              </View>

              {/* Legend */}
              <View style={styles.gridLegend}>
                {[
                  { label: 'Answered', color: '#4F936C', bg: '#D1FAE5' },
                  { label: 'Not Answered', color: '#EF4444', bg: '#FEE2E2' },
                  { label: 'Not Visited', color: colors.mutedForeground, bg: colors.muted, border: colors.border },
                  { label: 'Marked for Review', color: '#9333EA', bg: '#F3E8FF' },
                  { label: 'Answered & Marked', color: '#FFFFFF', bg: '#9333EA', badge: '#4F936C' },
                ].map((leg, i) => (
                  <View key={i} style={styles.legendItem}>
                    <View style={[styles.legendBox, { backgroundColor: leg.bg, borderColor: leg.border || leg.bg }]}>
                      {leg.badge && <View style={[styles.legendBadge, { backgroundColor: leg.badge }]} />}
                      {leg.label === 'Answered & Marked' && <Text style={{ color: leg.color, fontSize: 10, fontWeight: 'bold' }}>✓</Text>}
                    </View>
                    <Text style={[styles.legendLabel, { color: colors.text }]}>{leg.label}</Text>
                  </View>
                ))}
              </View>
            </View>

            <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: insets.bottom + 40 }}>
              <View style={styles.gridContainer}>
                {questions.map((_, i) => {
                  const isAns = !!answers[i];
                  const isMarked = markedForReview.has(i);
                  const isVis = visited.has(i);
                  const isCurrent = currentIndex === i;

                  let bg = colors.muted;
                  let color = colors.mutedForeground;
                  let border = colors.border;
                  let badge = null;

                  if (isAns && isMarked) {
                    bg = '#9333EA'; color = '#FFFFFF'; border = '#9333EA'; badge = '#4F936C';
                  } else if (isMarked) {
                    bg = '#F3E8FF'; color = '#9333EA'; border = '#D8B4FE';
                  } else if (isAns) {
                    bg = '#D1FAE5'; color = '#4F936C'; border = '#34D399';
                  } else if (isVis) {
                    bg = '#FEE2E2'; color = '#DC2626'; border = '#FCA5A5';
                  } else {
                    bg = colors.background; color = colors.mutedForeground; border = colors.border;
                  }

                  return (
                    <Pressable
                      key={i}
                      style={[
                        styles.gridSquare,
                        { backgroundColor: bg, borderColor: isCurrent ? colors.text : border, borderWidth: isCurrent ? 2 : 1 }
                      ]}
                      onPress={() => {
                        Haptics.impactAsync();
                        setCurrentIndex(i);
                        setShowGrid(false);
                      }}
                    >
                      {badge && <View style={[styles.gridSquareBadge, { backgroundColor: badge }]} />}
                      <Text style={[styles.gridSquareText, { color, fontWeight: isCurrent ? '800' : '600' }]}>{i + 1}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      <ReportQuestionModal
        visible={Boolean(reportTarget)}
        target={reportTarget}
        onClose={() => setReportTarget(null)}
        onSubmitted={(t) => {
          if (t.localKey) setReportedKeys((prev) => new Set(prev).add(t.localKey!));
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center', gap: 14, padding: 24 },
  emptyIconWrap: { width: 80, height: 80, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  errorTitle: { fontSize: 18, fontWeight: '700', textAlign: 'center' },
  errorSub: { fontSize: 14, textAlign: 'center' },
  actionBtn: { borderRadius: 16, overflow: 'hidden', marginTop: 8 },
  actionBtnGrad: { paddingHorizontal: 28, paddingVertical: 14, alignItems: 'center' },
  actionBtnText: { color: '#FFF', fontWeight: '700', fontSize: 15 },

  /* ── Quiz header ── */
  quizHeader: {
    paddingHorizontal: 16, paddingBottom: 14,
    overflow: 'hidden', gap: 10,
  },
  quizHeaderCompact: {
    paddingHorizontal: 14, paddingBottom: 10, gap: 6,
  },
  quizHeaderBlob1: {
    position: 'absolute', width: 180, height: 180, borderRadius: 90,
    backgroundColor: 'rgba(255,255,255,0.07)', top: -50, right: -40,
  },
  quizHeaderBlob2: {
    position: 'absolute', width: 110, height: 110, borderRadius: 55,
    backgroundColor: 'rgba(255,255,255,0.05)', bottom: -20, left: -20,
  },
  quizHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  qCloseBtn: {
    width: 38, height: 38, borderRadius: 13,
    backgroundColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center', justifyContent: 'center',
  },
  qHeaderCenter: { flex: 1 },
  qHeaderTitle: { fontSize: 15, fontWeight: '800', color: '#FFFFFF' },
  qHeaderSub: { fontSize: 11, color: 'rgba(255,255,255,0.75)', marginTop: 1 },
  qTimerPill: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    paddingHorizontal: 10, paddingVertical: 6, borderRadius: 20,
  },
  qTimerText: { fontSize: 12, fontWeight: '800', color: '#FFFFFF' },
  progressDots: {
    flexDirection: 'row', alignItems: 'center', gap: 4, flexWrap: 'wrap',
  },
  progressDot: { height: 7, borderRadius: 4 },
  quizProgressTrack: {
    height: 3, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.2)', overflow: 'hidden',
  },
  quizProgressFill: {
    height: 3, borderRadius: 2, backgroundColor: '#FFFFFF',
  },

  /* ── Bilingual Switcher ── */
  langSwitcherBar: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: 10, paddingVertical: 5,
    borderBottomWidth: 1,
  },
  langSwitcherTab: {
    flex: 1, paddingVertical: 4, paddingHorizontal: 8,
    borderRadius: 8, borderWidth: 1, alignItems: 'center', justifyContent: 'center',
  },
  langSwitcherTabText: { fontSize: 11.5, fontWeight: '700' },

  /* ── Quiz scroll ── */
  quizScroll: { padding: 16, gap: 12 },
  quizScrollCompact: { padding: 10, gap: 8 },

  /* ── Question card ── */
  questionCard: {
    borderRadius: 22, borderWidth: 1, padding: 18,
    shadowColor: '#C85C3E', shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.06, shadowRadius: 16, elevation: 3,
  },
  questionCardCompact: {
    borderRadius: 16, padding: 12,
  },
  questionCardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
  qNumBadge: { paddingHorizontal: 12, paddingVertical: 5, borderRadius: 20 },
  qNumBadgeText: { fontSize: 12, fontWeight: '800', color: '#FFFFFF' },
  mcqPill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12 },
  mcqPillText: { fontSize: 11, fontWeight: '600' },
  questionText: { fontSize: 16, lineHeight: 26, fontWeight: '500' },
  questionTextCompact: { fontSize: 14, lineHeight: 21, fontWeight: '600' },
  questionTextSecondaryCompact: { fontSize: 13, lineHeight: 19, fontWeight: '400' },
  questionMeta: { fontSize: 11, marginTop: 10 },
  bilingualStack: { gap: 7 },
  bilingualBlock: { gap: 2 },
  bilingualDividerH: { height: 1, width: '100%' },
  bilingualRow: { flexDirection: 'row', alignItems: 'stretch', gap: 14 },
  bilingualCol: { flex: 1, gap: 4 },
  bilingualDividerV: { width: 1, alignSelf: 'stretch' },
  langMiniTag: { fontSize: 10, fontWeight: '800', color: '#C85C3E', textTransform: 'uppercase', letterSpacing: 0.4 },

  /* ── Options ── */
  optionsWrap: { gap: 10 },
  option: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    padding: 16, borderRadius: 18, borderWidth: 1,
    shadowColor: '#000', shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.03, shadowRadius: 4, elevation: 1,
  },
  optionCompact: {
    padding: 10, borderRadius: 14, gap: 9,
  },
  optionLetter: {
    width: 36, height: 36, borderRadius: 12,
    alignItems: 'center', justifyContent: 'center', flexShrink: 0,
  },
  optionLetterCompact: {
    width: 28, height: 28, borderRadius: 9,
  },
  optionLetterText: { fontSize: 14, fontWeight: '800' },
  optionText: { flex: 1, fontSize: 15, lineHeight: 21 },
  optionTextCompact: { fontSize: 13.5, lineHeight: 19 },
  optionTextSecondaryCompact: { fontSize: 12, lineHeight: 17 },
  optionBilingualStack: { flex: 1, gap: 3 },
  optionBilingualRow: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
  optionDividerV: { width: 1, alignSelf: 'stretch' },
  skipHint: { alignItems: 'center', paddingVertical: 8 },
  skipHintText: { fontSize: 13 },

  /* ── Bottom nav ── */
  bottomNav: {
    paddingHorizontal: 12, paddingTop: 8, borderTopWidth: 1,
  },
  bottomNavTopRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 10 },
  reviewToggleBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 6, paddingVertical: 10, borderRadius: 12, borderWidth: 1,
  },
  reviewToggleText: { fontSize: 12, fontWeight: '700' },
  gridBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 6, paddingVertical: 10, borderRadius: 12, borderWidth: 1,
  },
  gridBtnText: { fontSize: 12, fontWeight: '700', color: '#C85C3E' },
  bottomNavMainRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  navBtnPrev: {
    width: 46, height: 46, borderRadius: 13, borderWidth: 1,
    alignItems: 'center', justifyContent: 'center',
  },
  navIconActionBtn: {
    height: 46, paddingHorizontal: 12, borderRadius: 13, borderWidth: 1,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5,
  },
  navBtnCompact: {
    width: 42, height: 42, paddingHorizontal: 0, borderRadius: 12,
  },
  nextBtn: { flex: 1, borderRadius: 13, overflow: 'hidden' },
  nextBtnGrad: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    height: 46,
  },
  nextBtnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },

  /* ── Grid Modal ── */
  gridLegend: {
    flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10,
    padding: 12, backgroundColor: 'rgba(0,0,0,0.02)', borderRadius: 12,
  },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6, width: '45%' },
  legendBox: {
    width: 20, height: 20, borderRadius: 6, borderWidth: 1,
    alignItems: 'center', justifyContent: 'center',
  },
  legendBadge: {
    position: 'absolute', top: -3, right: -3, width: 8, height: 8, borderRadius: 4,
    borderWidth: 1, borderColor: '#FFF',
  },
  legendLabel: { fontSize: 11, flex: 1 },
  gridContainer: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, justifyContent: 'flex-start' },
  gridSquare: {
    width: 44, height: 44, borderRadius: 12,
    alignItems: 'center', justifyContent: 'center',
  },
  gridSquareText: { fontSize: 16 },
  gridSquareBadge: {
    position: 'absolute', top: -4, right: -4, width: 12, height: 12, borderRadius: 6,
    borderWidth: 2, borderColor: '#FFF',
  },

  /* ── Modal ── */
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  modalSheet: {
    borderTopLeftRadius: 28, borderTopRightRadius: 28,
    padding: 24, paddingBottom: 36, gap: 0,
  },
  modalHandle: {
    width: 40, height: 4, borderRadius: 2, backgroundColor: '#E5E7EB',
    alignSelf: 'center', marginBottom: 20,
  },
  modalBrand: { flexDirection: 'row', alignItems: 'center', gap: 10, justifyContent: 'center', marginBottom: 16 },
  modalBrandIcon: { width: 36, height: 36, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  modalBrandText: { fontSize: 18, fontWeight: '800' },
  modalTitle: { fontSize: 20, fontWeight: '700', textAlign: 'center', marginBottom: 8 },
  modalSub: { fontSize: 13, textAlign: 'center', marginBottom: 20, lineHeight: 20 },
  modalStats: { flexDirection: 'row', gap: 10, marginBottom: 20 },
  modalStatBox: { flex: 1, borderRadius: 16, padding: 14, alignItems: 'center', gap: 4 },
  modalStatVal: { fontSize: 24, fontWeight: '800' },
  modalStatLabel: { fontSize: 11 },
  modalSubmitBtn: { borderRadius: 18, overflow: 'hidden', marginBottom: 12 },
  modalSubmitBtnGrad: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 16,
  },
  modalSubmitBtnText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
  modalCancelBtn: { paddingVertical: 14, borderRadius: 16, borderWidth: 1.5, alignItems: 'center' },
  modalCancelBtnText: { fontSize: 15, fontWeight: '600' },

  /* ══════════════════════════════════════
     RESULT SCREEN — Certificate Header
  ══════════════════════════════════════ */
  certHeader: {
    paddingHorizontal: 20, paddingBottom: 28, overflow: 'hidden',
  },
  certBlob1: {
    position: 'absolute', width: 280, height: 280, borderRadius: 140,
    backgroundColor: 'rgba(255,255,255,0.06)', top: -80, right: -70,
  },
  certBlob2: {
    position: 'absolute', width: 140, height: 140, borderRadius: 70,
    backgroundColor: 'rgba(255,255,255,0.05)', bottom: -20, left: -30,
  },
  certTopBar: {
    flexDirection: 'row', alignItems: 'center', marginBottom: 18,
  },
  certBackBtn: {
    width: 36, height: 36, borderRadius: 11,
    backgroundColor: 'rgba(255,255,255,0.15)',
    alignItems: 'center', justifyContent: 'center', marginRight: 12,
  },
  certBranding: { flexDirection: 'row', alignItems: 'center', flex: 1, gap: 10 },
  certLogoBox: {
    width: 34, height: 34, borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center', justifyContent: 'center',
  },
  certBrandName: { fontSize: 15, fontWeight: '800', color: '#FFFFFF' },
  certBrandSub: { fontSize: 10, color: 'rgba(255,255,255,0.65)', marginTop: 1 },
  certStatusBadge: {
    paddingHorizontal: 12, paddingVertical: 5, borderRadius: 20, borderWidth: 1,
  },
  certStatusText: { fontSize: 11, fontWeight: '800', letterSpacing: 0.5 },
  certSep: {
    height: 1, backgroundColor: 'rgba(255,255,255,0.15)', marginBottom: 20,
  },

  /* score row */
  certScoreRow: { flexDirection: 'row', alignItems: 'center', gap: 18, marginBottom: 18 },
  certRingWrap: { alignItems: 'center', justifyContent: 'center' },
  certRingOuter: {
    width: 100, height: 100, borderRadius: 50,
    backgroundColor: 'rgba(255,255,255,0.15)',
    borderWidth: 2, borderColor: 'rgba(255,255,255,0.3)',
    alignItems: 'center', justifyContent: 'center',
  },
  certRingInner: {
    flexDirection: 'row', alignItems: 'flex-end',
  },
  certPct: { fontSize: 34, fontWeight: '900', color: '#FFFFFF', lineHeight: 40 },
  certPctSym: { fontSize: 14, color: 'rgba(255,255,255,0.7)', marginBottom: 5 },
  certScoreRight: { flex: 1 },
  certScoreLabel: { fontSize: 13, fontWeight: '700', color: '#FFFFFF', marginBottom: 8 },
  certProgressBar: {
    height: 6, borderRadius: 3,
    backgroundColor: 'rgba(255,255,255,0.2)', overflow: 'hidden', marginBottom: 6,
  },
  certProgressFill: { height: 6, borderRadius: 3 },
  certScoreSub: { fontSize: 10, color: 'rgba(255,255,255,0.65)', marginBottom: 10 },
  certGradePill: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingHorizontal: 12, paddingVertical: 6, borderRadius: 20, alignSelf: 'flex-start',
  },
  certGradeVal: { fontSize: 16, fontWeight: '900' },
  certGradeSub: { fontSize: 10, fontWeight: '600' },

  /* meta row */
  certMeta: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  certMetaChip: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    backgroundColor: 'rgba(255,255,255,0.12)',
    paddingHorizontal: 10, paddingVertical: 5, borderRadius: 20,
  },
  certMetaText: { fontSize: 11, color: 'rgba(255,255,255,0.85)', fontWeight: '500' },

  /* ══════════════════════════════════════
     MARKSHEET CARD
  ══════════════════════════════════════ */
  marksheetCard: {
    marginHorizontal: 14, marginTop: -20, marginBottom: 14,
    borderRadius: 24, backgroundColor: '#FFFFFF',
    shadowColor: '#000', shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.10, shadowRadius: 24, elevation: 8,
    overflow: 'hidden',
  },
  cardAccentBar: { height: 4 },
  cardHeader: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 18, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: '#F3F4F6',
  },
  cardHeaderTitle: { fontSize: 12, fontWeight: '800', color: '#374151', letterSpacing: 1.2 },
  cardHeaderSub: { fontSize: 10, color: '#9CA3AF', marginTop: 2 },
  cardSeal: {
    width: 36, height: 36, borderRadius: 18, borderWidth: 1.5,
    alignItems: 'center', justifyContent: 'center',
  },

  /* detail table */
  tableSection: { borderBottomWidth: 1, borderBottomColor: '#F3F4F6' },
  tableSectionTitle: {
    fontSize: 10, fontWeight: '800', color: '#9CA3AF', letterSpacing: 1.5,
    paddingHorizontal: 18, paddingTop: 14, paddingBottom: 8,
  },
  tableRow: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: 18, paddingVertical: 10,
  },
  tableRowLabel: { fontSize: 12, color: '#6B7280', fontWeight: '500', width: 90 },
  tableRowDivider: { width: 1, height: 14, backgroundColor: '#E5E7EB', marginHorizontal: 10 },
  tableRowValue: { fontSize: 13, color: '#111827', fontWeight: '600', flex: 1 },

  /* marks table */
  marksSection: { borderBottomWidth: 1, borderBottomColor: '#F3F4F6' },
  marksHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingRight: 18,
  },
  schemeBadge: {
    backgroundColor: '#FDECE6',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#F5C6B3',
  },
  schemeBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#C85C3E',
  },
  schemeTabsRow: {
    flexDirection: 'row',
    backgroundColor: '#F3F4F6',
    borderRadius: 12,
    padding: 3,
    marginHorizontal: 16,
    marginBottom: 10,
    gap: 4,
  },
  schemeTab: {
    flex: 1,
    paddingVertical: 7,
    alignItems: 'center',
    borderRadius: 9,
  },
  schemeTabActive: {
    backgroundColor: '#FFFFFF',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 2,
    elevation: 2,
  },
  schemeTabText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#6B7280',
  },
  schemeTabTextActive: {
    fontWeight: '800',
    color: '#C85C3E',
  },
  negativeLostSub: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#DC2626',
    marginTop: 2,
  },
  marksTableHead: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: 18, paddingVertical: 7,
    backgroundColor: '#F9FAFB', borderBottomWidth: 1, borderBottomColor: '#F3F4F6',
  },
  marksHeadCell: { fontSize: 9, fontWeight: '700', color: '#9CA3AF', letterSpacing: 0.8, flex: 1 },
  marksRow: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: 18, paddingVertical: 9,
  },
  marksRowLeft: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 },
  marksRowIcon: {
    width: 24, height: 24, borderRadius: 8,
    alignItems: 'center', justifyContent: 'center',
  },
  marksRowLabel: { fontSize: 12, color: '#374151', fontWeight: '500' },
  marksRowVal: { fontSize: 14, fontWeight: '800', minWidth: 44, textAlign: 'center' },
  marksRowBar: {
    width: 60, height: 6, borderRadius: 3,
    backgroundColor: '#F3F4F6', overflow: 'hidden', marginLeft: 10,
  },
  marksRowBarFill: { height: 6, borderRadius: 3 },
  marksScoreRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 18, paddingVertical: 13, borderTopWidth: 1, borderTopColor: 'rgba(0,0,0,0.05)',
  },
  marksScoreLabel: { fontSize: 13, fontWeight: '800', letterSpacing: 0.5 },
  marksScorePct: { fontSize: 20, fontWeight: '900' },

  /* grade panel */
  gradePanel: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    margin: 14, padding: 16, borderRadius: 18, borderWidth: 1.5,
  },
  gradePanelLeft: { flex: 1 },
  gradePanelTitle: { fontSize: 12, fontWeight: '800', letterSpacing: 0.8 },
  gradePanelGpa: { fontSize: 12, marginTop: 3 },
  gradePanelStatus: { fontSize: 12, fontWeight: '700', marginTop: 5 },
  gradeSeal: {
    width: 60, height: 60, borderRadius: 30, borderWidth: 2.5,
    alignItems: 'center', justifyContent: 'center', marginLeft: 12,
  },
  gradeSealLetter: { fontSize: 26, fontWeight: '900' },

  /* drill mistakes banner */
  drillMistakesBanner: {
    marginHorizontal: 14, marginTop: 12, borderRadius: 14, overflow: 'hidden',
    shadowColor: '#C85C3E', shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25, shadowRadius: 8, elevation: 4,
  },
  diagnoseMistakesBanner: {
    marginHorizontal: 14, marginTop: 10, borderRadius: 14, overflow: 'hidden',
    shadowColor: '#7C3AED', shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25, shadowRadius: 8, elevation: 4,
  },
  askAiTutorCardBtn: {
    borderRadius: 12,
    overflow: 'hidden',
    marginTop: 8,
  },
  askAiTutorGrad: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 14,
  },
  askAiTutorText: {
    color: '#FFFFFF',
    fontSize: 12.5,
    fontWeight: '700',
  },
  drillMistakesGrad: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, paddingVertical: 14,
  },
  drillMistakesLeft: {
    flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1,
  },
  drillMistakesTitle: {
    fontSize: 14, fontWeight: '800', color: '#FFFFFF',
  },
  drillMistakesSub: {
    fontSize: 11, color: 'rgba(255,255,255,0.85)', marginTop: 2,
  },

  /* action buttons */
  resultActions: { flexDirection: 'row', gap: 10, paddingHorizontal: 14, paddingVertical: 14 },
  resultBtnOutline: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 6, paddingVertical: 13, borderRadius: 14, borderWidth: 1.5,
  },
  resultBtnOutlineText: { fontSize: 14, fontWeight: '700' },
  resultBtnFill: { flex: 1, borderRadius: 14, overflow: 'hidden' },
  resultBtnGrad: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 6, paddingVertical: 13,
  },
  resultBtnFillText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },

  /* official footer */
  certFooter: {
    paddingHorizontal: 18, paddingBottom: 18, paddingTop: 4,
  },
  certFooterLine: { height: 1, backgroundColor: '#F3F4F6', marginBottom: 14 },
  certFooterContent: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginBottom: 8 },
  certFooterLogo: {
    width: 30, height: 30, borderRadius: 9,
    alignItems: 'center', justifyContent: 'center', flexShrink: 0,
  },
  certFooterTitle: { fontSize: 11, fontWeight: '700', color: '#374151' },
  certFooterSub: { fontSize: 10, color: '#9CA3AF', lineHeight: 15, marginTop: 2 },
  certFooterDate: { fontSize: 10, color: '#9CA3AF', textAlign: 'right' },

  /* ══════════════════════════════════════
     REVIEW SECTION
  ══════════════════════════════════════ */
  reviewSection: { paddingHorizontal: 14, paddingBottom: 8 },
  reviewSectionHeader: {
    flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12,
  },
  reviewHeaderIcon: {
    width: 28, height: 28, borderRadius: 9,
    alignItems: 'center', justifyContent: 'center',
  },
  reviewSectionTitle: { fontSize: 15, fontWeight: '800', color: '#111827', flex: 1 },
  reviewCountBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20 },
  reviewCountText: { fontSize: 11, fontWeight: '700' },
  reviewCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16, padding: 14, borderWidth: 1,
    borderLeftWidth: 3, marginBottom: 8,
    shadowColor: '#000', shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.03, shadowRadius: 4, elevation: 1,
  },
  reviewCardHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  reviewCardExpandZone: { flex: 1, flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  reviewQNum: {
    minWidth: 26, height: 26, borderRadius: 8,
    alignItems: 'center', justifyContent: 'center', flexShrink: 0,
    paddingHorizontal: 5,
  },
  reviewQNumText: { fontSize: 11, fontWeight: '800' },
  reviewQuestion: { fontSize: 13, lineHeight: 19, flex: 1, color: '#111827' },
  reviewCardIcons: { alignItems: 'center', gap: 4 },
  saveQBtn: { padding: 4, marginTop: 2 },
  reviewExpanded: { marginTop: 12, gap: 7 },
  reviewOption: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    padding: 10, borderRadius: 12, borderWidth: 1,
  },
  reviewOptText: { fontSize: 13, lineHeight: 18 },
  solutionBox: {
    borderRadius: 12, padding: 12, gap: 5, backgroundColor: '#F6DFD2', marginTop: 4,
  },
  solutionHeader: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  solutionLabel: { fontSize: 12, fontWeight: '700', color: '#C85C3E' },
  solutionText: { fontSize: 13, lineHeight: 20, color: '#374151' },
  tipText: { fontSize: 12, lineHeight: 18, color: '#6B7280' },

  /* text diagram block */
  diagramBox: {
    backgroundColor: '#6B382C',
    borderRadius: 12,
    padding: 12,
    marginHorizontal: 16,
    marginBottom: 10,
  },
  diagramHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 8,
  },
  diagramDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#818CF8',
  },
  diagramLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: '#818CF8',
    letterSpacing: 1.2,
    textTransform: 'uppercase',
  },
  diagramText: {
    fontFamily: 'monospace',
    fontSize: 12,
    lineHeight: 18,
    color: '#E0E7FF',
  },

});
