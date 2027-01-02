import { useApp } from '@/context/AppContext';
import { aiExtApi, eduApi, getId, normalizeYunoraQuestion } from '@/services/api';
import type { Chapter, Question, QuestionTranslation, Subject, Topic } from '@/services/api';
import { detectTextLanguage, getAllowedLanguages, LANGUAGES, translateText } from '@/services/translate';
import { renderLatexToHtml } from '@/utils/latex';
import { printHtmlOnWeb } from '@/utils/pdfExport';
import { loadQuestions, saveQuestions } from '@/store/questionStore';
import { KNOWLEDGE_PARK_LOGO_DATA_URL } from '@/constants/branding';
import { Ionicons } from '@expo/vector-icons';
import { useQueries, useQuery } from '@tanstack/react-query';
import katex from 'katex';
import * as Print from 'expo-print';
import * as ImagePicker from 'expo-image-picker';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import MathText from '@/components/MathText';
import ReportQuestionModal, { type ReportQuestionTarget } from '@/components/ReportQuestionModal';
import {
  ActivityIndicator,
  Alert,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

type BuildMode = 'chapter' | 'difficulty' | 'random' | 'custom' | 'quality_cards';
type Difficulty = 'easy' | 'medium' | 'hard' | 'advanced';
type AnswerKeyMode = 'none' | 'key_end' | 'solutions_end' | 'inline';
type ColumnLayout = 'single' | 'double';

type PaperQuestion = Question & {
  _key: string;
  _subjectId: string;
  _subjectName: string;
  _chapterKey: string;
  _chapterName: string;
  _topicId?: string;
  _topicName?: string;
  _editedText?: string;
  _editedOptions?: string[];
  _editedAnswer?: string;
  _editedExplanation?: string;
  _imageDataUrl?: string;
  _manualMarks?: number;
  _subsectionName?: string;
};
type PaperSection = { id: string; title: string; subsections: string[]; questionKeys: string[]; questions: PaperQuestion[]; orderKeys: string[] };
type PaperChapter = Chapter & { _key: string; _subjectId: string; _subjectName: string };
type PaperTopic = Topic & { _key: string; _chapterKey: string; _chapterName: string; _subjectName: string };

const MODES: { value: BuildMode; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { value: 'chapter', label: 'By chapter', icon: 'library-outline' },
  { value: 'difficulty', label: 'By difficulty', icon: 'speedometer-outline' },
  { value: 'random', label: 'Random paper', icon: 'shuffle-outline' },
  { value: 'custom', label: 'Custom paper', icon: 'options-outline' },
  { value: 'quality_cards', label: 'Quality cards', icon: 'albums-outline' },
];
const DIFFICULTIES: { value: Difficulty; label: string; color: string }[] = [
  { value: 'easy', label: 'Easy', color: '#4F936C' },
  { value: 'medium', label: 'Medium', color: '#D28A25' },
  { value: 'hard', label: 'Hard', color: '#C85C3E' },
  { value: 'advanced', label: 'Advanced', color: '#7653A4' },
];

function coerceTextValue(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (typeof val === 'object') {
    const o = val as Record<string, any>;
    if (o.text !== undefined && o.text !== null) return coerceTextValue(o.text);
    if (o.label !== undefined && o.label !== null) return coerceTextValue(o.label);
    if (o.value !== undefined && o.value !== null) return coerceTextValue(o.value);
    if (o.name !== undefined && o.name !== null) return coerceTextValue(o.name);
    return '';
  }
  return String(val);
}

function escapeHtml(value: unknown): string {
  return coerceTextValue(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]!);
}

function renderTextHtml(input: unknown): string {
  const text = coerceTextValue(input);
  return renderLatexToHtml(text);
}

function cleanOptionText(option: unknown): string {
  const str = coerceTextValue(option);
  if (!str) return '';
  return str.replace(/^(?:\(?[A-Ea-e]\)?[.:\-]\s*|\(?[A-Ea-e]\)\s*)/, '').trim();
}

function getQuestionPrompt(q: PaperQuestion): string {
  return coerceTextValue(q?._editedText ?? q?.question);
}

function getQuestionOptions(q: PaperQuestion): string[] {
  const raw = q?._editedOptions ?? q?.options;
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => coerceTextValue(item));
}

function getQuestionAnswer(q: PaperQuestion): string {
  return coerceTextValue(q?._editedAnswer ?? q?.answer);
}

function getQuestionExplanation(q: PaperQuestion): string {
  const custom = coerceTextValue(q?._editedExplanation ?? q?.explanation ?? q?.solution);
  if (custom.trim()) return custom.trim();
  const ans = formatAnswer(q);
  if (ans.trim()) return `The correct choice is ${ans}.`;
  return '';
}

function getLocalizedPaperFields(q: PaperQuestion, langCode?: string) {
  const basePrompt = getQuestionPrompt(q);
  const baseOpts = getQuestionOptions(q);
  const baseAnswer = getQuestionAnswer(q);
  const baseExpl = getQuestionExplanation(q);
  if (!langCode || q?._editedText || q?._editedOptions) {
    return { prompt: basePrompt, options: baseOpts, answer: baseAnswer, explanation: baseExpl };
  }
  const srcCode = detectTextLanguage(q?.question || '');
  if (langCode === srcCode) {
    return { prompt: basePrompt, options: baseOpts, answer: baseAnswer, explanation: baseExpl };
  }
  const tr = q?.translations?.[langCode];
  if (!tr || !tr.question) {
    return { prompt: basePrompt, options: baseOpts, answer: baseAnswer, explanation: baseExpl };
  }
  const trOpts = Array.isArray(tr.options) && tr.options.length === baseOpts.length
    ? tr.options.map((o) => coerceTextValue(o))
    : baseOpts;
  const trExpl = coerceTextValue(tr.explanation ?? tr.solution).trim();
  return {
    prompt: coerceTextValue(tr.question) || basePrompt,
    options: trOpts,
    answer: baseAnswer,
    explanation: trExpl || baseExpl,
  };
}

function formatAnswer(question: PaperQuestion): string {
  const answer = getQuestionAnswer(question).trim();
  const options = getQuestionOptions(question);
  const letter = answer.match(/^([A-E])(?:[).:]|$)/i)?.[1]?.toUpperCase();
  if (letter && options.length) {
    const index = letter.charCodeAt(0) - 'A'.charCodeAt(0);
    if (options[index]) return `${letter}. ${cleanOptionText(options[index])}`;
  }
  return cleanOptionText(answer);
}

function extractLetterOrAnswer(question: PaperQuestion): string {
  const answer = getQuestionAnswer(question).trim();
  const options = getQuestionOptions(question);
  const letter = answer.match(/^([A-E])(?:[).:]|$)/i)?.[1]?.toUpperCase();
  if (letter) return `(${letter})`;
  if (options.length) {
    const matchIdx = options.findIndex((o) => cleanOptionText(o).toLowerCase() === cleanOptionText(answer).toLowerCase());
    if (matchIdx >= 0) return `(${String.fromCharCode(65 + matchIdx)})`;
  }
  return answer || '—';
}

function formatDiagram(question: Question): string {
  if (question.textDiagram) return `<pre class="diagram">${escapeHtml(question.textDiagram)}</pre>`;
  const diagramUrl = typeof question.diagram === 'string'
    ? question.diagram
    : question.diagram?.url;
  if (typeof diagramUrl === 'string' && /^(https:\/\/|data:image\/)/i.test(diagramUrl)) {
    return `<img class="diagramImage" src="${escapeHtml(diagramUrl)}" alt="Question diagram">`;
  }
  return '';
}

function getQuestionSourceLabel(question: PaperQuestion): string {
  return question._key.startsWith('generated:') || question._key.startsWith('direct_')
    ? '✨ AI Generated'
    : '🏛️ Question Bank';
}

function formatDurationLabel(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^\d+$/.test(trimmed)) {
    const mins = Number.parseInt(trimmed, 10);
    if (mins >= 60 && mins % 60 === 0) {
      const hrs = mins / 60;
      return `${hrs} HOUR${hrs === 1 ? '' : 'S'}`;
    }
    return `${mins} MINUTE${mins === 1 ? '' : 'S'}`;
  }
  return trimmed.toUpperCase();
}

function escapeCssContent(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ');
}

function makeQuestionSheetHtml({
  subject,
  title,
  academicSession,
  instructions,
  institution,
  institutionNameSize = 14,
  institutionLogo,
  logoSize = 72,
  logoPosition = 'left',
  showStudentFields,
  examName,
  grade,
  duration,
  watermark,
  watermarkContent = 'text',
  watermarkPattern = 'diagonal',
  watermarkSize = 44,
  watermarkOpacity = 0.15,
  watermarkLogo = '',
  footer,
  footerRight,
  pageSize,
  columnLayout = 'single',
  languages = [],
  showPageNumbers,
  showAnswerLines,
  questions,
  sections,
  marks,
  answerKeyMode,
}: {
  subject: string;
  title: string;
  academicSession: string;
  instructions: string;
  institution: string;
  institutionNameSize?: number;
  institutionLogo: string;
  logoSize?: number;
  logoPosition?: 'left' | 'top-center' | 'right';
  showStudentFields: boolean;
  examName: string;
  grade: string;
  duration: string;
  watermark: string;
  watermarkContent?: 'text' | 'logo' | 'both';
  watermarkPattern?: 'diagonal' | 'tiled' | 'horizontal' | 'top_bottom';
  watermarkSize?: number;
  watermarkOpacity?: number;
  watermarkLogo?: string;
  footer: string;
  footerRight: string;
  pageSize: 'A4' | 'Letter';
  columnLayout?: ColumnLayout;
  languages?: string[];
  showPageNumbers: boolean;
  showAnswerLines: boolean;
  questions: PaperQuestion[];
  sections?: PaperSection[];
  marks: (question: PaperQuestion) => number;
  answerKeyMode: AnswerKeyMode;
}): string {
  const cleanLangs = Array.from(new Set(languages.map((l) => l.trim()).filter(Boolean))).slice(0, 2);
  const isBilingual = cleanLangs.length === 2;
  const isBilingualSideBySide = isBilingual && columnLayout === 'double';
  const lang1 = cleanLangs[0];
  const lang2 = cleanLangs[1];

  const renderOptionsBlock = (opts: string[], compactTwoCol = false) => {
    if (!opts.length) return '';
    const cleanedOpts = opts.map((opt) => cleanOptionText(opt));
    const maxLen = Math.max(...cleanedOpts.map((o) => o.length), 0);
    const hasMultiLineOrBlock = cleanedOpts.some((o) => o.includes('\n') || o.includes('$$') || o.includes('\\['));
    const gridClass = compactTwoCol
      ? (!hasMultiLineOrBlock && maxLen <= 34 ? 'optionsGrid2' : 'optionsGrid1')
      : !hasMultiLineOrBlock && maxLen <= 18
        ? 'optionsGrid4'
        : !hasMultiLineOrBlock && maxLen <= 44
          ? 'optionsGrid2'
          : 'optionsGrid1';
    return `<div class="optionsGrid ${gridClass}">${cleanedOpts
      .map((optText, optIdx) => {
        const letter = String.fromCharCode(65 + optIdx);
        return `<div class="optionCell"><span class="optionLabel">(${letter})</span><span class="optionText">${renderTextHtml(optText)}</span></div>`;
      })
      .join('')}</div>`;
  };

  const renderQuestion = (question: PaperQuestion, index: number) => {
    const manualImage = question._imageDataUrl
      ? `<img class="diagramImage" src="${escapeHtml(question._imageDataUrl)}" alt="Diagram">`
      : '';
    const m = marks(question);

    if (isBilingualSideBySide && lang1 && lang2) {
      const f1 = getLocalizedPaperFields(question, lang1);
      const f2 = getLocalizedPaperFields(question, lang2);
      const opts1 = renderOptionsBlock(f1.options, true);
      const opts2 = renderOptionsBlock(f2.options, true);
      const resolvedAnswer = formatAnswer(question);
      const ansHtml = answerKeyMode === 'inline' && resolvedAnswer
        ? `<div class="inlineAnswer"><strong>Ans:</strong> ${renderTextHtml(resolvedAnswer)}</div>`
        : '';
      const exp1 = answerKeyMode === 'inline' && f1.explanation
        ? `<div class="inlineExplanation"><strong>Explanation:</strong> ${renderTextHtml(f1.explanation)}</div>`
        : '';
      const exp2 = answerKeyMode === 'inline' && f2.explanation
        ? `<div class="inlineExplanation">${renderTextHtml(f2.explanation)}</div>`
        : '';
      const lineCount = Math.min(Math.max(2, Math.round(m || 2)), 4);
      const answerSpace =
        answerKeyMode !== 'inline' && showAnswerLines && f1.options.length === 0
          ? `<div class="answerLines">${'<div class="answerWriteLine"></div>'.repeat(lineCount)}</div>`
          : '';
      const sharedDiagram = `${manualImage}${formatDiagram(question)}`;
      return `<article class="question bilingualSplit">
        <div class="biCol biColLeft">
          <div class="promptRow"><span class="qNum">${index + 1}.</span><div class="qText">${renderTextHtml(f1.prompt)}</div><span></span></div>
          ${sharedDiagram}${opts1}${answerSpace}${ansHtml}${exp1}
        </div>
        <div class="biCol biColRight">
          <div class="promptRow"><span class="qNum">${index + 1}.</span><div class="qText">${renderTextHtml(f2.prompt)}</div><span class="qMarks">[${m} mark${m === 1 ? '' : 's'}]</span></div>
          ${opts2}${answerSpace}${ansHtml}${exp2}
        </div>
      </article>`;
    }

    if (isBilingual && lang1 && lang2) {
      const f1 = getLocalizedPaperFields(question, lang1);
      const f2 = getLocalizedPaperFields(question, lang2);
      const samePrompt = f1.prompt.trim() === f2.prompt.trim();
      const opts1 = renderOptionsBlock(f1.options, false);
      const sameOpts = f1.options.length === f2.options.length && f1.options.every((o, i) => cleanOptionText(o) === cleanOptionText(f2.options[i]));
      const opts2 = !sameOpts ? renderOptionsBlock(f2.options, false) : '';
      const resolvedAnswer = formatAnswer(question);
      const answer = answerKeyMode === 'inline' && resolvedAnswer
        ? `<div class="inlineAnswer"><strong>Correct Answer:</strong> ${renderTextHtml(resolvedAnswer)}</div>`
        : '';
      const explanation = answerKeyMode === 'inline' && f1.explanation
        ? `<div class="inlineExplanation"><strong>Explanation:</strong> ${renderTextHtml(f1.explanation)}${f2.explanation && f2.explanation.trim() !== f1.explanation.trim() ? `<div style="margin-top:4px;border-top:1px dashed #ccc;padding-top:4px;">${renderTextHtml(f2.explanation)}</div>` : ''}</div>`
        : '';
      const lineCount = Math.min(Math.max(2, Math.round(m || 2)), 5);
      const answerSpace =
        answerKeyMode !== 'inline' && showAnswerLines && f1.options.length === 0
          ? `<div class="answerLines">${'<div class="answerWriteLine"></div>'.repeat(lineCount)}</div>`
          : '';
      return `<article class="question">
        <div class="promptRow"><span class="qNum">${index + 1}.</span><div class="qText">${renderTextHtml(f1.prompt)}${!samePrompt ? `<div class="biStackedSecond">${renderTextHtml(f2.prompt)}</div>` : ''}</div><span class="qMarks">[${m} mark${m === 1 ? '' : 's'}]</span></div>
        ${manualImage}${formatDiagram(question)}${opts1}${opts2 ? `<div class="biStackedOpts">${opts2}</div>` : ''}${answerSpace}${answer}${explanation}
      </article>`;
    }

    const single = getLocalizedPaperFields(question, lang1);
    const optionsHtml = renderOptionsBlock(single.options, columnLayout === 'double');
    const resolvedAnswer = formatAnswer(question);
    const answer = answerKeyMode === 'inline' && resolvedAnswer
      ? `<div class="inlineAnswer"><strong>Correct Answer:</strong> ${renderTextHtml(resolvedAnswer)}</div>`
      : '';
    const explanation = answerKeyMode === 'inline' && single.explanation
      ? `<div class="inlineExplanation"><strong>Explanation:</strong> ${renderTextHtml(single.explanation)}</div>`
      : '';
    const lineCount = Math.min(Math.max(2, Math.round(m || 2)), 5);
    const answerSpace =
      answerKeyMode !== 'inline' && showAnswerLines && single.options.length === 0
        ? `<div class="answerLines">${'<div class="answerWriteLine"></div>'.repeat(lineCount)}</div>`
        : '';
    return `<article class="question"><div class="promptRow"><span class="qNum">${index + 1}.</span><div class="qText">${renderTextHtml(single.prompt)}</div><span class="qMarks">[${m} mark${m === 1 ? '' : 's'}]</span></div>${manualImage}${formatDiagram(question)}${optionsHtml}${answerSpace}${answer}${explanation}</article>`;
  };

  let questionNumber = 0;
  const nonEmptySections = sections?.filter((section) => section.questions.length > 0);
  const questionBlocks = nonEmptySections?.length
    ? nonEmptySections.map((section) => {
      const sectionQuestions = section.questions;
      const sectionMarks = sectionQuestions.reduce((sum, q) => sum + marks(q), 0);
      const showSubsectionHeading =
        section.subsections.length > 1 ||
        (section.subsections[0] && section.subsections[0].trim() !== 'Part 1');
      const sectionBody = section.subsections.map((subsection) => {
        const subsectionQuestions = sectionQuestions
          .filter((question) => question._subsectionName === subsection);
        return subsectionQuestions.length
          ? `${showSubsectionHeading ? `<h3 class="subsectionHeading">${escapeHtml(subsection)}</h3>` : ''}${subsectionQuestions.map((question) => renderQuestion(question, questionNumber++)).join('')}`
          : '';
      }).join('') + sectionQuestions
        .filter((question) => !question._subsectionName)
        .map((question) => renderQuestion(question, questionNumber++))
        .join('');
      return `<section class="paperSection"><div class="sectionHeaderRow"><span class="sectionSpacer"></span><h2 class="sectionHeading">${escapeHtml(section.title.toUpperCase())}</h2><span class="sectionMarks">(Marks: ${sectionMarks})</span></div>${sectionBody}</section>`;
    }).join('')
    : questions.map((question) => renderQuestion(question, questionNumber++)).join('');

  const allQuestionsList: PaperQuestion[] = sections?.length
    ? sections.flatMap((s) => s.questions)
    : questions;
  const totalPaperMarks = allQuestionsList.reduce((sum, q) => sum + marks(q), 0);
  const formattedDuration = formatDurationLabel(duration);

  let endSectionHtml = '';
  if (answerKeyMode === 'key_end') {
    endSectionHtml = `
      <div class="pageBreak"></div>
      <section class="separateEndPage answerKeySection">
        <div class="endPageBanner">
          ${institutionLogo ? `<img class="endLogo" src="${escapeHtml(institutionLogo)}" alt="Institution logo">` : ''}
          ${institution.trim() ? `<div class="endPageInstitution">${escapeHtml(institution.trim())}</div>` : ''}
          <h2 class="endSectionTitle">${escapeHtml(title.toUpperCase())} — ANSWER KEY</h2>
          <p class="endSectionSub">SUBJECT: ${escapeHtml(subject.toUpperCase())} &nbsp;|&nbsp; TOTAL QUESTIONS: ${allQuestionsList.length} &nbsp;|&nbsp; MAXIMUM MARKS: ${totalPaperMarks}</p>
        </div>
        <div class="answerKeyGrid">
          ${allQuestionsList.map((q, idx) => `
            <div class="keyCell">
              <span class="keyNum">Q.${idx + 1}</span>
              <span class="keyVal">${renderTextHtml(extractLetterOrAnswer(q))}</span>
            </div>
          `).join('')}
        </div>
      </section>
    `;
  } else if (answerKeyMode === 'solutions_end') {
    endSectionHtml = `
      <div class="pageBreak"></div>
      <section class="separateEndPage solutionsSection">
        <div class="endPageBanner">
          ${institutionLogo ? `<img class="endLogo" src="${escapeHtml(institutionLogo)}" alt="Institution logo">` : ''}
          ${institution.trim() ? `<div class="endPageInstitution">${escapeHtml(institution.trim())}</div>` : ''}
          <h2 class="endSectionTitle">${escapeHtml(title.toUpperCase())} — SOLUTIONS &amp; MARKING SCHEME</h2>
          <p class="endSectionSub">SUBJECT: ${escapeHtml(subject.toUpperCase())} &nbsp;|&nbsp; TOTAL QUESTIONS: ${allQuestionsList.length} &nbsp;|&nbsp; MAXIMUM MARKS: ${totalPaperMarks}</p>
        </div>
        ${allQuestionsList.map((q, idx) => {
          const ans = formatAnswer(q);
          const f1Sol = getLocalizedPaperFields(q, lang1);
          const f2Sol = isBilingual && lang2 ? getLocalizedPaperFields(q, lang2) : null;
          const expl1 = f1Sol.explanation;
          const expl2 = f2Sol && f2Sol.explanation.trim() && f2Sol.explanation.trim() !== expl1.trim() ? f2Sol.explanation : '';
          return `
            <article class="solutionCard">
              <div class="solutionHead">
                <span class="solQNum">Question ${idx + 1}</span>
                ${ans ? `<span class="solAns">Answer: ${renderTextHtml(ans)}</span>` : ''}
              </div>
              ${expl1 ? `<div class="solBody">${renderTextHtml(expl1)}${expl2 ? `<div style="margin-top:5px;padding-top:5px;border-top:1px dashed #ccc">${renderTextHtml(expl2)}</div>` : ''}</div>` : '<div class="solBody emptySol">No additional explanation provided.</div>'}
            </article>
          `;
        }).join('')}
      </section>
    `;
  }

  const wmText = watermarkContent === 'logo' ? '' : watermark.trim().toUpperCase();
  const wmLogo = watermarkContent === 'text' ? '' : (watermarkLogo || institutionLogo);
  const clampedWmSize = Math.min(88, Math.max(18, Math.round(Number(watermarkSize) || 44)));
  const clampedWmOpacity = Math.min(0.45, Math.max(0.05, Number(watermarkOpacity) || 0.15));
  const wmTileFont = Math.max(14, Math.round(clampedWmSize * 0.45));
  const wmSingleImgPx = Math.round(clampedWmSize * 3.1);
  const wmTileImgPx = Math.max(48, Math.round(clampedWmSize * 1.45));

  const buildWmUnitHtml = (isTile: boolean) => {
    const imgPart = wmLogo
      ? `<img class="${isTile ? 'wmTileLogo' : 'wmSingleLogo'}" src="${escapeHtml(wmLogo)}" alt="">`
      : '';
    const txtPart = wmText
      ? `<div class="${isTile ? 'wmTileText' : 'wmSingleText'}">${escapeHtml(wmText)}</div>`
      : '';
    return `<div class="wmUnit">${imgPart}${txtPart}</div>`;
  };

  const watermarkMarkup = (wmText || wmLogo)
    ? watermarkPattern === 'tiled'
      ? `<div class="watermarkLayer watermarkTiled">${Array.from({ length: 12 }).map(() => buildWmUnitHtml(true)).join('')}</div>`
      : watermarkPattern === 'top_bottom'
        ? `<div class="watermarkLayer watermarkStack">${Array.from({ length: 3 }).map(() => buildWmUnitHtml(false)).join('')}</div>`
        : watermarkPattern === 'horizontal'
          ? `<div class="watermarkLayer watermarkHorizontal">${buildWmUnitHtml(false)}</div>`
          : `<div class="watermarkLayer watermarkDiagonal">${buildWmUnitHtml(false)}</div>`
    : '';
  const studentFieldsHtml = showStudentFields
    ? `<div class="studentFieldsRow"><span><strong>Student Name:</strong> ___________________________________</span><span><strong>Roll No:</strong> _____________</span><span><strong>Date:</strong> _____________</span></div>`
    : '';
  const instructionLines = instructions
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^\d+[\.\)]\s*/, ''))
    .filter(Boolean);
  const instructionsHtml = instructionLines.length
    ? `<section class="instructionsSection"><div class="instructionsHeading">GENERAL INSTRUCTIONS</div><ol class="instructionsList">${instructionLines
        .map((line) => `<li>${renderTextHtml(line)}</li>`)
        .join('')}</ol></section>`
    : '';

  const leftFooterText = footer.trim() || title.trim();
  const rightFooterText = footerRight.trim() || '';
  const cssTitle = escapeCssContent(title.trim().toUpperCase());
  const cssSubject = escapeCssContent(subject.trim().toUpperCase());
  const cssFooterLeft = escapeCssContent(leftFooterText.toUpperCase()) || ' ';
  const cssFooterRight = escapeCssContent(rightFooterText) || ' ';

  const clampedLogoSize = Math.min(240, Math.max(32, Math.round(Number(logoSize) || 72)));
  const clampedInstSize = Math.min(36, Math.max(9, Math.round(Number(institutionNameSize) || 14)));
  const sideSlotPx = Math.min(clampedLogoSize + 10, 180);
  const logoMaxHeightPx = Math.round(clampedLogoSize * (logoPosition === 'top-center' ? 0.65 : 0.85));
  const examHeaderCss = logoPosition === 'top-center'
    ? `.examHeader{display:flex;flex-direction:column;align-items:center;gap:6px;padding-bottom:10px}
    .headerLogoBox{display:flex;align-items:center;justify-content:center;width:100%;margin-bottom:2px}
    .logo{max-width:${clampedLogoSize}px;max-height:${logoMaxHeightPx}px;width:auto;height:auto;object-fit:contain;display:block}`
    : `.examHeader{display:grid;grid-template-columns:${sideSlotPx}px 1fr ${sideSlotPx}px;align-items:center;gap:10px;padding-bottom:10px}
    .headerLogoBox{display:flex;align-items:center;justify-content:${logoPosition === 'right' ? 'flex-end' : 'flex-start'}}
    .logo{max-width:${clampedLogoSize}px;max-height:${logoMaxHeightPx}px;width:auto;height:auto;object-fit:contain;display:block}`;
  const headerHtml = institutionLogo
    ? logoPosition === 'top-center'
      ? `<header class="examHeader"><div class="headerLogoBox"><img class="logo" src="${escapeHtml(institutionLogo)}" alt="Institution logo"></div><div class="headerCenter">${institution.trim() ? `<div class="institution">${escapeHtml(institution.trim())}</div>` : ''}<h1 class="paperTitle">${escapeHtml(title)}</h1><div class="paperSubject">SUBJECT: ${escapeHtml(subject)}</div>${academicSession.trim() ? `<div class="academicSession">ACADEMIC SESSION: ${escapeHtml(academicSession.trim())}</div>` : ''}</div></header>`
      : logoPosition === 'right'
        ? `<header class="examHeader"><div></div><div class="headerCenter">${institution.trim() ? `<div class="institution">${escapeHtml(institution.trim())}</div>` : ''}<h1 class="paperTitle">${escapeHtml(title)}</h1><div class="paperSubject">SUBJECT: ${escapeHtml(subject)}</div>${academicSession.trim() ? `<div class="academicSession">ACADEMIC SESSION: ${escapeHtml(academicSession.trim())}</div>` : ''}</div><div class="headerLogoBox"><img class="logo" src="${escapeHtml(institutionLogo)}" alt="Institution logo"></div></header>`
        : `<header class="examHeader"><div class="headerLogoBox"><img class="logo" src="${escapeHtml(institutionLogo)}" alt="Institution logo"></div><div class="headerCenter">${institution.trim() ? `<div class="institution">${escapeHtml(institution.trim())}</div>` : ''}<h1 class="paperTitle">${escapeHtml(title)}</h1><div class="paperSubject">SUBJECT: ${escapeHtml(subject)}</div>${academicSession.trim() ? `<div class="academicSession">ACADEMIC SESSION: ${escapeHtml(academicSession.trim())}</div>` : ''}</div><div></div></header>`
    : `<header class="examHeader"><div></div><div class="headerCenter">${institution.trim() ? `<div class="institution">${escapeHtml(institution.trim())}</div>` : ''}<h1 class="paperTitle">${escapeHtml(title)}</h1><div class="paperSubject">SUBJECT: ${escapeHtml(subject)}</div>${academicSession.trim() ? `<div class="academicSession">ACADEMIC SESSION: ${escapeHtml(academicSession.trim())}</div>` : ''}</div><div></div></header>`;

  const isTwoCol = columnLayout === 'double' && !isBilingualSideBySide;

  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.22/dist/katex.min.css"><style>
    @page{
      size:${pageSize} portrait;
      margin:${(isTwoCol || isBilingualSideBySide) ? '13mm 10mm 15mm 10mm' : '18mm 14mm 18mm 14mm'};
      @top-left{content:"${cssTitle}";font-family:"Times New Roman",Times,Georgia,serif;font-size:8.5pt;color:#444;border-bottom:0.75pt solid #888;padding-bottom:3pt;vertical-align:bottom}
      @top-center{content:" ";border-bottom:0.75pt solid #888;padding-bottom:3pt}
      @top-right{content:"${cssSubject}";font-family:"Times New Roman",Times,Georgia,serif;font-size:8.5pt;color:#444;border-bottom:0.75pt solid #888;padding-bottom:3pt;vertical-align:bottom}
      @bottom-left{content:"${cssFooterLeft}";font-family:"Times New Roman",Times,Georgia,serif;font-size:9pt;color:#111;border-top:0.75pt solid #000;padding-top:4pt;vertical-align:top}
      @bottom-center{content:${showPageNumbers ? '"Page " counter(page)' : '" "'};font-family:"Times New Roman",Times,Georgia,serif;font-size:9pt;font-weight:700;color:#111;border-top:0.75pt solid #000;padding-top:4pt;vertical-align:top}
      @bottom-right{content:"${cssFooterRight}";font-family:"Times New Roman",Times,Georgia,serif;font-size:9pt;color:#111;border-top:0.75pt solid #000;padding-top:4pt;vertical-align:top}
    }
    @page :first{
      margin-top:${isTwoCol ? '11mm' : '14mm'};
      @top-left{content:none;border:none}
      @top-center{content:none;border:none}
      @top-right{content:none;border:none}
    }
    *{box-sizing:border-box}
    html,body{margin:0;padding:0;background:#ffffff;color:#000000;-webkit-print-color-adjust:exact;print-color-adjust:exact}
    body{font-family:"Times New Roman",Times,"Noto Serif",Georgia,serif;font-size:11pt;line-height:1.45}
    .sheetContainer{position:relative;z-index:1;max-width:${(isTwoCol || isBilingualSideBySide) ? '196mm' : '190mm'};margin:0 auto}
    @media screen{
      body{padding:14px 16px 28px;background:#f5f5f5}
      .sheetContainer{background:#ffffff;border:1px solid #d4d4d4;padding:${(isTwoCol || isBilingualSideBySide) ? '13mm 10mm 14mm' : '18mm 14mm 16mm'};box-shadow:0 2px 10px rgba(0,0,0,0.06)}
    }
    .watermarkLayer{position:fixed;inset:0;z-index:50;pointer-events:none;user-select:none;overflow:hidden;opacity:${clampedWmOpacity}}
    .watermarkDiagonal{display:flex;align-items:center;justify-content:center}
    .watermarkDiagonal .wmUnit{transform:rotate(-35deg)}
    .watermarkHorizontal{display:flex;align-items:center;justify-content:center}
    .watermarkStack{display:flex;flex-direction:column;align-items:center;justify-content:space-between;padding:70px 24px}
    .watermarkStack .wmUnit{transform:rotate(-24deg)}
    .watermarkTiled{display:grid;grid-template-columns:repeat(3,1fr);align-content:space-evenly;justify-items:center;padding:28px 16px}
    .watermarkTiled .wmUnit{transform:rotate(-30deg)}
    .wmUnit{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;text-align:center}
    .wmSingleLogo{max-width:${wmSingleImgPx}px;max-height:${Math.round(wmSingleImgPx * 0.72)}px;width:auto;height:auto;object-fit:contain;filter:grayscale(20%)}
    .wmTileLogo{max-width:${wmTileImgPx}px;max-height:${Math.round(wmTileImgPx * 0.72)}px;width:auto;height:auto;object-fit:contain;filter:grayscale(20%)}
    .wmSingleText{font-family:"Times New Roman",Times,serif;font-size:${clampedWmSize}pt;font-weight:700;letter-spacing:3px;color:#555555;white-space:nowrap;line-height:1.15}
    .wmTileText{font-family:"Times New Roman",Times,serif;font-size:${wmTileFont}pt;font-weight:700;letter-spacing:2px;color:#555555;white-space:nowrap;line-height:1.15}
    ${examHeaderCss}
    .headerCenter{text-align:center}
    .institution{font-size:${clampedInstSize}pt;line-height:1.25;font-weight:700;letter-spacing:0.6px;text-transform:uppercase;color:#111;display:inline-block;padding:0 22px 3px;border-bottom:1px solid #222;margin-bottom:6px}
    .paperTitle{font-size:17pt;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;margin:2px 0 3px;color:#000;line-height:1.2}
    .paperSubject{font-size:12.5pt;font-weight:700;text-transform:uppercase;letter-spacing:0.3px;margin:2px 0;color:#000}
    .academicSession{font-size:10.5pt;font-weight:400;text-transform:uppercase;margin:3px 0 0;color:#111}
    .studentFieldsRow{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;font-size:10pt;margin:6px 0 8px;padding:4px 0;border-top:1px dashed #999}
    .infoTable{width:100%;border-collapse:collapse;table-layout:fixed;margin:6px 0 10px;border:1px solid #000}
    .infoTable td{border:1px solid #000;padding:6px 8px;text-align:center;vertical-align:middle;font-size:9.5pt;line-height:1.35}
    .infoTable .infoLabel{display:block;font-weight:700;text-transform:uppercase;letter-spacing:0.2px;color:#000}
    .infoTable .infoVal{display:block;margin-top:2px;color:#111;font-weight:400}
    .instructionsSection{border-top:1px solid #000;border-bottom:1.5px solid #000;padding:8px 0 10px;margin:6px 0 14px}
    .instructionsHeading{text-align:center;font-size:11.5pt;font-weight:700;text-transform:uppercase;text-decoration:underline;text-underline-offset:3px;letter-spacing:0.5px;margin-bottom:6px}
    .instructionsList{margin:0;padding-left:22px;font-size:10.5pt;line-height:1.45;text-align:left}
    .instructionsList li{margin-bottom:2px}
    .headerDividerBold{border-bottom:1.5px solid #000;margin:6px 0 14px}
    .paperBody{position:relative;z-index:1}
    .paperBody.twoColumns{column-count:2;column-gap:9mm;column-rule:0.9pt solid #111;font-size:9.3pt;line-height:1.32}
    .paperBody.twoColumns .paperSection{margin-top:6px}
    .paperBody.twoColumns .sectionHeaderRow{column-span:all;grid-template-columns:70px 1fr 70px;margin:8px 0 8px;padding-bottom:3px;border-bottom:0.75pt solid #444}
    .paperBody.twoColumns .sectionHeading{font-size:11.5pt}
    .paperBody.twoColumns .sectionMarks{font-size:9.5pt}
    .paperBody.twoColumns .subsectionHeading{margin:6px 0 5px;font-size:10pt}
    .paperBody.twoColumns .question{margin:0 0 8px;break-inside:avoid;page-break-inside:avoid}
    .paperBody.twoColumns .promptRow{grid-template-columns:20px 1fr auto;gap:4px}
    .paperBody.twoColumns .qMarks{margin-left:5px;font-size:8.5pt}
    .paperBody.twoColumns .optionsGrid{margin:4px 0 1px 20px;gap:3px 8px}
    .paperBody.twoColumns .optionsGrid4{grid-template-columns:repeat(2,minmax(0,1fr))}
    .paperBody.twoColumns .optionCell{font-size:8.8pt;line-height:1.28;gap:3px}
    .paperBody.twoColumns .answerLines{margin:4px 0 2px 20px}
    .paperBody.twoColumns .answerWriteLine{height:16px}
    .paperBody.twoColumns .inlineAnswer,.paperBody.twoColumns .inlineExplanation{margin:4px 0 0 20px;padding:4px 7px;font-size:8.5pt;line-height:1.3}
    .paperBody.twoColumns .diagram{margin:5px 0 2px 20px;padding:4px 6px;font-size:8pt}
    .paperBody.twoColumns .diagramImage{max-height:135px;max-width:95%;margin:5px auto 4px}
    .paperSection{margin-top:10px}
    .sectionHeaderRow{display:grid;grid-template-columns:90px 1fr 90px;align-items:baseline;margin:10px 0 12px;break-after:avoid;page-break-after:avoid}
    .sectionHeading{margin:0;text-align:center;font-size:13pt;font-weight:700;text-transform:uppercase;letter-spacing:0.6px;color:#000}
    .sectionMarks{text-align:right;font-size:10.5pt;font-weight:700;color:#000;white-space:nowrap}
    .subsectionHeading{margin:10px 0 8px;font-size:11pt;font-weight:700;font-style:italic;color:#111;break-after:avoid;page-break-after:avoid}
    .question{break-inside:avoid;page-break-inside:avoid;margin:0 0 14px}
    .bilingualSplit{display:grid;grid-template-columns:1fr 1fr;border-bottom:0.5pt dashed #ccc;padding-bottom:8px;margin-bottom:9px;font-size:9.2pt;line-height:1.32}
    .biCol{min-width:0}
    .biColLeft{padding-right:4.5mm;border-right:0.9pt solid #111}
    .biColRight{padding-left:4.5mm}
    .bilingualSplit .promptRow{grid-template-columns:20px 1fr auto;gap:4px}
    .bilingualSplit .qMarks{margin-left:5px;font-size:8.5pt}
    .bilingualSplit .optionsGrid{margin:4px 0 1px 20px;gap:3px 8px}
    .bilingualSplit .optionCell{font-size:8.8pt;line-height:1.28;gap:3px}
    .bilingualSplit .inlineAnswer,.bilingualSplit .inlineExplanation{margin:4px 0 0 20px;padding:4px 7px;font-size:8.4pt;line-height:1.3}
    .bilingualSplit .diagram{margin:4px 0 2px 20px;padding:4px 6px;font-size:8pt}
    .bilingualSplit .diagramImage{max-height:130px;max-width:95%;margin:4px auto}
    .bilingualSplit .mdTable{font-size:8pt !important}
    .bilingualSplit .mdTable th,.bilingualSplit .mdTable td{padding:2.5px 4px !important}
    .biStackedSecond{margin-top:4px;padding-top:4px;border-top:0.6pt dashed #bbb;color:#111}
    .biStackedOpts{margin-top:3px;padding-top:3px;border-top:0.5pt dotted #ddd}
    .promptRow{display:grid;grid-template-columns:26px 1fr auto;gap:6px;align-items:baseline}
    .qNum{font-weight:700;color:#000;white-space:nowrap}
    .qText{color:#000;font-weight:400;text-align:left;min-width:0;word-wrap:break-word}
    .mdTable{border-color:#222 !important;font-size:9.5pt !important}
    .mdTable th,.mdTable td{border-color:#222 !important;padding:4px 7px !important;color:#000 !important}
    .paperBody.twoColumns .mdTable{font-size:8.2pt !important}
    .paperBody.twoColumns .mdTable th,.paperBody.twoColumns .mdTable td{padding:3px 5px !important}
    .qMarks{margin-left:10px;color:#000;font-size:10.5pt;font-weight:400;white-space:nowrap}
    .optionsGrid{display:grid;gap:5px 14px;margin:7px 0 2px 28px}
    .optionsGrid4{grid-template-columns:repeat(4,minmax(0,1fr))}
    .optionsGrid2{grid-template-columns:repeat(2,minmax(0,1fr))}
    .optionsGrid1{grid-template-columns:1fr}
    .optionCell{display:flex;align-items:baseline;gap:5px;min-width:0;font-size:10.5pt;line-height:1.38}
    .optionLabel{font-weight:400;white-space:nowrap;color:#000}
    .optionText{min-width:0;word-wrap:break-word;color:#000}
    .answerLines{margin:6px 0 4px 28px}
    .answerWriteLine{height:22px;border-bottom:1px solid #333;width:100%}
    .inlineAnswer,.inlineExplanation{margin:6px 0 0 28px;padding:6px 10px;border-left:2px solid #000;background:#fafafa;font-size:10pt;line-height:1.42}
    .diagram{font-family:"Courier New",monospace;white-space:pre-wrap;margin:8px 0 4px 28px;padding:6px 8px;border:1px solid #ccc;font-size:9.5pt}
    .diagramImage{display:block;max-width:85%;max-height:240px;object-fit:contain;margin:8px auto 6px}
    .diagramSvgCard{max-width:360px !important;border-color:#d4d4d4 !important;padding:6px 8px !important}
    .diagramSvgCard svg{width:100%;max-width:100%;max-height:190px;height:auto;display:block;margin:0 auto}
    @media print{.diagramSvgCard{border:none !important;padding:2px 0 !important}}
    .screenFooter{display:flex;justify-content:space-between;align-items:center;border-top:1px solid #000;padding-top:6px;margin-top:24px;font-size:9pt;color:#111}
    @media print{.screenFooter{display:none}}
    .pageBreak{page-break-before:always !important;break-before:page !important;display:block;height:0;clear:both}
    .separateEndPage{page-break-before:always !important;break-before:page !important;clear:both;padding-top:4px}
    @media screen{.pageBreak{height:26px;border-bottom:1.5px dashed #666;margin:30px 0 20px;position:relative}.pageBreak:after{content:"SEPARATE PAGE BREAK";position:absolute;top:16px;left:50%;transform:translateX(-50%);background:#FFF;padding:0 10px;font-size:8.5pt;font-weight:700;color:#444;border:1px solid #888}}
    .endPageBanner{text-align:center;margin-bottom:16px;padding-bottom:10px;border-bottom:1.5px solid #000}
    .endLogo{max-width:56px;max-height:56px;object-fit:contain;margin:0 auto 4px;display:block}
    .endPageInstitution{font-size:10.5pt;font-weight:700;text-transform:uppercase;color:#111;margin-bottom:3px}
    .endSectionTitle{font-size:14pt;font-weight:700;color:#000;margin:0 0 3px;text-transform:uppercase}
    .endSectionSub{font-size:9.5pt;color:#222;margin:0}
    .answerKeyGrid{display:grid;grid-template-columns:repeat(5,1fr);gap:8px;margin-top:14px}
    .keyCell{display:flex;align-items:center;justify-content:space-between;border:1px solid #000;padding:6px 10px;font-size:10pt}
    .keyNum{font-weight:700;color:#000}
    .keyVal{font-weight:700;color:#000}
    .solutionCard{border:1px solid #333;padding:9px 12px;margin-bottom:10px;break-inside:avoid;page-break-inside:avoid}
    .solutionHead{display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid #ddd;padding-bottom:4px;margin-bottom:6px;font-size:10pt}
    .solQNum{font-weight:700;color:#000}
    .solAns{font-weight:700;color:#000}
    .solBody{font-size:10pt;line-height:1.45;color:#111}
    .emptySol{color:#555;font-style:italic}
  </style></head><body>${watermarkMarkup}<div class="sheetContainer">${headerHtml}${studentFieldsHtml}<table class="infoTable"><tbody><tr><td><span class="infoLabel">EXAMINATION:</span><span class="infoVal">${escapeHtml(examName.trim() || '—')}</span></td><td><span class="infoLabel">CLASS:</span><span class="infoVal">${escapeHtml(grade.trim() || '—')}</span></td><td><span class="infoLabel">TIME ALLOWED:</span><span class="infoVal">${escapeHtml(formattedDuration || '—')}</span></td><td><span class="infoLabel">MAXIMUM MARKS:</span><span class="infoVal">${totalPaperMarks}</span></td></tr></tbody></table>${instructionsHtml || '<div class="headerDividerBold"></div>'}<main class="paperBody${isTwoCol ? ' twoColumns' : ''}${isBilingualSideBySide ? ' bilingualSideBySide' : ''}">${questionBlocks}</main>${endSectionHtml}<footer class="screenFooter"><span>${escapeHtml(leftFooterText)}</span><span>${showPageNumbers ? 'Page 1' : ''}</span><span>${escapeHtml(rightFooterText)}</span></footer></div></body></html>`;
}

export default function QuestionsPdfScreen() {
  const {
    sessionId = '',
    subjectId = '',
    subjectName: rawSubjectName = 'Subject',
    chapterId = '',
    chapterName = '',
    questionCount: paramCount = '',
    language: paramLang = '',
    solutions: paramSolutions = '',
    difficulty: paramDifficulty = '',
  } = useLocalSearchParams<{
    sessionId?: string;
    subjectId?: string;
    subjectName?: string;
    chapterId?: string;
    chapterName?: string;
    questionCount?: string;
    language?: string;
    solutions?: string;
    difficulty?: string;
  }>();
  const subjectName = useMemo(
    () =>
      Array.from(
        new Set(
          String(rawSubjectName || 'Subject')
            .split('|||')
            .map((s) => s.trim())
            .filter(Boolean),
        ),
      ).join(', ') || 'Subject',
    [rawSubjectName],
  );
  const {
    boardId, standardId, boardName, standardName, preferredLanguages,
    studentName, addPdfDownload, savedQuestions, mistakeQuestions,
  } = useApp();
  const availableLanguages = useMemo(
    () => getAllowedLanguages(preferredLanguages),
    [preferredLanguages],
  );
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const isWideScreen = windowWidth >= 1000;
  const [audienceMode, setAudienceMode] = useState<'student' | 'teacher'>('student');
  const [mode, setMode] = useState<BuildMode>('chapter');
  const [selectedLanguages, setSelectedLanguages] = useState<string[]>(() => {
    const initial = paramLang && availableLanguages.some((l) => l.code === paramLang)
      ? paramLang
      : (availableLanguages[0]?.code ?? 'en');
    return [initial];
  });
  useEffect(() => {
    const allowedCodes = new Set(availableLanguages.map((l) => l.code));
    setSelectedLanguages((prev) => {
      const next = prev.filter((c) => allowedCodes.has(c)).slice(0, 2);
      if (next.length > 0) return next.length === prev.length ? prev : next;
      return [availableLanguages[0]?.code ?? 'en'];
    });
  }, [availableLanguages]);
  const selectedLanguage = selectedLanguages[0] ?? 'en';
  const secondaryLanguage = selectedLanguages.length === 2 ? selectedLanguages[1]! : '';
  const isBilingualPdf = selectedLanguages.length === 2;
  const [reportTarget, setReportTarget] = useState<ReportQuestionTarget | null>(null);
  const [reportedPdfKeys, setReportedPdfKeys] = useState<Set<string>>(new Set());
  const [bilingualTrByKey, setBilingualTrByKey] = useState<Record<string, Record<string, QuestionTranslation>>>({});
  const [translatingBilingual, setTranslatingBilingual] = useState(false);
  const translatingBilingualKeysRef = useRef<Set<string>>(new Set());
  const [selectedSubjectIds, setSelectedSubjectIds] = useState<string[]>([]);
  const [selectedChapterKeys, setSelectedChapterKeys] = useState<string[]>([]);
  const [showChaptersList, setShowChaptersList] = useState(false);
  const [selectedTopicIdsByChapter, setSelectedTopicIdsByChapter] = useState<Record<string, string[]>>({});
  const [showTopicsFilter, setShowTopicsFilter] = useState(false);
  const [expandedTopicChapters, setExpandedTopicChapters] = useState<string[]>([]);
  const [selectedDifficulties, setSelectedDifficulties] = useState<Difficulty[]>(
    paramDifficulty && paramDifficulty !== 'mixed' && ['easy', 'medium', 'hard', 'advanced'].includes(paramDifficulty)
      ? [paramDifficulty as Difficulty]
      : ['easy', 'medium', 'hard', 'advanced']
  );
  const [questionCount, setQuestionCount] = useState(paramCount || '20');
  const [defaultMark, setDefaultMark] = useState('1');
  const [customKeys, setCustomKeys] = useState<string[]>([]);
  const [markByKey, setMarkByKey] = useState<Record<string, string>>({});
  const [editedQuestionByKey, setEditedQuestionByKey] = useState<Record<string, string>>({});
  const [paperTitle, setPaperTitle] = useState(`${subjectName} Practice Paper`);
  const [paperSubject, setPaperSubject] = useState(subjectName);
  const [academicSession, setAcademicSession] = useState('');
  const [instructions, setInstructions] = useState('Answer all questions. Show your working where needed.');
  const [institution, setInstitution] = useState('Knowledge Park');
  const [examName, setExamName] = useState('');
  const [grade, setGrade] = useState(standardName ?? '');
  const [duration, setDuration] = useState('');
  const [watermark, setWatermark] = useState('');
  const [watermarkContent, setWatermarkContent] = useState<'text' | 'logo' | 'both'>('text');
  const [watermarkPattern, setWatermarkPattern] = useState<'diagonal' | 'tiled' | 'horizontal' | 'top_bottom'>('diagonal');
  const [watermarkSize, setWatermarkSize] = useState<number>(44);
  const [watermarkOpacity, setWatermarkOpacity] = useState<number>(0.15);
  const [watermarkLogo, setWatermarkLogo] = useState<string>('');
  const [footer, setFooter] = useState('');
  const [footerRight, setFooterRight] = useState('');
  const [pageSize, setPageSize] = useState<'A4' | 'Letter'>('A4');
  const [columnLayout, setColumnLayout] = useState<ColumnLayout>('single');
  const [showPageNumbers, setShowPageNumbers] = useState(true);
  const [showStudentFields, setShowStudentFields] = useState(true);
  const [showAnswerLines, setShowAnswerLines] = useState(true);
  const [institutionLogo, setInstitutionLogo] = useState(KNOWLEDGE_PARK_LOGO_DATA_URL);
  const [institutionNameSize, setInstitutionNameSize] = useState<number>(14);
  const [logoSize, setLogoSize] = useState<number>(96);
  const [logoPosition, setLogoPosition] = useState<'left' | 'top-center' | 'right'>('left');
  const [answerKeyMode, setAnswerKeyMode] = useState<AnswerKeyMode>(
    paramSolutions === 'true' || paramSolutions === 'solutions_end'
      ? 'solutions_end'
      : paramSolutions === 'key_end'
      ? 'key_end'
      : 'none'
  );
  const [editedOptionsByKey, setEditedOptionsByKey] = useState<Record<string, string[]>>({});
  const [editedAnswerByKey, setEditedAnswerByKey] = useState<Record<string, string>>({});
  const [editedExplanationByKey, setEditedExplanationByKey] = useState<Record<string, string>>({});
  const [activeTab, setActiveTab] = useState<'setup' | 'preview'>('setup');
  const [questionSource, setQuestionSource] = useState<'generated' | 'bank' | 'all'>(
    sessionId ? 'all' : 'bank'
  );
  const [shuffleSeed, setShuffleSeed] = useState(0);

  function balanceQuestionsIfBiased<T extends Question>(questions: T[]): T[] {
    if (!questions || questions.length < 2) return questions;
    const countA = questions.filter((q) => {
      const m = coerceTextValue(q.answer).match(/^[(\[]?([A-Ea-e])[)\]]?/);
      return m && m[1].toUpperCase() === 'A';
    }).length;
    if (countA / questions.length < 0.6) return questions;
    const targetCycle = [0, 1, 2, 3, 1, 2, 0, 3, 2, 1, 3, 0];
    return questions.map((q, idx) => {
      if (!q.options || q.options.length < 2) return q;
      const cleanOptions = q.options.map((opt) => coerceTextValue(opt).replace(/^[A-Ea-e][\.\)]\s*/, '').trim());
      let origIdx = -1;
      const ansText = coerceTextValue(q.answer);
      const ansMatch = ansText.match(/^[(\[]?([A-Ea-e])[)\]]?/);
      if (ansMatch) origIdx = ansMatch[1].toUpperCase().charCodeAt(0) - 65;
      if (origIdx < 0 || origIdx >= cleanOptions.length) {
        origIdx = cleanOptions.findIndex((opt) => ansText.toLowerCase().includes(opt.toLowerCase()));
      }
      if (origIdx < 0 || origIdx >= cleanOptions.length) origIdx = 0;
      const correctText = cleanOptions[origIdx];
      const target = Math.min(targetCycle[idx % targetCycle.length], cleanOptions.length - 1);
      const shuffled = [...cleanOptions];
      shuffled.splice(origIdx, 1);
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = shuffled[i]!;
        shuffled[i] = shuffled[j]!;
        shuffled[j] = tmp;
      }
      shuffled.splice(target, 0, correctText);
      const origLetter = String.fromCharCode(65 + origIdx);
      const newLetter = String.fromCharCode(65 + target);
      let expl = coerceTextValue(q.explanation || q.solution || '');
      if (expl && origLetter !== newLetter) {
        expl = expl
          .replace(new RegExp(`\\bOption\\s+${origLetter}\\b`, 'gi'), `Option ${newLetter}`)
          .replace(new RegExp(`\\(${origLetter}\\)`, 'g'), `(${newLetter})`)
          .replace(new RegExp(`\\b(?:answer|choice)\\s+(?:is\\s+)?${origLetter}\\b`, 'gi'), `answer is ${newLetter}`);
      }
      const finalExpl = expl || (correctText ? `The correct choice is (${newLetter}) ${correctText}.` : '');
      return {
        ...q,
        options: shuffled,
        answer: `(${newLetter}) ${correctText}`,
        explanation: finalExpl,
        solution: finalExpl,
      };
    });
  }

  const [generatedPool, setGeneratedPool] = useState<PaperQuestion[]>(() => {
    if (sessionId) {
      const stored = balanceQuestionsIfBiased(loadQuestions(sessionId) || []);
      if (stored && stored.length > 0) {
        return stored.map((q, idx) => ({
          ...q,
          _key: `direct_${idx}_${sessionId}`,
          _subjectId: subjectId || 'sub_general',
          _subjectName: subjectName || 'Subject',
          _chapterKey: chapterId || 'ch_general',
          _chapterName: chapterName || 'Practice Paper',
        }));
      }
    }
    return [];
  });

  useEffect(() => {
    if (sessionId) {
      const stored = balanceQuestionsIfBiased(loadQuestions(sessionId) || []);
      if (stored && stored.length > 0) {
        setGeneratedPool(
          stored.map((q, idx) => ({
            ...q,
            _key: `direct_${idx}_${sessionId}`,
            _subjectId: subjectId || 'sub_general',
            _subjectName: subjectName || 'Subject',
            _chapterKey: chapterId || 'ch_general',
            _chapterName: chapterName || 'Practice Paper',
          }))
        );
        setQuestionSource('generated');
      }
    }
  }, [sessionId, subjectId, subjectName, chapterId, chapterName]);
  const [loadedBankPool, setLoadedBankPool] = useState<PaperQuestion[]>([]);
  const [isLoadingBank, setIsLoadingBank] = useState(false);
  const [bankLoadError, setBankLoadError] = useState('');
  const [hasLoadedBank, setHasLoadedBank] = useState(false);
  const [bankFiltersDirty, setBankFiltersDirty] = useState(false);
  const [qualityPerCardCount, setQualityPerCardCount] = useState('5');
  const [qualityCards, setQualityCards] = useState<Array<{
    cardIndex: number;
    label: string;
    tier: string;
    minScore: number;
    maxScore: number;
    avgScore: number;
    questions: Array<Question & { qualityRank?: number; questionCode?: string; chapterName?: string; subjectName?: string }>;
  }>>([]);
  const [qualityTotalAvailable, setQualityTotalAvailable] = useState(0);
  const [expandedQualityCard, setExpandedQualityCard] = useState<number | null>(1);
  const [selectedQualityIds, setSelectedQualityIds] = useState<string[]>([]);
  const [isLoadingQualityCards, setIsLoadingQualityCards] = useState(false);
  const [isCommittingQuality, setIsCommittingQuality] = useState(false);
  const [qualityCardsError, setQualityCardsError] = useState('');
  const [unseenOnly, setUnseenOnly] = useState(true);
  const [isResettingSeen, setIsResettingSeen] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generationError, setGenerationError] = useState('');
  const [enableSections, setEnableSections] = useState(false);
  const sectionsActive = mode === 'custom' || enableSections;
  const [selectedPaperKeys, setSelectedPaperKeys] = useState<string[]>([]);
  const [excludedQuestionKeys, setExcludedQuestionKeys] = useState<string[]>([]);
  const [bulkNewSectionTitle, setBulkNewSectionTitle] = useState('');
  const [bulkNewPartTitle, setBulkNewPartTitle] = useState('');
  const [bulkTargetSectionId, setBulkTargetSectionId] = useState('section-1');
  const [bulkMarkInput, setBulkMarkInput] = useState('');
  const [sections, setSections] = useState<PaperSection[]>([
    { id: 'section-1', title: 'Section A', subsections: ['Part 1'], questionKeys: [], questions: [], orderKeys: [] },
  ]);
  const [activeSubsectionByQuestion, setActiveSubsectionByQuestion] = useState<Record<string, string>>({});
  const [activeSectionId, setActiveSectionId] = useState('section-1');
  const [activeSubsection, setActiveSubsection] = useState('Part 1');
  const [manualQuestionText, setManualQuestionText] = useState('');
  const [manualQuestionMarks, setManualQuestionMarks] = useState('1');
  const [manualQuestionImage, setManualQuestionImage] = useState('');
  const [editingQuestionKey, setEditingQuestionKey] = useState<string | null>(null);
  const initializedSubjects = useRef(false);
  const initializedChapterSubjects = useRef(new Set<string>());
  const subjectsQuery = useQuery({
    queryKey: ['subjects', boardId, standardId],
    queryFn: () => eduApi.getSubjects(boardId!, standardId!),
    enabled: !!boardId && !!standardId,
    initialData: () => eduApi.getCachedSubjects(boardId, standardId),
    staleTime: 1000 * 60 * 30,
  });
  const availableSubjects = subjectsQuery.data ?? [];

  useEffect(() => {
    if (initializedSubjects.current || !subjectsQuery.data) return;
    initializedSubjects.current = true;
    const requestedIds = Array.from(new Set(subjectId.split(',').map((s) => s.trim()).filter(Boolean)));
    const initialIds = requestedIds.filter((id) => subjectsQuery.data!.some((subject) => getId(subject) === id));
    const candidateNames = Array.from(new Set(subjectName.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)));
    const matchedByName = !initialIds.length && candidateNames.length > 0
      ? subjectsQuery.data.filter((s) => candidateNames.includes(s.name.toLowerCase())).map(getId)
      : [];
    const selectedIds = initialIds.length
      ? initialIds
      : matchedByName;
    setSelectedSubjectIds(selectedIds);
    const selectedNames = subjectsQuery.data
      .filter((subject) => selectedIds.includes(getId(subject)))
      .map((subject) => subject.name);
    if (selectedNames.length) {
      const joined = selectedNames.join(', ');
      setPaperSubject(joined);
      setPaperTitle((prev) =>
        prev.includes('|||') || prev === `${subjectName} Practice Paper` || prev === 'Subject Practice Paper'
          ? `${joined} Practice Paper`
          : prev,
      );
    }
  }, [subjectId, subjectName, subjectsQuery.data]);

  const selectedSubjects = useMemo(
    () => availableSubjects.filter((subject) => selectedSubjectIds.includes(getId(subject))),
    [availableSubjects, selectedSubjectIds],
  );
  const chapterQueries = useQueries({
    queries: selectedSubjects.map((subject) => ({
      queryKey: ['chapters', boardId, standardId, getId(subject)],
      queryFn: () => eduApi.getChapters(boardId!, standardId!, getId(subject)),
      enabled: !!boardId && !!standardId && !!getId(subject),
    })),
  });
  const availableChapters: PaperChapter[] = selectedSubjects.flatMap((subject, index) =>
    (chapterQueries[index]?.data ?? []).map((chapter) => ({
      ...chapter,
      _key: `${getId(subject)}::${getId(chapter)}`,
      _subjectId: getId(subject),
      _subjectName: subject.name,
    })),
  );

  useEffect(() => {
    // Pre-select chapter(s) if passed in route params; supports comma-separated IDs
    if (!chapterId && !chapterName) return;
    const reqIds = chapterId ? chapterId.split(',').map((s) => s.trim()).filter(Boolean) : [];
    const reqNames = chapterName ? chapterName.split('|||').map((s) => s.trim().toLowerCase()).filter(Boolean) : [];
    const targetChapterKeys: string[] = [];
    selectedSubjects.forEach((subject, index) => {
      const sId = getId(subject);
      const query = chapterQueries[index];
      if (!query || query.isLoading || query.isError || initializedChapterSubjects.current.has(sId)) return;
      initializedChapterSubjects.current.add(sId);
      const matches = (query.data ?? []).filter((ch) =>
        (reqIds.length > 0 && reqIds.includes(getId(ch))) ||
        (reqNames.length > 0 && reqNames.some((n) => ch.name.toLowerCase().includes(n)))
      );
      matches.forEach((ch) => targetChapterKeys.push(`${sId}::${getId(ch)}`));
    });
    if (targetChapterKeys.length) setSelectedChapterKeys((current) => [...new Set([...current, ...targetChapterKeys])]);
  }, [selectedSubjects, chapterQueries, chapterId, chapterName]);

  const selectedChapters = useMemo(
    () => availableChapters.filter((chapter) => selectedChapterKeys.includes(chapter._key)),
    [availableChapters, selectedChapterKeys],
  );
  const topicQueries = useQueries({
    queries: selectedChapters.map((chapter) => ({
      queryKey: ['topics', boardId, standardId, chapter._subjectId, getId(chapter)],
      queryFn: () => eduApi.getTopics(boardId!, standardId!, chapter._subjectId, getId(chapter)),
      enabled: showTopicsFilter && !!boardId && !!standardId,
    })),
  });
  const topicsByChapter: PaperTopic[][] = selectedChapters.map((chapter, index) =>
    (topicQueries[index]?.data ?? []).map((topic) => ({
      ...topic,
      _key: `${chapter._key}::${getId(topic)}`,
      _chapterKey: chapter._key,
      _chapterName: chapter.name,
      _subjectName: chapter._subjectName,
    })),
  );
  const isLoadingTopics = topicQueries.some((query) => query.isLoading);
  const isLoadingQuestions = isLoadingBank;
  const hasQuestionError = Boolean(bankLoadError);
  const isLoadingChapters = chapterQueries.some((query) => query.isLoading);
  const hasChapterError = chapterQueries.some((query) => query.isError);

  const bankQuestionsList: PaperQuestion[] = loadedBankPool;

  function toggleQualityQuestion(qId: string) {
    setSelectedQualityIds((prev) =>
      prev.includes(qId) ? prev.filter((id) => id !== qId) : [...prev, qId],
    );
  }

  function toggleEntireQualityCard(card: { questions: Array<{ id?: string | number }> }) {
    const ids = card.questions.map((q) => String(q.id ?? '')).filter(Boolean);
    if (!ids.length) return;
    setSelectedQualityIds((prev) => {
      const allIn = ids.every((id) => prev.includes(id));
      if (allIn) return prev.filter((id) => !ids.includes(id));
      const set = new Set([...prev, ...ids]);
      return Array.from(set);
    });
  }

  async function loadQualityCardsDeck(forceIncludeSeen = false) {
    if (selectedChapters.length === 0) {
      setQualityCardsError('Please select at least one Chapter before loading quality cards.');
      return;
    }
    const perCard = Math.min(Math.max(1, Number.parseInt(qualityPerCardCount, 10) || 5), 20);
    const diffParam =
      selectedDifficulties.length > 0 && selectedDifficulties.length < DIFFICULTIES.length
        ? selectedDifficulties.join(',')
        : undefined;

    const uniqueSubjectIds = Array.from(
      new Set(
        selectedChapters.length > 0
          ? selectedChapters.map((c) => c._subjectId)
          : selectedSubjects.map((s) => getId(s)),
      ),
    ).filter(Boolean);
    const uniqueChapterIds = Array.from(
      new Set(selectedChapters.map((c) => getId(c))),
    ).filter(Boolean);
    const uniqueTopicIds = Array.from(
      new Set(
        selectedChapters.flatMap((chapter) => selectedTopicIdsByChapter[chapter._key] ?? []),
      ),
    ).filter(Boolean);

    setIsLoadingQualityCards(true);
    setQualityCardsError('');
    try {
      const result = await eduApi.getQualityCards({
        boardId: boardId ?? undefined,
        standardId: standardId ?? undefined,
        subjectId: uniqueSubjectIds.length ? uniqueSubjectIds.join(',') : undefined,
        chapterId: uniqueChapterIds.length ? uniqueChapterIds.join(',') : undefined,
        topicId: uniqueTopicIds.length ? uniqueTopicIds.join(',') : undefined,
        lang: selectedLanguage,
        difficulty: diffParam,
        perCard,
        cardCount: 10,
        includeSeen: forceIncludeSeen || !unseenOnly,
      });
      setQualityCards(result.cards);
      setQualityTotalAvailable(result.totalAvailable);
      setSelectedQualityIds([]);
      setExpandedQualityCard(result.cards[0]?.cardIndex ?? 1);
      if (result.cards.length === 0) {
        setQualityCardsError('No new (unseen) questions matched these filters.');
      }
    } catch (err: any) {
      setQualityCardsError(err?.message || 'Could not load quality cards.');
    } finally {
      setIsLoadingQualityCards(false);
    }
  }

  async function commitQualitySelections() {
    if (selectedQualityIds.length === 0) return;
    const uniqueSubjectIds = Array.from(
      new Set(
        selectedChapters.length > 0
          ? selectedChapters.map((c) => c._subjectId)
          : selectedSubjects.map((s) => getId(s)),
      ),
    ).filter(Boolean);
    const uniqueChapterIds = Array.from(
      new Set(selectedChapters.map((c) => getId(c))),
    ).filter(Boolean);
    const uniqueTopicIds = Array.from(
      new Set(
        selectedChapters.flatMap((chapter) => selectedTopicIdsByChapter[chapter._key] ?? []),
      ),
    ).filter(Boolean);

    const subjectMap = new Map(selectedSubjects.map((s) => [getId(s), s]));
    const chapterByIdMap = new Map(selectedChapters.map((c) => [getId(c), c]));
    const topicByIdMap = new Map<string, PaperTopic>();
    topicsByChapter.forEach((list) => {
      list.forEach((t) => {
        topicByIdMap.set(getId(t), t);
      });
    });

    setIsCommittingQuality(true);
    setQualityCardsError('');
    try {
      const committed = await eduApi.commitSelectedQuestions({
        ids: selectedQualityIds,
        lang: selectedLanguage,
        subjectId: uniqueSubjectIds.length ? uniqueSubjectIds.join(',') : undefined,
        chapterId: uniqueChapterIds.length ? uniqueChapterIds.join(',') : undefined,
        topicId: uniqueTopicIds.length ? uniqueTopicIds.join(',') : undefined,
      });

      const mapped: PaperQuestion[] = committed.data.map((question, qIdx) => {
        const qSid = String((question as any).subjectId ?? uniqueSubjectIds[0] ?? '');
        const qCid = String((question as any).chapterId ?? '');
        const qTid = String((question as any).topicId ?? '');
        const matchedCh = chapterByIdMap.get(qCid);
        const matchedSub = subjectMap.get(qSid);
        const matchedTop = topicByIdMap.get(qTid);
        const chKey = matchedCh?._key ?? (qCid ? `${qSid}::${qCid}` : `${qSid}::all`);
        return {
          ...question,
          _key: `qpick::${chKey}::${qTid || 'all'}::${question.id ?? qIdx}`,
          _subjectId: qSid,
          _subjectName: matchedSub?.name ?? matchedCh?._subjectName ?? (question as any).subjectName ?? 'Subject',
          _chapterKey: chKey,
          _chapterName: matchedCh?.name ?? (question as any).chapterName ?? matchedSub?.name ?? 'Subject',
          _topicId: qTid || undefined,
          _topicName: matchedTop?.name ?? question.topicName,
        };
      });

      const mergedIds = new Set(loadedBankPool.map((q) => String(q.id ?? q._key)));
      const nextPool = [...loadedBankPool];
      for (const pq of mapped) {
        const pid = String(pq.id ?? pq._key);
        if (!mergedIds.has(pid)) {
          mergedIds.add(pid);
          nextPool.push(pq);
        }
      }

      setLoadedBankPool(nextPool);
      setHasLoadedBank(true);
      setBankFiltersDirty(false);
      if (questionSource === 'generated') setQuestionSource('all');

      if (enableSections && nextPool.length > 0) {
        const targetPart = sections[0]?.subsections[0] ?? 'Part 1';
        const newKeys = nextPool.map((q) => q._key);
        setCustomKeys(newKeys);
        setActiveSubsectionByQuestion(Object.fromEntries(newKeys.map((k) => [k, targetPart])));
        setSections((current) =>
          current.map((sec, idx) =>
            idx === 0
              ? { ...sec, questionKeys: newKeys, orderKeys: [...newKeys, ...sec.questions.map((q) => q._key)] }
              : { ...sec, questionKeys: [], orderKeys: sec.questions.map((q) => q._key) },
          ),
        );
      }

      // Remove committed questions from the visible quality cards so teacher sees remaining options cleanly
      const committedIdSet = new Set(selectedQualityIds);
      setQualityCards((prev) =>
        prev
          .map((c) => ({
            ...c,
            questions: c.questions.filter((q) => !committedIdSet.has(String(q.id ?? ''))),
          }))
          .filter((c) => c.questions.length > 0),
      );
      setSelectedQualityIds([]);
    } catch (err: any) {
      setQualityCardsError(err?.message || 'Could not add selected questions to paper.');
    } finally {
      setIsCommittingQuality(false);
    }
  }

  async function handleResetSeenAndReload(target: 'bank' | 'quality_cards') {
    const uniqueChapterIds = Array.from(
      new Set(selectedChapters.map((c) => getId(c))),
    ).filter(Boolean);
    const uniqueTopicIds = Array.from(
      new Set(
        selectedChapters.flatMap((chapter) => selectedTopicIdsByChapter[chapter._key] ?? []),
      ),
    ).filter(Boolean);

    setIsResettingSeen(true);
    try {
      await eduApi.resetSeenTopics({
        topicIds: uniqueTopicIds.length ? uniqueTopicIds : undefined,
        chapterIds: !uniqueTopicIds.length && uniqueChapterIds.length ? uniqueChapterIds : undefined,
      });
      if (target === 'quality_cards') {
        await loadQualityCardsDeck(false);
      } else {
        await loadBankQuestions(false, false);
      }
    } catch (err: any) {
      const msg = err?.message || 'Could not reset seen history.';
      if (target === 'quality_cards') setQualityCardsError(msg);
      else setBankLoadError(msg);
    } finally {
      setIsResettingSeen(false);
    }
  }

  async function loadBankQuestions(overrideShuffle = false, forceIncludeSeen = false) {
    if (selectedChapters.length === 0) {
      setBankLoadError('Please select at least one Chapter before loading questions.');
      return;
    }
    const requestedTotal = Math.min(Math.max(1, Number.parseInt(questionCount, 10) || 20), 100);
    const diffParam =
      selectedDifficulties.length > 0 && selectedDifficulties.length < DIFFICULTIES.length
        ? selectedDifficulties.join(',')
        : undefined;
    const useRandom = overrideShuffle || mode === 'random';

    const uniqueSubjectIds = Array.from(
      new Set(
        selectedChapters.length > 0
          ? selectedChapters.map((c) => c._subjectId)
          : selectedSubjects.map((s) => getId(s)),
      ),
    ).filter(Boolean);
    const uniqueChapterIds = Array.from(
      new Set(selectedChapters.map((c) => getId(c))),
    ).filter(Boolean);
    const uniqueTopicIds = Array.from(
      new Set(
        selectedChapters.flatMap((chapter) => selectedTopicIdsByChapter[chapter._key] ?? []),
      ),
    ).filter(Boolean);

    const subjectMap = new Map(selectedSubjects.map((s) => [getId(s), s]));
    const chapterByIdMap = new Map(selectedChapters.map((c) => [getId(c), c]));
    const topicByIdMap = new Map<string, PaperTopic>();
    topicsByChapter.forEach((list) => {
      list.forEach((t) => {
        topicByIdMap.set(getId(t), t);
      });
    });

    setIsLoadingBank(true);
    setBankLoadError('');
    try {
      const items = await eduApi.getBankQuestions({
        boardId: boardId ?? undefined,
        standardId: standardId ?? undefined,
        subjectId: uniqueSubjectIds.length ? uniqueSubjectIds.join(',') : undefined,
        chapterId: uniqueChapterIds.length ? uniqueChapterIds.join(',') : undefined,
        topicId: uniqueTopicIds.length ? uniqueTopicIds.join(',') : undefined,
        lang: isBilingualPdf ? 'en' : selectedLanguage,
        langs: selectedLanguages.join(','),
        limit: requestedTotal,
        difficulty: diffParam,
        random: useRandom,
        hideTotal: true,
        includeSeen: forceIncludeSeen || !unseenOnly,
      });

      const questionFingerprint = (q: Question) => {
        const stem = q.question.trim().toLowerCase();
        if (!stem) return '';
        const opts = (q.options ?? [])
          .map((o) => cleanOptionText(o).toLowerCase())
          .sort()
          .join('|');
        return `${stem}::${opts}`;
      };

      const assignedKeySet = new Set([
        ...customKeys,
        ...sections.flatMap((sec) => sec.questionKeys),
      ]);
      const excludedSet = new Set(excludedQuestionKeys);
      const excludedIdSet = new Set(
        loadedBankPool
          .filter((q) => excludedSet.has(q._key) && q.id !== undefined && q.id !== null)
          .map((q) => String(q.id)),
      );

      const isQuestionEdited = (k: string) =>
        Boolean(
          editedQuestionByKey[k] ||
            markByKey[k] ||
            editedOptionsByKey[k] ||
            editedAnswerByKey[k] ||
            editedExplanationByKey[k],
        );

      const preservedQuestions: PaperQuestion[] = loadedBankPool.filter((q) => {
        if (excludedSet.has(q._key)) return false;
        if (q._key.startsWith('qpick::')) return true;
        if (sectionsActive) {
          return assignedKeySet.has(q._key) || isQuestionEdited(q._key);
        }
        return excludedQuestionKeys.length > 0 || isQuestionEdited(q._key);
      });

      const preservedIdSet = new Set(
        preservedQuestions
          .filter((q) => q.id !== undefined && q.id !== null)
          .map((q) => String(q.id)),
      );
      const preservedFpSet = new Set(
        preservedQuestions.map(questionFingerprint).filter(Boolean),
      );

      const combined: PaperQuestion[] = [];
      const seenIds = new Set<string>(preservedIdSet);
      const seen = new Set<string>(preservedFpSet);
      items.forEach((question, qIdx) => {
        if (question.id !== undefined && question.id !== null) {
          const idKey = String(question.id);
          if (seenIds.has(idKey) || excludedIdSet.has(idKey)) return;
          seenIds.add(idKey);
        }
        const textKey = questionFingerprint(question);
        if (!textKey || seen.has(textKey)) return;
        seen.add(textKey);
        const qSid = String((question as any).subjectId ?? uniqueSubjectIds[0] ?? '');
        const qCid = String((question as any).chapterId ?? '');
        const qTid = String((question as any).topicId ?? '');
        const matchedCh = chapterByIdMap.get(qCid);
        const matchedSub = subjectMap.get(qSid);
        const matchedTop = topicByIdMap.get(qTid);
        const chKey = matchedCh?._key ?? (qCid ? `${qSid}::${qCid}` : `${qSid}::all`);
        combined.push({
          ...question,
          _key: `bank::${chKey}::${qTid || 'all'}::${question.id ?? qIdx}`,
          _subjectId: qSid,
          _subjectName: matchedSub?.name ?? matchedCh?._subjectName ?? (question as any).subjectName ?? 'Subject',
          _chapterKey: chKey,
          _chapterName: matchedCh?.name ?? (question as any).chapterName ?? matchedSub?.name ?? 'Subject',
          _topicId: qTid || undefined,
          _topicName: matchedTop?.name ?? question.topicName,
        });
      });

      if (useRandom && combined.length > 1) {
        for (let i = combined.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [combined[i], combined[j]] = [combined[j]!, combined[i]!];
        }
      }

      const freshIncoming = combined.slice(0, requestedTotal);
      const nextPool = [...preservedQuestions, ...freshIncoming];
      setExcludedQuestionKeys([]);
      setSelectedPaperKeys([]);
      setLoadedBankPool(nextPool);
      setHasLoadedBank(true);
      setBankFiltersDirty(false);
      if (
        mode !== 'custom' &&
        enableSections &&
        freshIncoming.length > 0 &&
        customKeys.length === 0 &&
        sections.every((s) => s.questionKeys.length === 0)
      ) {
        const targetPart = sections[0]?.subsections[0] ?? 'Part 1';
        const newKeys = freshIncoming.map((q) => q._key);
        setCustomKeys(newKeys);
        setActiveSubsectionByQuestion(
          Object.fromEntries(newKeys.map((k) => [k, targetPart])),
        );
        setSections((current) =>
          current.map((sec, idx) =>
            idx === 0
              ? {
                  ...sec,
                  questionKeys: newKeys,
                  orderKeys: [...newKeys, ...sec.questions.map((q) => q._key)],
                }
              : {
                  ...sec,
                  questionKeys: [],
                  orderKeys: sec.questions.map((q) => q._key),
                },
          ),
        );
      }
      if (questionSource === 'generated' && activeGeneratedPool.length === 0) {
        setQuestionSource('bank');
      }
      if (freshIncoming.length === 0 && preservedQuestions.length === 0) {
        setBankLoadError('No new (unseen) questions matched the selected filters. Already practiced/exported questions are automatically skipped.');
      } else if (freshIncoming.length === 0 && preservedQuestions.length > 0) {
        setBankLoadError(`No more unseen questions available for these filters. Kept your ${preservedQuestions.length} selected question(s).`);
      }
    } catch (err: any) {
      setBankLoadError(err?.message || 'Could not load questions for these filters.');
    } finally {
      setIsLoadingBank(false);
    }
  }

  const activeGeneratedPool: PaperQuestion[] = useMemo(() => {
    return generatedPool.filter((question) => {
      if (question._key.startsWith('direct_')) return true;
      return (
        selectedChapterKeys.includes(question._chapterKey) &&
        (!selectedTopicIdsByChapter[question._chapterKey]?.length ||
          selectedTopicIdsByChapter[question._chapterKey]!.includes(question._topicId ?? ''))
      );
    });
  }, [generatedPool, selectedChapterKeys, selectedTopicIdsByChapter]);

  const allQuestions: PaperQuestion[] = useMemo(() => {
    const excludedSet = new Set(excludedQuestionKeys);
    if (questionSource === 'generated') {
      const base = activeGeneratedPool.length > 0 ? activeGeneratedPool : bankQuestionsList;
      return base.filter((q) => !excludedSet.has(q._key));
    }
    if (questionSource === 'bank') {
      return bankQuestionsList.filter((q) => !excludedSet.has(q._key));
    }
    // 'all': prioritize AI Generated questions FIRST, then add unique Question Bank questions
    const fp = (q: PaperQuestion) => {
      const stem = q.question.trim().toLowerCase();
      if (!stem) return '';
      const opts = (q.options ?? []).map((o) => cleanOptionText(o).toLowerCase()).sort().join('|');
      return `${stem}::${opts}`;
    };
    const seen = new Set<string>();
    const combined: PaperQuestion[] = [];
    for (const q of activeGeneratedPool) {
      if (excludedSet.has(q._key)) continue;
      const k = fp(q);
      if (k && !seen.has(k)) {
        seen.add(k);
        combined.push(q);
      }
    }
    for (const q of bankQuestionsList) {
      if (excludedSet.has(q._key)) continue;
      const k = fp(q);
      if (k && !seen.has(k)) {
        seen.add(k);
        combined.push(q);
      }
    }
    return combined;
  }, [questionSource, activeGeneratedPool, bankQuestionsList, excludedQuestionKeys]);

  const customSections = useMemo(() => sections.map((section) => {
    const bankQuestions = section.questionKeys.flatMap((key) => {
      const question = allQuestions.find((candidate) => candidate._key === key);
      return question
        ? [{ ...question, _subsectionName: activeSubsectionByQuestion[key] ?? '' }]
        : [];
    });
    const allSectionQuestions = [...bankQuestions, ...section.questions];
    const questionByKey = new Map(allSectionQuestions.map((question) => [question._key, question]));
    const ordered = section.orderKeys.flatMap((key) => {
      const question = questionByKey.get(key);
      return question ? [question] : [];
    });
    const orderedKeys = new Set(ordered.map((question) => question._key));
    return {
      ...section,
      questions: [...ordered, ...allSectionQuestions.filter((question) => !orderedKeys.has(question._key))],
    };
  }), [sections, allQuestions, activeSubsectionByQuestion]);
  const customPaperQuestions = useMemo(
    () => customSections.flatMap((section) => section.questions),
    [customSections],
  );

  const difficultyFilteredQuestions = useMemo(() => {
    if (mode !== 'difficulty' && mode !== 'random' && !enableSections) return allQuestions;
    if (mode === 'custom') return allQuestions;
    return allQuestions.filter((question) => {
      const diff = (question.difficulty ?? '').toLowerCase() as Difficulty;
      if (!diff) return true;
      return selectedDifficulties.includes(diff);
    });
  }, [allQuestions, mode, enableSections, selectedDifficulties]);

  const autoPaperQuestions = useMemo(() => {
    if (mode === 'quality_cards') {
      return allQuestions;
    }
    const targetLimit = Math.min(Math.max(1, Number.parseInt(questionCount, 10) || 20), 100);
    const effectiveLimit =
      questionSource !== 'generated' && bankQuestionsList.length > 0
        ? Math.max(targetLimit, difficultyFilteredQuestions.length)
        : targetLimit;
    if (mode === 'random') {
      const shuffled = [...difficultyFilteredQuestions];
      let seed = shuffleSeed + 1;
      for (let index = shuffled.length - 1; index > 0; index--) {
        seed = (seed * 9301 + 49297) % 233280;
        const swapIndex = Math.floor((seed / 233280) * (index + 1));
        [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex]!, shuffled[index]!];
      }
      return shuffled.slice(0, effectiveLimit);
    }
    return difficultyFilteredQuestions.slice(0, effectiveLimit);
  }, [mode, difficultyFilteredQuestions, questionCount, shuffleSeed, questionSource, bankQuestionsList.length]);

  const basePaperQuestions = useMemo(() => {
    if (sectionsActive) return customPaperQuestions;
    return autoPaperQuestions;
  }, [sectionsActive, customPaperQuestions, autoPaperQuestions]);

  const paperQuestions = useMemo(() => {
    if (!Object.keys(bilingualTrByKey).length) return basePaperQuestions;
    return basePaperQuestions.map((q) => {
      const extra = bilingualTrByKey[q._key];
      if (!extra) return q;
      return {
        ...q,
        translations: {
          ...(q.translations ?? {}),
          ...extra,
        },
      };
    });
  }, [basePaperQuestions, bilingualTrByKey]);

  const pdfLangsKey = selectedLanguages.join(',');
  useEffect(() => {
    const langs = pdfLangsKey ? pdfLangsKey.split(',').filter(Boolean) : [];
    if (langs.length < 2 || !basePaperQuestions.length) return;

    const missingByLang: Record<string, PaperQuestion[]> = {};
    for (const q of basePaperQuestions) {
      const srcLang = detectTextLanguage(q.question || '');
      for (const code of langs) {
        if (code === srcLang) continue;
        const existing = q.translations?.[code]?.question || bilingualTrByKey[q._key]?.[code]?.question;
        const hasDistinct = Boolean(existing && existing.trim() && existing.trim() !== q.question.trim());
        const cacheKey = `${q._key}::${code}`;
        if (!hasDistinct && !translatingBilingualKeysRef.current.has(cacheKey)) {
          translatingBilingualKeysRef.current.add(cacheKey);
          (missingByLang[code] ??= []).push(q);
        }
      }
    }

    const entries = Object.entries(missingByLang);
    if (entries.length === 0) return;

    let cancelled = false;
    setTranslatingBilingual(true);

    (async () => {
      try {
        for (const [code, missingQs] of entries) {
          const CHUNK = 6;
          for (let i = 0; i < missingQs.length; i += CHUNK) {
            if (cancelled) return;
            const slice = missingQs.slice(i, i + CHUNK);
            const payload = slice.map((qItem) => ({
              id: qItem.id,
              question: qItem.question,
              options: (qItem.options ?? []).map((optText, oi) => ({
                id: String.fromCharCode(65 + oi),
                text: coerceTextValue(optText),
              })),
              explanation: qItem.explanation ?? qItem.solution ?? '',
            }));

            let resolved: Array<QuestionTranslation | null> = slice.map(() => null);
            try {
              const res = await aiExtApi.batchTranslateQuestions(payload, code);
              const list = Array.isArray(res?.questions) ? res.questions : [];
              if (list.length === slice.length) {
                resolved = list.map((r: any, rIdx: number) => {
                  const tr = r?.translations?.[code];
                  const orig = slice[rIdx]!;
                  const trQ = String(tr?.question || '').trim();
                  if (!trQ || trQ === orig.question.trim()) return null;
                  const origOpts = orig.options ?? [];
                  const rawOpts = Array.isArray(tr?.options) ? tr.options : [];
                  const trOpts = rawOpts.length === origOpts.length
                    ? rawOpts.map((o: any) => (typeof o === 'string' ? o : String(o?.text ?? '')))
                    : origOpts;
                  return {
                    question: trQ,
                    options: trOpts,
                    explanation: String(tr?.explanation || orig.explanation || orig.solution || '').trim(),
                  };
                });
              }
            } catch {}

            // Fallback via translateText for any missing item
            const finalPairs = await Promise.all(
              slice.map(async (orig, rIdx) => {
                if (resolved[rIdx]) return { key: orig._key, tr: resolved[rIdx]! };
                try {
                  const srcLang = detectTextLanguage(orig.question || '');
                  const [tQ, tOpts, tExpl] = await Promise.all([
                    translateText(orig.question, code, undefined, srcLang),
                    Promise.all((orig.options ?? []).map((o) => translateText(coerceTextValue(o), code, undefined, srcLang))),
                    orig.explanation || orig.solution
                      ? translateText(coerceTextValue(orig.explanation || orig.solution), code, undefined, srcLang)
                      : Promise.resolve(''),
                  ]);
                  return {
                    key: orig._key,
                    tr: {
                      question: tQ || orig.question,
                      options: tOpts,
                      explanation: tExpl || coerceTextValue(orig.explanation || orig.solution),
                    },
                  };
                } catch {
                  return null;
                }
              })
            );

            if (cancelled) return;
            setBilingualTrByKey((prev) => {
              const next = { ...prev };
              for (const item of finalPairs) {
                if (!item) continue;
                next[item.key] = {
                  ...(next[item.key] ?? {}),
                  [code]: item.tr,
                };
              }
              return next;
            });
          }
        }
      } finally {
        if (!cancelled) setTranslatingBilingual(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [pdfLangsKey, basePaperQuestions]);

  const poolForSectionAssignment = mode === 'custom' ? allQuestions : autoPaperQuestions;

  function handleToggleEnableSections(nextValue: boolean) {
    setEnableSections(nextValue);
    if (nextValue && customPaperQuestions.length === 0 && autoPaperQuestions.length > 0) {
      const firstSection = sections[0];
      const firstPart = firstSection?.subsections[0] ?? 'Part 1';
      const keys = autoPaperQuestions.map((q) => q._key);
      setCustomKeys(keys);
      setActiveSubsectionByQuestion(Object.fromEntries(keys.map((k) => [k, firstPart])));
      setSections((current) =>
        current.map((sec, idx) =>
          idx === 0
            ? { ...sec, questionKeys: keys, orderKeys: [...keys, ...sec.questions.map((q) => q._key)] }
            : sec,
        ),
      );
      if (firstSection) {
        setActiveSectionId(firstSection.id);
        setActiveSubsection(firstPart);
      }
    }
  }

  function putAllInActivePart() {
    if (!poolForSectionAssignment.length) return;
    const targetSec = sections.find((s) => s.id === activeSectionId) ?? sections[0];
    if (!targetSec) return;
    const targetPart = activeSubsection || targetSec.subsections[0] || 'Part 1';
    const keys = poolForSectionAssignment.map((q) => q._key);
    setCustomKeys(keys);
    setActiveSubsectionByQuestion(Object.fromEntries(keys.map((k) => [k, targetPart])));
    setSections((current) =>
      current.map((sec) =>
        sec.id === targetSec.id
          ? { ...sec, questionKeys: keys, orderKeys: [...keys, ...sec.questions.map((q) => q._key)] }
          : { ...sec, questionKeys: [], orderKeys: sec.questions.map((q) => q._key) },
      ),
    );
  }

  function splitEvenlyAcrossSections() {
    if (!poolForSectionAssignment.length || !sections.length) return;
    const perSec = Math.ceil(poolForSectionAssignment.length / sections.length);
    const nextKeys: string[] = [];
    const nextSubMap: Record<string, string> = {};
    const nextSections = sections.map((sec, idx) => {
      const chunk = poolForSectionAssignment.slice(idx * perSec, (idx + 1) * perSec);
      const partName = sec.subsections[0] ?? 'Part 1';
      const chunkKeys = chunk.map((q) => q._key);
      chunkKeys.forEach((k) => {
        nextKeys.push(k);
        nextSubMap[k] = partName;
      });
      return {
        ...sec,
        questionKeys: chunkKeys,
        orderKeys: [...chunkKeys, ...sec.questions.map((q) => q._key)],
      };
    });
    setCustomKeys(nextKeys);
    setActiveSubsectionByQuestion(nextSubMap);
    setSections(nextSections);
  }

  function groupByChapterIntoSections() {
    if (!poolForSectionAssignment.length) return;
    const grouped = new Map<string, PaperQuestion[]>();
    poolForSectionAssignment.forEach((q) => {
      const label = q._chapterName?.trim() || q._subjectName?.trim() || 'General';
      const list = grouped.get(label) ?? [];
      list.push(q);
      grouped.set(label, list);
    });
    const nextKeys: string[] = [];
    const nextSubMap: Record<string, string> = {};
    const preservedManual = sections.flatMap((s) => s.questions);
    const entries = Array.from(grouped.entries());
    const nextSections: PaperSection[] = entries.map(([chName, qs], idx) => {
      const secId = `section-ch-${idx}-${Date.now()}`;
      const letter = String.fromCharCode(65 + idx);
      const partName = 'Part 1';
      const qKeys = qs.map((q) => q._key);
      qKeys.forEach((k) => {
        nextKeys.push(k);
        nextSubMap[k] = partName;
      });
      const manualForSec = idx === 0 ? preservedManual : [];
      return {
        id: secId,
        title: `Section ${letter}: ${chName}`,
        subsections: [partName],
        questionKeys: qKeys,
        questions: manualForSec,
        orderKeys: [...qKeys, ...manualForSec.map((m) => m._key)],
      };
    });
    setCustomKeys(nextKeys);
    setActiveSubsectionByQuestion(nextSubMap);
    setSections(nextSections);
    if (nextSections[0]) {
      setActiveSectionId(nextSections[0].id);
      setActiveSubsection('Part 1');
    }
  }

  const getMarks = (question: PaperQuestion) => {
    const entered = Number.parseFloat(markByKey[question._key] ?? String(question._manualMarks ?? defaultMark));
    return Number.isFinite(entered) ? Math.max(0, entered) : 1;
  };
  const totalMarks = paperQuestions.reduce((sum, question) => sum + getMarks(question), 0);

  function toggleSubject(subject: Subject) {
    const id = getId(subject);
    const removing = selectedSubjectIds.includes(id);
    const nextIds = removing
      ? selectedSubjectIds.filter((subjectId) => subjectId !== id)
      : [...selectedSubjectIds, id];
    setSelectedSubjectIds(nextIds);
    const nextNames = availableSubjects.filter((s) => nextIds.includes(getId(s))).map((s) => s.name);
    setPaperSubject(nextNames.join(', ') || subjectName);
    if (removing) {
      setSelectedChapterKeys((current) => current.filter((key) => !key.startsWith(`${id}::`)));
      setSelectedTopicIdsByChapter((current) => Object.fromEntries(
        Object.entries(current).filter(([key]) => !key.startsWith(`${id}::`)),
      ));
    }
    if (hasLoadedBank) setBankFiltersDirty(true);
  }

  function toggleChapter(chapter: PaperChapter) {
    const removing = selectedChapterKeys.includes(chapter._key);
    setSelectedChapterKeys((current) => removing
      ? current.filter((key) => key !== chapter._key)
      : [...current, chapter._key]);
    if (removing) {
      setSelectedTopicIdsByChapter((current) => {
        const next = { ...current };
        delete next[chapter._key];
        return next;
      });
    }
    if (hasLoadedBank) setBankFiltersDirty(true);
  }

  function toggleAllChapters(subjectId: string) {
    const subjectChapters = availableChapters.filter((chapter) => chapter._subjectId === subjectId);
    const keys = subjectChapters.map((chapter) => chapter._key);
    const allSelected = keys.length > 0 && keys.every((key) => selectedChapterKeys.includes(key));
    setSelectedChapterKeys((current) => allSelected
      ? current.filter((key) => !keys.includes(key))
      : [...new Set([...current, ...keys])]);
    if (hasLoadedBank) setBankFiltersDirty(true);
  }

  function toggleTopic(chapterKey: string, topicId: string) {
    setSelectedTopicIdsByChapter((current) => {
      const selected = current[chapterKey] ?? [];
      const next = selected.includes(topicId)
        ? selected.filter((id) => id !== topicId)
        : [...selected, topicId];
      return { ...current, [chapterKey]: next };
    });
    if (hasLoadedBank) setBankFiltersDirty(true);
  }

  function toggleAllTopics(chapterKey: string, topicIds: string[]) {
    const selected = selectedTopicIdsByChapter[chapterKey] ?? [];
    const allSelected = topicIds.length > 0 && topicIds.every((id) => selected.includes(id));
    setSelectedTopicIdsByChapter((current) => ({
      ...current,
      [chapterKey]: allSelected ? [] : topicIds,
    }));
    if (hasLoadedBank) setBankFiltersDirty(true);
  }

  function toggleDifficulty(difficulty: Difficulty) {
    setSelectedDifficulties((current) => current.includes(difficulty)
      ? current.filter((value) => value !== difficulty)
      : [...current, difficulty]);
    if (hasLoadedBank) setBankFiltersDirty(true);
  }

  function toggleCustomQuestion(questionKey: string) {
    const isInCurrentPart = customKeys.includes(questionKey) &&
      activeSubsectionByQuestion[questionKey] === activeSubsection &&
      sections.find((s) => s.id === activeSectionId)?.questionKeys.includes(questionKey);

    if (isInCurrentPart) {
      setCustomKeys((current) => current.filter((key) => key !== questionKey));
      setSections((current) => current.map((section) => ({
        ...section,
        questionKeys: section.questionKeys.filter((key) => key !== questionKey),
        orderKeys: section.orderKeys.filter((key) => key !== questionKey),
      })));
      setActiveSubsectionByQuestion((current) => {
        const next = { ...current };
        delete next[questionKey];
        return next;
      });
    } else {
      setCustomKeys((current) => current.includes(questionKey) ? current : [...current, questionKey]);
      setSections((current) => current.map((section) => {
        const cleanedKeys = section.questionKeys.filter((key) => key !== questionKey);
        const cleanedOrder = section.orderKeys.filter((key) => key !== questionKey);
        if (section.id === activeSectionId) {
          return {
            ...section,
            questionKeys: [...cleanedKeys, questionKey],
            orderKeys: [...cleanedOrder, questionKey],
          };
        }
        return {
          ...section,
          questionKeys: cleanedKeys,
          orderKeys: cleanedOrder,
        };
      }));
      setActiveSubsectionByQuestion((current) => ({
        ...current,
        [questionKey]: activeSubsection,
      }));
    }
  }

  function addSection() {
    const id = `section-${Date.now()}`;
    const next: PaperSection = {
      id,
      title: `Section ${String.fromCharCode(65 + sections.length)}`,
      subsections: ['Part 1'],
      questionKeys: [],
      questions: [],
      orderKeys: [],
    };
    setSections((current) => [...current, next]);
    setActiveSectionId(id);
    setActiveSubsection('Part 1');
  }

  function removeSection(sectionId: string) {
    setSections((current) => {
      if (current.length <= 1) return current;
      const removed = current.find((section) => section.id === sectionId);
      if (removed) {
        setCustomKeys((keys) => keys.filter((key) => !removed.questionKeys.includes(key)));
        setActiveSubsectionByQuestion((keys) => Object.fromEntries(
          Object.entries(keys).filter(([key]) => !removed.questionKeys.includes(key)),
        ));
      }
      const next = current.filter((section) => section.id !== sectionId);
      if (activeSectionId === sectionId) {
        setActiveSectionId(next[0]!.id);
        setActiveSubsection(next[0]!.subsections[0] ?? '');
      }
      return next;
    });
  }

  function addSubsection(sectionId: string) {
    const section = sections.find((item) => item.id === sectionId);
    const name = `Part ${String.fromCharCode(65 + (section?.subsections.length ?? 0))}`;
    setSections((current) => current.map((item) =>
      item.id === sectionId ? { ...item, subsections: [...item.subsections, name] } : item,
    ));
    setActiveSubsection(name);
  }

  function renameSubsection(sectionId: string, oldName: string, newName: string) {
    const section = sections.find((item) => item.id === sectionId);
    const sectionKeys = new Set(section?.questionKeys ?? []);
    setSections((current) => current.map((section) => {
      if (section.id !== sectionId) return section;
      return {
        ...section,
        subsections: section.subsections.map((name) => name === oldName ? newName : name),
        questions: section.questions.map((question) =>
          question._subsectionName === oldName ? { ...question, _subsectionName: newName } : question,
        ),
      };
    }));
    setActiveSubsectionByQuestion((current) => Object.fromEntries(
      Object.entries(current).map(([key, name]) => [key, sectionKeys.has(key) && name === oldName ? newName : name]),
    ));
    if (activeSectionId === sectionId && activeSubsection === oldName) setActiveSubsection(newName);
  }

  function removeSubsection(sectionId: string, subsectionName: string) {
    const section = sections.find((item) => item.id === sectionId);
    if (!section || section.subsections.length <= 1) return;
    const remaining = section.subsections.filter((s) => s !== subsectionName);
    setSections((current) => current.map((item) =>
      item.id === sectionId ? { ...item, subsections: remaining } : item
    ));
    if (activeSubsection === subsectionName) {
      setActiveSubsection(remaining[0] ?? '');
    }
  }

  async function pickImageDataUrl(): Promise<string | null> {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        quality: 0.8,
        base64: true,
      });
      if (result.canceled) return null;
      const asset = result.assets[0];
      if (!asset?.base64) throw new Error('The selected image could not be read.');
      const mimeType = asset.mimeType ?? 'image/jpeg';
      return `data:${mimeType};base64,${asset.base64}`;
    } catch (error) {
      console.error('Unable to load paper image:', error);
      Alert.alert('Could not add image', error instanceof Error ? error.message : 'Choose another image and try again.');
      return null;
    }
  }

  async function addQuestionImage() {
    const image = await pickImageDataUrl();
    if (image) setManualQuestionImage(image);
  }

  async function addInstitutionLogo() {
    const image = await pickImageDataUrl();
    if (image) setInstitutionLogo(image);
  }

  async function addWatermarkLogo() {
    const image = await pickImageDataUrl();
    if (image) {
      setWatermarkLogo(image);
      if (watermarkContent === 'text') setWatermarkContent('logo');
    }
  }

  async function replaceManualQuestionImage(questionKey: string) {
    const image = await pickImageDataUrl();
    if (!image) return;
    setSections((current) => current.map((section) => ({
      ...section,
      questions: section.questions.map((question) =>
        question._key === questionKey ? { ...question, _imageDataUrl: image } : question,
      ),
    })));
  }

  function addManualQuestion() {
    const text = manualQuestionText.trim();
    if (!text && !manualQuestionImage) {
      Alert.alert('Add a question', 'Type a question or add a question image first.');
      return;
    }
    const id = `manual:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
    const enteredMarks = Number.parseFloat(manualQuestionMarks || defaultMark);
    const activeChapter = selectedChapters[0] ?? availableChapters[0];
    const question: PaperQuestion = {
      question: text || 'Question shown in image',
      options: [],
      answer: '',
      _key: id,
      _subjectId: activeChapter?._subjectId ?? selectedSubjectIds[0] ?? '',
      _subjectName: activeChapter?._subjectName ?? paperSubject ?? subjectName,
      _chapterKey: activeChapter?._key ?? 'manual',
      _chapterName: activeChapter?.name ?? subjectName,
      _imageDataUrl: manualQuestionImage || undefined,
      _manualMarks: Number.isFinite(enteredMarks) ? Math.max(0, enteredMarks) : 1,
      _subsectionName: activeSubsection,
    };
    setSections((current) => current.map((section) =>
      section.id === activeSectionId
        ? { ...section, questions: [...section.questions, question], orderKeys: [...section.orderKeys, id] }
        : section,
    ));
    setManualQuestionText('');
    setManualQuestionImage('');
    setManualQuestionMarks(defaultMark);
  }

  function toggleSelectPaperKey(key: string) {
    setSelectedPaperKeys((current) =>
      current.includes(key) ? current.filter((k) => k !== key) : [...current, key],
    );
  }

  function toggleSelectAllPaperQuestions() {
    const visibleKeys = paperQuestions.map((q) => q._key);
    if (!visibleKeys.length) return;
    const allSelected = visibleKeys.every((k) => selectedPaperKeys.includes(k));
    setSelectedPaperKeys(allSelected ? [] : visibleKeys);
  }

  function moveSelectedToSectionPart(opts: {
    targetSectionId?: string;
    targetPartName?: string;
    createNewSectionTitle?: string;
    createNewPartInSectionId?: string;
    createNewPartName?: string;
  }) {
    const keysToMove = new Set(selectedPaperKeys);
    if (keysToMove.size === 0) return;

    // If Sections wasn't active yet in By Chapter / Difficulty / Random, seed Section A with unselected auto questions first
    let baseSections = sections;
    let baseCustomKeys = [...customKeys];
    let baseSubMap = { ...activeSubsectionByQuestion };

    if (!sectionsActive && autoPaperQuestions.length > 0) {
      const firstSec = sections[0] ?? {
        id: 'section-1',
        title: 'Section A',
        subsections: ['Part 1'],
        questionKeys: [],
        questions: [],
        orderKeys: [],
      };
      const defaultPart = firstSec.subsections[0] ?? 'Part 1';
      const remainingKeys = autoPaperQuestions
        .map((q) => q._key)
        .filter((k) => !keysToMove.has(k));
      baseCustomKeys = Array.from(new Set([...remainingKeys, ...Array.from(keysToMove)]));
      remainingKeys.forEach((k) => {
        baseSubMap[k] = defaultPart;
      });
      baseSections = [
        {
          ...firstSec,
          questionKeys: remainingKeys,
          orderKeys: [...remainingKeys, ...firstSec.questions.map((q) => q._key)],
        },
        ...sections.slice(1),
      ];
      setEnableSections(true);
    }

    // Collect any manual Question objects being moved so they transfer intact across sections
    const movedManualQuestions: PaperQuestion[] = [];
    const cleanedSections = baseSections.map((sec) => {
      sec.questions.forEach((q) => {
        if (keysToMove.has(q._key)) movedManualQuestions.push(q);
      });
      return {
        ...sec,
        questionKeys: sec.questionKeys.filter((k) => !keysToMove.has(k)),
        questions: sec.questions.filter((q) => !keysToMove.has(q._key)),
        orderKeys: sec.orderKeys.filter((k) => !keysToMove.has(k)),
      };
    });

    const bankKeysToMove = Array.from(keysToMove).filter((k) => !k.startsWith('manual:'));
    bankKeysToMove.forEach((k) => {
      if (!baseCustomKeys.includes(k)) baseCustomKeys.push(k);
    });

    let resolvedSecId = opts.targetSectionId ?? activeSectionId;
    let resolvedPartName = opts.targetPartName ?? 'Part 1';
    let nextSections = cleanedSections;

    if (opts.createNewSectionTitle !== undefined) {
      const newSecId = `section-${Date.now()}`;
      const cleanTitle =
        opts.createNewSectionTitle.trim() || `Section ${String.fromCharCode(65 + cleanedSections.length)}`;
      resolvedSecId = newSecId;
      resolvedPartName = 'Part 1';
      const updatedManual = movedManualQuestions.map((q) => ({ ...q, _subsectionName: resolvedPartName }));
      nextSections = [
        ...cleanedSections,
        {
          id: newSecId,
          title: cleanTitle,
          subsections: [resolvedPartName],
          questionKeys: bankKeysToMove,
          questions: updatedManual,
          orderKeys: [...bankKeysToMove, ...updatedManual.map((q) => q._key)],
        },
      ];
      setBulkNewSectionTitle('');
    } else if (opts.createNewPartInSectionId) {
      const targetSec =
        cleanedSections.find((s) => s.id === opts.createNewPartInSectionId) ?? cleanedSections[0];
      if (!targetSec) return;
      resolvedSecId = targetSec.id;
      const rawName =
        (opts.createNewPartName ?? '').trim() ||
        `Part ${String.fromCharCode(65 + targetSec.subsections.length)}`;
      resolvedPartName = targetSec.subsections.includes(rawName)
        ? `${rawName} (${targetSec.subsections.length + 1})`
        : rawName;
      const updatedManual = movedManualQuestions.map((q) => ({ ...q, _subsectionName: resolvedPartName }));
      nextSections = cleanedSections.map((sec) =>
        sec.id === targetSec.id
          ? {
              ...sec,
              subsections: [...sec.subsections, resolvedPartName],
              questionKeys: [...sec.questionKeys, ...bankKeysToMove],
              questions: [...sec.questions, ...updatedManual],
              orderKeys: [...sec.orderKeys, ...bankKeysToMove, ...updatedManual.map((q) => q._key)],
            }
          : sec,
      );
      setBulkNewPartTitle('');
    } else {
      const targetSec = cleanedSections.find((s) => s.id === resolvedSecId) ?? cleanedSections[0];
      if (!targetSec) return;
      resolvedSecId = targetSec.id;
      resolvedPartName = opts.targetPartName ?? targetSec.subsections[0] ?? 'Part 1';
      const updatedManual = movedManualQuestions.map((q) => ({ ...q, _subsectionName: resolvedPartName }));
      nextSections = cleanedSections.map((sec) =>
        sec.id === targetSec.id
          ? {
              ...sec,
              subsections: sec.subsections.includes(resolvedPartName)
                ? sec.subsections
                : [...sec.subsections, resolvedPartName],
              questionKeys: [...sec.questionKeys, ...bankKeysToMove],
              questions: [...sec.questions, ...updatedManual],
              orderKeys: [...sec.orderKeys, ...bankKeysToMove, ...updatedManual.map((q) => q._key)],
            }
          : sec,
      );
    }

    bankKeysToMove.forEach((k) => {
      baseSubMap[k] = resolvedPartName;
    });

    setCustomKeys(baseCustomKeys);
    setActiveSubsectionByQuestion(baseSubMap);
    setSections(nextSections);
    setActiveSectionId(resolvedSecId);
    setActiveSubsection(resolvedPartName);
    setBulkTargetSectionId(resolvedSecId);
    setSelectedPaperKeys([]);
  }

  function bulkDeleteSelectedQuestions() {
    if (!selectedPaperKeys.length) return;
    const toDelete = new Set(selectedPaperKeys);
    setExcludedQuestionKeys((current) => Array.from(new Set([...current, ...Array.from(toDelete)])));
    setCustomKeys((current) => current.filter((k) => !toDelete.has(k)));
    setSections((current) =>
      current.map((sec) => ({
        ...sec,
        questionKeys: sec.questionKeys.filter((k) => !toDelete.has(k)),
        questions: sec.questions.filter((q) => !toDelete.has(q._key)),
        orderKeys: sec.orderKeys.filter((k) => !toDelete.has(k)),
      })),
    );
    setActiveSubsectionByQuestion((current) =>
      Object.fromEntries(Object.entries(current).filter(([k]) => !toDelete.has(k))),
    );
    setSelectedPaperKeys([]);
  }

  function bulkSetMarksForSelected(valStr: string) {
    const clean = valStr.replace(/[^0-9.]/g, '').slice(0, 5);
    if (!clean || !selectedPaperKeys.length) return;
    const parsed = Number.parseFloat(clean);
    setMarkByKey((current) => {
      const next = { ...current };
      selectedPaperKeys.forEach((k) => {
        next[k] = clean;
      });
      return next;
    });
    if (Number.isFinite(parsed)) {
      const keySet = new Set(selectedPaperKeys);
      setSections((current) =>
        current.map((sec) => ({
          ...sec,
          questions: sec.questions.map((q) =>
            keySet.has(q._key) ? { ...q, _manualMarks: Math.max(0, parsed) } : q,
          ),
        })),
      );
    }
    setBulkMarkInput('');
  }

  function removePaperQuestion(question: PaperQuestion) {
    const key = question._key;
    setSelectedPaperKeys((current) => current.filter((k) => k !== key));
    if (!key.startsWith('manual:')) {
      setExcludedQuestionKeys((current) => (current.includes(key) ? current : [...current, key]));
    }
    if (key.startsWith('manual:')) {
      setSections((current) => current.map((section) => ({
        ...section,
        questions: section.questions.filter((item) => item._key !== key),
        orderKeys: section.orderKeys.filter((k) => k !== key),
      })));
      return;
    }
    setCustomKeys((current) => current.filter((k) => k !== key));
    setSections((current) => current.map((section) => ({
      ...section,
      questionKeys: section.questionKeys.filter((k) => k !== key),
      orderKeys: section.orderKeys.filter((k) => k !== key),
    })));
    setActiveSubsectionByQuestion((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  function movePaperQuestion(sectionId: string, questionKey: string, offset: number) {
    setSections((current) => current.map((section) => {
      if (section.id !== sectionId) return section;
      const keys = [...section.orderKeys];
      const index = keys.indexOf(questionKey);
      if (index < 0) return section;
      const subsectionFor = (key: string) =>
        section.questions.find((question) => question._key === key)?._subsectionName
        ?? activeSubsectionByQuestion[key]
        ?? '';
      const subsection = subsectionFor(questionKey);
      let target = index + offset;
      while (target >= 0 && target < keys.length && subsectionFor(keys[target]!) !== subsection) {
        target += offset;
      }
      if (target < 0 || target >= keys.length) return section;
      [keys[index], keys[target]] = [keys[target]!, keys[index]!];
      return { ...section, orderKeys: keys };
    }));
  }

  async function generateQuestionPool() {
    if (!selectedChapters.length || !boardId || !standardId) {
      setGenerationError('Select at least one chapter before generating questions.');
      return;
    }
    setIsGenerating(true);
    setGenerationError('');
    const requestedDifficulties = mode === 'difficulty' || mode === 'random'
      ? selectedDifficulties
      : ['medium' as Difficulty];
    if (!requestedDifficulties.length) {
      setGenerationError('Choose at least one difficulty level.');
      setIsGenerating(false);
      return;
    }

    try {
      const totalRequested = Math.min(Math.max(1, Number.parseInt(questionCount, 10) || 20), 100);
      const totalCalls = Math.max(1, selectedChapters.length * requestedDifficulties.length);
      const perCallCount = Math.min(25, Math.max(1, Math.ceil(totalRequested / totalCalls)));
      const generated: PaperQuestion[] = [];
      for (const chapter of selectedChapters) {
        for (const difficulty of requestedDifficulties) {
          const response = await eduApi.generateQuestions({
            board: boardId || boardName || '',
            standard: standardId || standardName || '',
            subject: paperSubject.trim() || subjectName,
            chapter: chapter.name,
            language: selectedLanguage,
            options: {
              mode: 'mcq',
              count: perCallCount,
              seed: Math.floor(Math.random() * 9_000_000),
              difficulty,
            },
            freshQuestions: true,
          });
          const result = response as {
            questions?: unknown[];
            data?: { questions?: unknown[] };
            result?: { questions?: unknown[] };
          };
          const rawQuestions = Array.isArray(response)
            ? response
            : result.questions ?? result.data?.questions ?? result.result?.questions ?? [];
          rawQuestions.forEach((rawQuestion, index) => {
            if (!rawQuestion || typeof rawQuestion !== 'object') return;
            const question = normalizeYunoraQuestion(rawQuestion);
            if (!question.question.trim() || !question.options || question.options.length < 2) return;
            const id = getId(rawQuestion as { id?: string; _id?: string }) || index;
            generated.push({
              ...question,
              difficulty: question.difficulty ?? difficulty,
              chapterId: getId(chapter),
              _key: `generated:${getId(chapter)}:${difficulty}:${id}:${generated.length}`,
              _subjectId: chapter._subjectId,
              _subjectName: chapter._subjectName,
              _chapterKey: chapter._key,
              _chapterName: chapter.name,
            });
          });
        }
      }
      if (!generated.length) {
        throw new Error('The question service returned no multiple-choice questions for this selection.');
      }
      setGeneratedPool((current) => [...current, ...generated]);
      setQuestionSource('all');
      setShuffleSeed((seed) => seed + 1);
    } catch (error) {
      console.error('Unable to generate question paper questions:', error);
      setGenerationError(error instanceof Error ? error.message : 'Question generation failed. Please try again.');
    } finally {
      setIsGenerating(false);
    }
  }

  function isOptionMarkedCorrect(letter: string, optionText: string, currentAnswer: string): boolean {
    if (!currentAnswer) return false;
    const trimmed = currentAnswer.trim();
    const matchLetter = trimmed.match(/^([A-E])(?:[).:]|$)/i)?.[1]?.toUpperCase();
    if (matchLetter === letter) return true;
    if (cleanOptionText(trimmed).toLowerCase() === cleanOptionText(optionText).toLowerCase()) return true;
    return false;
  }

  const renderQuestionPreviewCard = (question: PaperQuestion, index: number, isCustomReview?: boolean, sectionId?: string) => {
    const isEditing = editingQuestionKey === question._key;
    const isSelected = selectedPaperKeys.includes(question._key);
    const fPrimary = getLocalizedPaperFields(question, selectedLanguage);
    const fSecondary = isBilingualPdf && secondaryLanguage
      ? getLocalizedPaperFields(question, secondaryLanguage)
      : null;
    const currentPrompt = editedQuestionByKey[question._key] ?? fPrimary.prompt;
    const currentOptions = editedOptionsByKey[question._key] ?? fPrimary.options;
    const currentAnswer = editedAnswerByKey[question._key] ?? fPrimary.answer;
    const currentExplanation = editedExplanationByKey[question._key] ?? fPrimary.explanation;
    const resolvedAnswer = formatAnswer({
      ...question,
      _editedAnswer: currentAnswer,
      _editedOptions: currentOptions,
    });
    const showBilingualSplitPreview = Boolean(
      !isEditing &&
      isBilingualPdf &&
      columnLayout === 'double' &&
      !isCompactMobile &&
      fSecondary
    );
    const showBilingualStackedPreview = Boolean(
      !isEditing &&
      isBilingualPdf &&
      fSecondary &&
      !showBilingualSplitPreview &&
      fSecondary.prompt.trim() !== currentPrompt.trim()
    );
    const lang1Meta = LANGUAGES.find((l) => l.code === selectedLanguage);
    const lang2Meta = secondaryLanguage ? LANGUAGES.find((l) => l.code === secondaryLanguage) : null;

    return (
      <View key={question._key} style={[styles.previewCard, isSelected && styles.previewCardSelected]}>
        <View style={styles.previewHeading}>
          <View style={styles.previewHeadingLeft}>
            <Pressable
              onPress={() => toggleSelectPaperKey(question._key)}
              style={styles.selectQuestionCheckbox}
              accessibilityLabel={`Select question ${index + 1}`}
            >
              <Ionicons
                name={isSelected ? 'checkbox' : 'square-outline'}
                size={18}
                color={isSelected ? '#C85C3E' : '#8B786D'}
              />
            </Pressable>
            <View style={styles.previewNumBadge}>
              <Text style={styles.previewNumber}>Q{index + 1}</Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.questionChapter} numberOfLines={1}>
                {question._chapterName}{question.difficulty ? ` · ${question.difficulty}` : ''}
              </Text>
              <Text style={styles.questionSourceTag}>{getQuestionSourceLabel(question)}</Text>
            </View>
          </View>

          <View style={styles.markField}>
            <TextInput
              style={styles.markInput}
              value={markByKey[question._key] ?? String(question._manualMarks ?? defaultMark)}
              onChangeText={(value) => setMarkByKey((current) => ({ ...current, [question._key]: value.replace(/[^0-9.]/g, '').slice(0, 5) }))}
              keyboardType="decimal-pad"
            />
            <Text style={styles.markSuffix}>marks</Text>
          </View>

          <View style={styles.customOrderActions}>
            {isCustomReview && sectionId && (
              <>
                <Pressable onPress={() => movePaperQuestion(sectionId, question._key, -1)} accessibilityLabel="Move up">
                  <Ionicons name="arrow-up" size={16} color="#A84932" />
                </Pressable>
                <Pressable onPress={() => movePaperQuestion(sectionId, question._key, 1)} accessibilityLabel="Move down">
                  <Ionicons name="arrow-down" size={16} color="#A84932" />
                </Pressable>
              </>
            )}
            <Pressable
              onPress={() => setReportTarget({
                localKey: question._key,
                questionId: question.id ?? null,
                question: fPrimary.prompt || question.question,
                options: fPrimary.options,
                answer: fPrimary.answer,
                explanation: fPrimary.explanation,
                subjectId: question._subjectId || subjectId,
                subjectName: question._subjectName || subjectName,
                chapterName: question._chapterName,
                source: 'pdf',
              })}
              accessibilityLabel="Report issue in question"
            >
              <Ionicons
                name={reportedPdfKeys.has(question._key) ? 'flag' : 'flag-outline'}
                size={15}
                color={reportedPdfKeys.has(question._key) ? '#DC2626' : '#8B786D'}
              />
            </Pressable>
            <Pressable onPress={() => removePaperQuestion(question)} accessibilityLabel="Delete question from paper">
              <Ionicons name="trash-outline" size={16} color="#B42318" />
            </Pressable>
          </View>
        </View>

        {isEditing ? (
          <View style={styles.questionEditorCard}>
            <Text style={styles.editorFieldLabel}>Question Prompt (Math $x^2$ supported)</Text>
            <TextInput
              style={styles.editorTextInput}
              value={currentPrompt}
              onChangeText={(val) => setEditedQuestionByKey((current) => ({ ...current, [question._key]: val }))}
              multiline
              placeholder="Type the question text..."
            />

            {currentOptions.length > 0 && (
              <>
                <Text style={[styles.editorFieldLabel, { marginTop: 12 }]}>Options & Correct Answer</Text>
                <Text style={styles.editorHelperText}>Tap the circle next to an option to select it as the correct answer.</Text>
                {currentOptions.map((option, optIdx) => {
                  const letter = String.fromCharCode(65 + optIdx);
                  const isSelected = isOptionMarkedCorrect(letter, option, currentAnswer);
                  return (
                    <View key={`${question._key}-edit-opt-${optIdx}`} style={styles.editorOptionRow}>
                      <Pressable
                        style={[styles.editorCorrectRadio, isSelected && styles.editorCorrectRadioActive]}
                        onPress={() => setEditedAnswerByKey((current) => ({ ...current, [question._key]: letter }))}
                        accessibilityLabel={`Mark option ${letter} as correct`}
                      >
                        <Ionicons
                          name={isSelected ? 'checkmark-circle' : 'ellipse-outline'}
                          size={20}
                          color={isSelected ? '#4F936C' : '#A8988C'}
                        />
                      </Pressable>
                      <View style={styles.editorOptionBadge}>
                        <Text style={styles.editorOptionBadgeText}>{letter}</Text>
                      </View>
                      <TextInput
                        style={styles.editorOptionInput}
                        value={cleanOptionText(option)}
                        onChangeText={(val) => {
                          setEditedOptionsByKey((current) => {
                            const existing = current[question._key] ?? [...(question.options ?? [])];
                            const next = [...existing];
                            next[optIdx] = val;
                            return { ...current, [question._key]: next };
                          });
                        }}
                        placeholder={`Option ${letter}`}
                      />
                      {currentOptions.length > 2 && (
                        <Pressable
                          style={styles.editorRemoveOptBtn}
                          onPress={() => {
                            setEditedOptionsByKey((current) => {
                              const existing = current[question._key] ?? [...(question.options ?? [])];
                              return { ...current, [question._key]: existing.filter((_, i) => i !== optIdx) };
                            });
                          }}
                        >
                          <Ionicons name="trash-outline" size={16} color="#C85C3E" />
                        </Pressable>
                      )}
                    </View>
                  );
                })}

                {currentOptions.length < 6 && (
                  <Pressable
                    style={styles.editorAddOptBtn}
                    onPress={() => {
                      setEditedOptionsByKey((current) => {
                        const existing = current[question._key] ?? [...(question.options ?? [])];
                        return { ...current, [question._key]: [...existing, `Option ${String.fromCharCode(65 + existing.length)}`] };
                      });
                    }}
                  >
                    <Ionicons name="add-circle-outline" size={16} color="#7653A4" />
                    <Text style={styles.editorAddOptBtnText}>Add Option {String.fromCharCode(65 + currentOptions.length)}</Text>
                  </Pressable>
                )}
              </>
            )}

            <Text style={[styles.editorFieldLabel, { marginTop: 12 }]}>Correct Answer Summary</Text>
            <TextInput
              style={styles.editorSingleInput}
              value={currentAnswer}
              onChangeText={(val) => setEditedAnswerByKey((current) => ({ ...current, [question._key]: val }))}
              placeholder="e.g. B or answer text"
            />

            <Text style={[styles.editorFieldLabel, { marginTop: 12 }]}>Step-by-Step Explanation / Solution</Text>
            <TextInput
              style={[styles.editorTextInput, { minHeight: 65 }]}
              value={currentExplanation}
              onChangeText={(val) => setEditedExplanationByKey((current) => ({ ...current, [question._key]: val }))}
              multiline
              placeholder="Explain why this answer is correct..."
            />

            <View style={styles.editorActionRow}>
              <Pressable
                style={styles.editorResetBtn}
                onPress={() => {
                  setEditedQuestionByKey((c) => { const n = { ...c }; delete n[question._key]; return n; });
                  setEditedOptionsByKey((c) => { const n = { ...c }; delete n[question._key]; return n; });
                  setEditedAnswerByKey((c) => { const n = { ...c }; delete n[question._key]; return n; });
                  setEditedExplanationByKey((c) => { const n = { ...c }; delete n[question._key]; return n; });
                  setEditingQuestionKey(null);
                }}
              >
                <Ionicons name="refresh-outline" size={14} color="#8D7A6F" />
                <Text style={styles.editorResetBtnText}>Reset to Original</Text>
              </Pressable>
              <Pressable
                style={styles.editorSaveBtn}
                onPress={() => setEditingQuestionKey(null)}
              >
                <Ionicons name="checkmark-done" size={16} color="#FFF" />
                <Text style={styles.editorSaveBtnText}>Save & Done</Text>
              </Pressable>
            </View>
          </View>
        ) : showBilingualSplitPreview && fSecondary ? (
          <View style={styles.bilingualPreviewGrid}>
            <View style={styles.bilingualPreviewColLeft}>
              <Text style={styles.bilingualPreviewLangTag}>{lang1Meta?.native || selectedLanguage.toUpperCase()}</Text>
              <View style={styles.questionDisplayBlock}>
                <View style={styles.mathTextContainer}>
                  <MathText text={currentPrompt} style={styles.previewQuestionMath} />
                </View>
                <Pressable
                  style={styles.editQuestionToggle}
                  onPress={() => setEditingQuestionKey(question._key)}
                  accessibilityLabel="Edit question prompt, options and explanation"
                >
                  <Ionicons name="pencil" size={12} color="#C85C3E" />
                </Pressable>
              </View>
              {question._imageDataUrl ? <Image source={{ uri: question._imageDataUrl }} style={styles.manualImagePreview} resizeMode="contain" /> : null}
              {currentOptions.length > 0 && (
                <View style={styles.optionsList}>
                  {currentOptions.map((option, optionIndex) => (
                    <View key={`${question._key}-l1-opt-${optionIndex}`} style={styles.optionItemRow}>
                      <Text style={styles.optionLetterText}>({String.fromCharCode(65 + optionIndex)})</Text>
                      <View style={styles.optionContentWrap}>
                        <MathText text={cleanOptionText(option)} style={styles.optionMathText} />
                      </View>
                    </View>
                  ))}
                </View>
              )}
              {answerKeyMode === 'inline' && resolvedAnswer ? (
                <View style={styles.keyPreview}>
                  <View style={styles.answerRow}>
                    <Text style={styles.keyLabel}>Ans:</Text>
                    <View style={styles.answerMathWrap}><MathText text={resolvedAnswer} style={styles.keyText} /></View>
                  </View>
                  {currentExplanation ? (
                    <View style={styles.explanationRow}>
                      <View style={styles.explanationMathWrap}><MathText text={currentExplanation} style={styles.explanationText} /></View>
                    </View>
                  ) : null}
                </View>
              ) : null}
            </View>

            <View style={styles.bilingualPreviewDividerV} />

            <View style={styles.bilingualPreviewColRight}>
              <Text style={[styles.bilingualPreviewLangTag, { color: '#6B7280' }]}>{lang2Meta?.native || secondaryLanguage.toUpperCase()}</Text>
              <View style={styles.mathTextContainer}>
                <MathText text={fSecondary.prompt} style={styles.previewQuestionMath} />
              </View>
              {fSecondary.options.length > 0 && (
                <View style={styles.optionsList}>
                  {fSecondary.options.map((option, optionIndex) => (
                    <View key={`${question._key}-l2-opt-${optionIndex}`} style={styles.optionItemRow}>
                      <Text style={styles.optionLetterText}>({String.fromCharCode(65 + optionIndex)})</Text>
                      <View style={styles.optionContentWrap}>
                        <MathText text={cleanOptionText(option)} style={styles.optionMathText} />
                      </View>
                    </View>
                  ))}
                </View>
              )}
              {answerKeyMode === 'inline' && resolvedAnswer ? (
                <View style={styles.keyPreview}>
                  <View style={styles.answerRow}>
                    <Text style={styles.keyLabel}>Ans:</Text>
                    <View style={styles.answerMathWrap}><MathText text={resolvedAnswer} style={styles.keyText} /></View>
                  </View>
                  {fSecondary.explanation ? (
                    <View style={styles.explanationRow}>
                      <View style={styles.explanationMathWrap}><MathText text={fSecondary.explanation} style={styles.explanationText} /></View>
                    </View>
                  ) : null}
                </View>
              ) : null}
            </View>
          </View>
        ) : (
          <View style={styles.questionDisplayBlock}>
            <View style={styles.mathTextContainer}>
              <MathText text={currentPrompt} style={styles.previewQuestionMath} />
              {showBilingualStackedPreview && fSecondary && (
                <View style={{ marginTop: 6, paddingTop: 6, borderTopWidth: 1, borderTopColor: '#EDE4DA' }}>
                  <Text style={[styles.bilingualPreviewLangTag, { color: '#6B7280', marginBottom: 2 }]}>{lang2Meta?.native || secondaryLanguage.toUpperCase()}</Text>
                  <MathText text={fSecondary.prompt} style={styles.previewQuestionMath} />
                </View>
              )}
            </View>
            <Pressable
              style={styles.editQuestionToggle}
              onPress={() => setEditingQuestionKey(question._key)}
              accessibilityLabel="Edit question prompt, options and explanation"
            >
              <Ionicons name="pencil" size={12} color="#C85C3E" />
              <Text style={styles.editQuestionToggleText}>Edit</Text>
            </Pressable>
          </View>
        )}

        {!showBilingualSplitPreview && question._imageDataUrl ? <Image source={{ uri: question._imageDataUrl }} style={styles.manualImagePreview} resizeMode="contain" /> : null}

        {!isEditing && !showBilingualSplitPreview && currentOptions.length > 0 && (
          <View style={styles.optionsList}>
            {currentOptions.map((option, optionIndex) => {
              const secOpt = showBilingualStackedPreview && fSecondary ? fSecondary.options[optionIndex] : '';
              return (
                <View key={`${question._key}-option-${optionIndex}`} style={styles.optionItemRow}>
                  <Text style={styles.optionLetterText}>({String.fromCharCode(65 + optionIndex)})</Text>
                  <View style={styles.optionContentWrap}>
                    <MathText text={cleanOptionText(option)} style={styles.optionMathText} />
                    {secOpt && cleanOptionText(secOpt) !== cleanOptionText(option) ? (
                      <MathText text={cleanOptionText(secOpt)} style={[styles.optionMathText, { color: '#6B7280', fontSize: 11 }]} />
                    ) : null}
                  </View>
                </View>
              );
            })}
          </View>
        )}

        {!isEditing && !showBilingualSplitPreview && answerKeyMode !== 'inline' && showAnswerLines && currentOptions.length === 0 && (
          <View style={styles.sheetAnswerLinesWrap}>
            {Array.from({ length: Math.min(Math.max(2, Math.round(getMarks(question) || 2)), 4) }).map((_, lineIdx) => (
              <View key={`${question._key}-line-${lineIdx}`} style={styles.sheetAnswerLine} />
            ))}
          </View>
        )}

        {!isEditing && !showBilingualSplitPreview && answerKeyMode === 'inline' && (
          <View style={styles.keyPreview}>
            {resolvedAnswer && (
              <View style={styles.answerRow}>
                <Text style={styles.keyLabel}>Correct Answer:</Text>
                <View style={styles.answerMathWrap}>
                  <MathText text={resolvedAnswer} style={styles.keyText} />
                </View>
              </View>
            )}
            {currentExplanation ? (
              <View style={styles.explanationRow}>
                <Text style={styles.explanationLabel}>Explanation:</Text>
                <View style={styles.explanationMathWrap}>
                  <MathText text={currentExplanation} style={styles.explanationText} />
                </View>
              </View>
            ) : null}
          </View>
        )}
      </View>
    );
  };

  function loadStudentCollection(kind: 'saved' | 'mistakes') {
    const sourceItems = kind === 'saved' ? savedQuestions : mistakeQuestions;
    if (!sourceItems.length) return;
    const mapped: PaperQuestion[] = sourceItems.map((item, idx) => ({
      id: item.id,
      question: item.question,
      options: item.options ?? [],
      answer: item.answer ?? '',
      solution: item.solution,
      explanation: item.explanation,
      tip: 'tip' in item ? item.tip : undefined,
      _key: `direct_collection_${kind}_${idx}`,
      _subjectId: subjectId,
      _subjectName: item.subjectName || subjectName,
      _chapterKey: `${item.chapterName || kind}_0`,
      _chapterName: item.chapterName || (kind === 'saved' ? 'Saved Questions' : 'Mistake Notebook'),
    }));
    setGeneratedPool(mapped);
    setQuestionSource('generated');
    setEnableSections(false);
    setPaperTitle(kind === 'saved' ? `${subjectName} Saved Revision Sheet` : `${subjectName} Mistake Revision Sheet`);
    setAnswerKeyMode('inline');
  }

  function getGeneratedHtml(): string {
    const isStudent = audienceMode === 'student';
    return makeQuestionSheetHtml({
      subject: paperSubject.trim() || subjectName,
      title: paperTitle.trim() || `${subjectName} ${isStudent ? 'Study Sheet' : 'Examination'}`,
      academicSession: isStudent ? '' : academicSession,
      instructions: isStudent ? '' : instructions.trim(),
      institution: isStudent ? (studentName ? `Student: ${studentName}` : 'Knowledge Park Study Sheet') : institution,
      institutionNameSize: isStudent ? 12 : institutionNameSize,
      institutionLogo: isStudent ? '' : institutionLogo,
      logoSize,
      logoPosition,
      showStudentFields: isStudent ? false : showStudentFields,
      examName: isStudent ? (answerKeyMode === 'inline' ? 'Revision Notes' : 'Self-Practice Sheet') : examName,
      grade,
      duration: isStudent ? '' : duration,
      watermark: isStudent ? '' : watermark,
      watermarkContent,
      watermarkPattern,
      watermarkSize,
      watermarkOpacity,
      watermarkLogo: isStudent ? '' : watermarkLogo,
      footer: isStudent ? 'Knowledge Park Student Study PDF' : footer,
      footerRight,
      pageSize,
      columnLayout,
      languages: selectedLanguages,
      showPageNumbers,
      showAnswerLines: isStudent ? false : showAnswerLines,
      questions: paperQuestions.map((question) => ({
        ...question,
        _editedText: editedQuestionByKey[question._key],
        _editedOptions: editedOptionsByKey[question._key],
        _editedAnswer: editedAnswerByKey[question._key],
        _editedExplanation: editedExplanationByKey[question._key],
      })),
      sections: !isStudent && sectionsActive ? customSections.map((section) => ({
        ...section,
        questions: section.questions.map((question) => {
          const extra = bilingualTrByKey[question._key];
          return {
            ...question,
            ...(extra ? { translations: { ...(question.translations ?? {}), ...extra } } : {}),
            _editedText: editedQuestionByKey[question._key],
            _editedOptions: editedOptionsByKey[question._key],
            _editedAnswer: editedAnswerByKey[question._key],
            _editedExplanation: editedExplanationByKey[question._key],
          };
        }),
      })) : undefined,
      marks: getMarks,
      answerKeyMode,
    });
  }

  async function createPdf() {
    if (!paperQuestions.length) return;
    try {
      const html = getGeneratedHtml();
      const chapterSummary = Array.from(
        new Set(paperQuestions.map((q) => q._chapterName).filter(Boolean))
      ).slice(0, 3).join(', ');
      addPdfDownload({
        id: `pdf-${Date.now()}`,
        title: paperTitle.trim() || `${subjectName} ${audienceMode === 'student' ? 'Study Sheet' : 'Practice Paper'}`,
        subjectId,
        subjectName: paperSubject.trim() || subjectName,
        chapterName: chapterSummary || undefined,
        audienceMode,
        language: selectedLanguages.join(','),
        languages: selectedLanguages,
        questionCount: paperQuestions.length,
        totalMarks,
        answerKeyMode,
        columnLayout,
        timestamp: Date.now(),
        questions: paperQuestions.map((q) => {
          const f1 = getLocalizedPaperFields(q, selectedLanguage);
          const f2 = isBilingualPdf && secondaryLanguage ? getLocalizedPaperFields(q, secondaryLanguage) : null;
          const mergedTranslations: Record<string, QuestionTranslation> = { ...(q.translations ?? {}) };
          if (!editedQuestionByKey[q._key] && !editedOptionsByKey[q._key]) {
            if (selectedLanguage) {
              mergedTranslations[selectedLanguage] = {
                question: f1.prompt,
                options: f1.options,
                explanation: f1.explanation,
              };
            }
            if (f2 && secondaryLanguage) {
              mergedTranslations[secondaryLanguage] = {
                question: f2.prompt,
                options: f2.options,
                explanation: f2.explanation,
              };
            }
          }
          return {
            questionId: q.id,
            question: editedQuestionByKey[q._key] ?? f1.prompt,
            options: editedOptionsByKey[q._key] ?? f1.options,
            answer: editedAnswerByKey[q._key] ?? f1.answer,
            solution: q.solution,
            explanation: editedExplanationByKey[q._key] ?? f1.explanation,
            marks: getMarks(q),
            chapterName: q._chapterName,
            ...(Object.keys(mergedTranslations).length > 0 ? { translations: mergedTranslations } : {}),
          };
        }),
      }).catch(() => {});

      if (Platform.OS === 'web') {
        printHtmlOnWeb(html);
        return;
      }

      await Print.printAsync({ html });
    } catch (error) {
      console.error('Unable to create question PDF:', error);
      Alert.alert('Could not create PDF', 'Please try again in a moment.');
    }
  }

  function openInNewTab() {
    if (!paperQuestions.length || typeof window === 'undefined') return;
    try {
      const html = getGeneratedHtml();
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank');
    } catch (error) {
      console.error('Unable to open in new tab:', error);
    }
  }

  const isCompactMobile = windowWidth < 600;
  const previewSideLogoSize = isCompactMobile
    ? Math.min(logoSize, Math.max(44, Math.round(windowWidth * 0.22)))
    : logoSize;
  const topPad = insets.top + (Platform.OS === 'web' ? 24 : 0);
  const canExport = paperQuestions.length > 0 && (questionSource === 'generated' || !isLoadingQuestions);

  const renderQuestionColumnGroup = (
    items: PaperQuestion[],
    startIndex: number,
    isCustomReview?: boolean,
    sectionId?: string,
  ) => {
    if (columnLayout === 'double' && !isBilingualPdf && !isCompactMobile && items.length > 1) {
      const mid = Math.ceil(items.length / 2);
      const leftItems = items.slice(0, mid);
      const rightItems = items.slice(mid);
      return (
        <View style={styles.previewTwoColWrap}>
          <View style={styles.previewColHalf}>
            {leftItems.map((q, idx) =>
              renderQuestionPreviewCard(q, startIndex + idx, isCustomReview, sectionId),
            )}
          </View>
          <View style={styles.previewColDivider} />
          <View style={styles.previewColHalf}>
            {rightItems.map((q, idx) =>
              renderQuestionPreviewCard(q, startIndex + mid + idx, isCustomReview, sectionId),
            )}
          </View>
        </View>
      );
    }
    return items.map((q, idx) =>
      renderQuestionPreviewCard(q, startIndex + idx, isCustomReview, sectionId),
    );
  };

  return (
    <View style={styles.root}>
      <View style={[styles.header, { paddingTop: topPad + (isWideScreen ? 8 : 12) }, isWideScreen && styles.headerWide]}>
        <View style={styles.headerLeftGroup}>
          <Pressable
            onPress={() => {
              if (router.canGoBack()) router.back();
              else router.replace({ pathname: '/chapters', params: { subjectId, subjectName } });
            }}
            style={styles.backButton}
            accessibilityLabel="Go back"
          >
            <Ionicons name="arrow-back" size={20} color="#3D2D27" />
          </Pressable>
          <View style={styles.headerCopy}>
            <Text style={styles.title} numberOfLines={1}>
              {audienceMode === 'student' ? 'Student Study PDF' : 'Question Paper Builder'}
            </Text>
            <Text style={styles.subtitle} numberOfLines={2}>
              {subjectName} · {paperQuestions.length} selected{audienceMode === 'teacher' ? ` · ${totalMarks} marks` : ''}
            </Text>
          </View>
        </View>
        <View style={[styles.headerActionsRow, isCompactMobile && styles.headerActionsRowMobile]}>
          {audienceMode === 'teacher' && (
            <Pressable
              style={[styles.headerSlideButton, !canExport && styles.headerPreviewButtonDisabled]}
              onPress={() => {
                if (!paperQuestions.length) return;
                const resolvedQuestions = paperQuestions.map((q) => ({
                  ...q,
                  question: editedQuestionByKey[q._key] ?? q.question,
                  options: editedOptionsByKey[q._key] ?? q.options,
                  answer: editedAnswerByKey[q._key] ?? q.answer,
                  explanation: editedExplanationByKey[q._key] ?? q.explanation ?? q.solution,
                }));
                const slideSessionId = saveQuestions(resolvedQuestions as any);
                router.push({
                  pathname: '/classroom-slides' as any,
                  params: {
                    sessionId: slideSessionId,
                    title: paperTitle.trim() || `${paperSubject} Exam Paper`,
                    subject: paperSubject.trim() || subjectName,
                  },
                });
              }}
              disabled={!canExport}
              accessibilityLabel="Launch Smartboard slide deck"
            >
              <Ionicons name="tv-outline" size={15} color={canExport ? '#7653A4' : '#A8988C'} />
              <Text style={[styles.headerSlideButtonText, !canExport && styles.headerPreviewButtonTextDisabled]}>Slides</Text>
            </Pressable>
          )}
          {Platform.OS === 'web' && (
            <Pressable
              style={[styles.headerPreviewButton, !canExport && styles.headerPreviewButtonDisabled]}
              onPress={openInNewTab}
              disabled={!canExport}
              accessibilityLabel="Open question paper in new tab"
            >
              <Ionicons name="open-outline" size={15} color={canExport ? '#76645B' : '#A8988C'} />
              <Text style={[styles.headerPreviewButtonText, !canExport && styles.headerPreviewButtonTextDisabled]}>Preview</Text>
            </Pressable>
          )}
          <Pressable
            style={[styles.headerExportButton, !canExport && styles.headerExportButtonDisabled]}
            onPress={createPdf}
            disabled={!canExport}
            accessibilityLabel="Print or save as PDF"
          >
            <Ionicons name="print-outline" size={16} color={canExport ? '#FFF' : '#A8988C'} />
            <Text style={[styles.headerExportButtonText, !canExport && styles.headerExportButtonTextDisabled]}>Export PDF</Text>
          </Pressable>
        </View>
      </View>

      {/* ── MOBILE TAB BAR (Only on mobile / compact screens) ── */}
      {!isWideScreen && (
        <View style={styles.mobileTabBar}>
          <Pressable
            style={[styles.mobileTabBtn, activeTab === 'setup' && styles.mobileTabBtnActive]}
            onPress={() => setActiveTab('setup')}
          >
            <Ionicons name="options-outline" size={16} color={activeTab === 'setup' ? '#C85C3E' : '#76645B'} />
            <Text style={[styles.mobileTabBtnText, activeTab === 'setup' && styles.mobileTabBtnTextActive]}>
              Setup & Design
            </Text>
          </Pressable>
          <Pressable
            style={[styles.mobileTabBtn, activeTab === 'preview' && styles.mobileTabBtnActive]}
            onPress={() => setActiveTab('preview')}
          >
            <Ionicons name="document-text-outline" size={16} color={activeTab === 'preview' ? '#C85C3E' : '#76645B'} />
            <Text style={[styles.mobileTabBtnText, activeTab === 'preview' && styles.mobileTabBtnTextActive]}>
              Paper Preview ({paperQuestions.length})
            </Text>
          </Pressable>
        </View>
      )}

      <View style={isWideScreen ? styles.splitDesktopContainer : styles.mobileBodyContainer}>
        {/* ══════════════════════════════════════════════════════
            SETUP & DESIGN COLUMN (Always visible on desktop, tab-controlled on mobile)
        ══════════════════════════════════════════════════════ */}
        {(isWideScreen || activeTab === 'setup') && (
          <ScrollView
            style={[styles.builderColumn, isWideScreen ? styles.setupColumn : { flex: 1 }]}
            contentContainerStyle={isWideScreen ? styles.splitColumnContent : styles.content}
            showsVerticalScrollIndicator={isWideScreen}
            keyboardShouldPersistTaps="handled"
          >
              {/* Audience Mode Switcher: Student Study PDF vs Teacher Exam Paper */}
              <View style={styles.audienceCard}>
                <View style={styles.audiencePillRow}>
                  <Pressable
                    style={[styles.audiencePill, audienceMode === 'student' && styles.audiencePillActive]}
                    onPress={() => {
                      setAudienceMode('student');
                      setEnableSections(false);
                      if (answerKeyMode === 'none') setAnswerKeyMode('solutions_end');
                    }}
                  >
                    <Ionicons name="school-outline" size={16} color={audienceMode === 'student' ? '#FFF' : '#76645B'} />
                    <Text style={[styles.audiencePillText, audienceMode === 'student' && styles.audiencePillTextActive]}>
                      Student Study PDF
                    </Text>
                  </Pressable>
                  <Pressable
                    style={[styles.audiencePill, audienceMode === 'teacher' && styles.audiencePillActive]}
                    onPress={() => setAudienceMode('teacher')}
                  >
                    <Ionicons name="briefcase-outline" size={16} color={audienceMode === 'teacher' ? '#FFF' : '#76645B'} />
                    <Text style={[styles.audiencePillText, audienceMode === 'teacher' && styles.audiencePillTextActive]}>
                      Teacher Exam Paper
                    </Text>
                  </Pressable>
                </View>

                {audienceMode === 'student' && (
                  <View style={styles.studentQuickBar}>
                    <Text style={styles.studentQuickLabel}>Quick Student Presets:</Text>
                    <View style={styles.chipRow}>
                      <Pressable
                        style={[styles.subsectionChip, answerKeyMode === 'key_end' && styles.subsectionChipActive]}
                        onPress={() => { setAnswerKeyMode('key_end'); setColumnLayout('double'); }}
                      >
                        <Text style={[styles.subsectionChipText, answerKeyMode === 'key_end' && styles.subsectionChipTextActive]}>
                          Practice + Answer Key
                        </Text>
                      </Pressable>
                      <Pressable
                        style={[styles.subsectionChip, answerKeyMode === 'inline' && styles.subsectionChipActive]}
                        onPress={() => { setAnswerKeyMode('inline'); setColumnLayout('single'); }}
                      >
                        <Text style={[styles.subsectionChipText, answerKeyMode === 'inline' && styles.subsectionChipTextActive]}>
                          Revision Notes (With Solutions)
                        </Text>
                      </Pressable>
                      {savedQuestions.length > 0 && (
                        <Pressable
                          style={styles.subsectionChip}
                          onPress={() => loadStudentCollection('saved')}
                        >
                          <Text style={styles.subsectionChipText}>My Saved ({savedQuestions.length})</Text>
                        </Pressable>
                      )}
                      {mistakeQuestions.length > 0 && (
                        <Pressable
                          style={styles.subsectionChip}
                          onPress={() => loadStudentCollection('mistakes')}
                        >
                          <Text style={styles.subsectionChipText}>My Mistakes ({mistakeQuestions.length})</Text>
                        </Pressable>
                      )}
                    </View>
                  </View>
                )}
              </View>

              {/* Card 1: Question Pool & Chapter Selection */}
              <View style={styles.controlCard}>
                <View style={styles.cardHeaderRow}>
                  <Ionicons name="library" size={18} color="#C85C3E" />
                  <Text style={styles.sectionTitle}>1. Question Selection</Text>
                </View>

                {/* Language selector (supports 1 or 2 languages) */}
                <View style={{ marginBottom: 14 }}>
                  <Text style={styles.fieldLabel}>
                    Question Language {availableLanguages.length > 1 ? '(Select 1 or 2 for Side-by-Side)' : ''}
                  </Text>
                  <View style={[styles.chipRow, { flexWrap: 'wrap', gap: 8, marginTop: 6 }]}>
                    {availableLanguages.map((lang) => {
                      const isSelected = selectedLanguages.includes(lang.code);
                      return (
                        <Pressable
                          key={lang.code}
                          style={[
                            styles.subsectionChip,
                            isSelected && styles.subsectionChipActive,
                            { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12 },
                          ]}
                          onPress={() => {
                            setSelectedLanguages((prev) => {
                              let next: string[];
                              if (prev.includes(lang.code)) {
                                if (prev.length <= 1) return prev;
                                next = prev.filter((c) => c !== lang.code);
                              } else if (prev.length >= 2) {
                                next = [prev[1]!, lang.code];
                              } else {
                                next = [...prev, lang.code];
                              }
                              if (next.length === 2) setColumnLayout('double');
                              return next;
                            });
                            if (lang.code !== 'en' && questionSource === 'generated') {
                              setQuestionSource('bank');
                            }
                            if (hasLoadedBank) setBankFiltersDirty(true);
                          }}
                          accessibilityLabel={`Toggle ${lang.name} questions`}
                        >
                          <Text style={[
                            styles.subsectionChipText,
                            isSelected && styles.subsectionChipTextActive,
                            { fontWeight: isSelected ? '700' : '500' },
                          ]}>
                            {lang.native}
                          </Text>
                          <Text style={[
                            { fontSize: 10, color: isSelected ? '#C85C3E' : '#A8988C' },
                          ]}>
                            {lang.name}
                          </Text>
                        </Pressable>
                      );
                    })}
                    {availableLanguages.length === 2 && (
                      <Pressable
                        style={[
                          styles.subsectionChip,
                          selectedLanguages.length === 2 && styles.subsectionChipActive,
                          { paddingHorizontal: 12 },
                        ]}
                        onPress={() => {
                          setSelectedLanguages(availableLanguages.map((l) => l.code));
                          setColumnLayout('double');
                          if (hasLoadedBank) setBankFiltersDirty(true);
                        }}
                      >
                        <Text style={[
                          styles.subsectionChipText,
                          selectedLanguages.length === 2 && styles.subsectionChipTextActive,
                          { fontWeight: '700' },
                        ]}>
                          Both (2)
                        </Text>
                      </Pressable>
                    )}
                  </View>
                  {translatingBilingual && (
                    <Text style={[styles.helperText, { color: '#C85C3E', marginTop: 4 }]}>
                      Preparing 2nd language translations…
                    </Text>
                  )}
                </View>

                <Text style={styles.fieldLabel}>Paper Generation Mode</Text>
                <View style={styles.modeGrid}>
                  {MODES.map((item) => (
                    <Pressable
                      key={item.value}
                      style={[styles.modeCard, mode === item.value && styles.modeCardSelected]}
                      onPress={() => setMode(item.value)}
                    >
                      <Ionicons name={item.icon} size={16} color={mode === item.value ? '#C85C3E' : '#8B786D'} />
                      <Text style={[styles.modeText, mode === item.value && styles.modeTextSelected]}>{item.label}</Text>
                    </Pressable>
                  ))}
                </View>

                {/* Subject selection */}
                <View style={styles.sectionHeader}>
                  <Text style={styles.fieldLabel}>Subjects</Text>
                  <Pressable onPress={() => {
                    const allIds = availableSubjects.map(getId);
                    const clearing = selectedSubjectIds.length === allIds.length && allIds.length > 0;
                    const nextIds = clearing ? [] : allIds;
                    setSelectedSubjectIds(nextIds);
                    if (clearing) {
                      setSelectedChapterKeys([]);
                      setSelectedTopicIdsByChapter({});
                    }
                    if (hasLoadedBank) setBankFiltersDirty(true);
                  }}>
                    <Text style={styles.linkText}>
                      {selectedSubjectIds.length === availableSubjects.length && availableSubjects.length > 0 ? 'Clear all' : 'Select all'}
                    </Text>
                  </Pressable>
                </View>
                {availableSubjects.length ? (
                  <View style={styles.subjectGridWrap}>
                    {availableSubjects.map((subject: Subject) => {
                      const sId = getId(subject);
                      const selected = selectedSubjectIds.includes(sId);
                      return (
                        <Pressable
                          key={`sub-${sId}`}
                          style={[styles.subjectGridCell, selected && styles.organizedListRowSelected]}
                          onPress={() => toggleSubject(subject)}
                        >
                          <Ionicons name={selected ? 'checkmark-circle' : 'ellipse-outline'} size={16} color={selected ? '#C85C3E' : '#B7A69A'} />
                          <Text style={[styles.organizedRowText, selected && styles.organizedRowTextSelected]} numberOfLines={2}>{subject.name}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ) : (
                  <Text style={styles.message}>No subjects available for this class.</Text>
                )}

                {/* Chapter selection (collapsed by default like Topics until user expands) */}
                {selectedSubjects.length === 0 ? (
                  <>
                    <View style={styles.sectionHeader}>
                      <Text style={styles.fieldLabel}>Chapters</Text>
                    </View>
                    <Text style={styles.helperText}>Select a subject above to browse its chapters.</Text>
                  </>
                ) : isLoadingChapters ? (
                  <>
                    <View style={styles.sectionHeader}>
                      <Text style={styles.fieldLabel}>Chapters</Text>
                    </View>
                    <ActivityIndicator color="#C85C3E" style={styles.loader} />
                  </>
                ) : hasChapterError ? (
                  <>
                    <View style={styles.sectionHeader}>
                      <Text style={styles.fieldLabel}>Chapters</Text>
                    </View>
                    <Text style={styles.message}>Couldn’t load chapters. Check your connection.</Text>
                  </>
                ) : availableChapters.length ? (
                  <View style={{ marginTop: 14 }}>
                    <Pressable
                      onPress={() => setShowChaptersList((prev) => !prev)}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        paddingHorizontal: 12,
                        paddingVertical: 10,
                        borderRadius: 12,
                        borderWidth: 1,
                        borderColor: showChaptersList || selectedChapterKeys.length > 0 ? '#DDA18D' : '#E9DED4',
                        backgroundColor: showChaptersList || selectedChapterKeys.length > 0 ? '#FFF7F2' : '#FAF5F0',
                        gap: 8,
                      }}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
                        <Ionicons
                          name="layers-outline"
                          size={15}
                          color={showChaptersList || selectedChapterKeys.length > 0 ? '#C85C3E' : '#76645B'}
                        />
                        <View style={{ flex: 1 }}>
                          <Text style={[styles.fieldLabel, { marginTop: 0 }]}>
                            Chapters · {selectedChapterKeys.length}/{availableChapters.length} selected
                          </Text>
                          <Text style={[styles.helperText, { marginTop: 1 }]}>
                            {showChaptersList
                              ? 'Tap a chapter below to include or exclude it'
                              : selectedChapterKeys.length > 0
                                ? 'Tap to drop down and edit selected chapters'
                                : 'Tap to drop down chapters'}
                          </Text>
                        </View>
                      </View>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                        <Pressable
                          onPress={(e) => {
                            e?.stopPropagation?.();
                            const allKeys = availableChapters.map((c) => c._key);
                            const clearing = selectedChapterKeys.length === allKeys.length;
                            setSelectedChapterKeys(clearing ? [] : allKeys);
                            if (clearing) setSelectedTopicIdsByChapter({});
                            if (hasLoadedBank) setBankFiltersDirty(true);
                          }}
                        >
                          <Text style={styles.linkText}>
                            {selectedChapterKeys.length === availableChapters.length ? 'Clear all' : 'Select all'}
                          </Text>
                        </Pressable>
                        <Ionicons
                          name={showChaptersList ? 'chevron-up' : 'chevron-down'}
                          size={16}
                          color="#C85C3E"
                        />
                      </View>
                    </Pressable>

                    {showChaptersList && (
                      <View style={styles.organizedListStack}>
                        {availableChapters.map((chapter: PaperChapter, chIdx: number) => {
                          const selected = selectedChapterKeys.includes(chapter._key);
                          return (
                            <Pressable
                              key={chapter._key}
                              style={[styles.organizedListRow, selected && styles.organizedListRowSelected]}
                              onPress={() => toggleChapter(chapter)}
                            >
                              <View style={[styles.organizedIndexBadge, selected && styles.organizedIndexBadgeSelected]}>
                                <Text style={[styles.organizedIndexText, selected && styles.organizedIndexTextSelected]}>
                                  {chIdx + 1}
                                </Text>
                              </View>
                              <Text style={[styles.organizedRowText, selected && styles.organizedRowTextSelected]}>
                                {chapter.name}
                              </Text>
                              <Ionicons name={selected ? 'checkmark-circle' : 'ellipse-outline'} size={18} color={selected ? '#C85C3E' : '#C5B5A8'} />
                            </Pressable>
                          );
                        })}
                      </View>
                    )}
                  </View>
                ) : (
                  <>
                    <View style={styles.sectionHeader}>
                      <Text style={styles.fieldLabel}>Chapters</Text>
                    </View>
                    <Text style={styles.message}>No chapters available for this subject.</Text>
                  </>
                )}

                {/* Topic selection (optional, collapsed by default until user expands) */}
                {selectedChapters.length > 0 && (() => {
                  const totalFilteredTopics = Object.values(selectedTopicIdsByChapter).reduce(
                    (sum, ids) => sum + (Array.isArray(ids) ? ids.length : 0),
                    0,
                  );
                  return (
                    <View style={{ marginTop: 14 }}>
                      <Pressable
                        onPress={() => {
                          setShowTopicsFilter((prev) => {
                            const next = !prev;
                            if (next && selectedChapters.length === 1 && selectedChapters[0]) {
                              setExpandedTopicChapters((cur) =>
                                cur.includes(selectedChapters[0]!._key) ? cur : [...cur, selectedChapters[0]!._key],
                              );
                            }
                            return next;
                          });
                        }}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          paddingHorizontal: 12,
                          paddingVertical: 10,
                          borderRadius: 12,
                          borderWidth: 1,
                          borderColor: showTopicsFilter || totalFilteredTopics > 0 ? '#DDA18D' : '#E9DED4',
                          backgroundColor: showTopicsFilter || totalFilteredTopics > 0 ? '#FFF7F2' : '#FAF5F0',
                          gap: 8,
                        }}
                      >
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
                          <Ionicons
                            name="filter-outline"
                            size={15}
                            color={showTopicsFilter || totalFilteredTopics > 0 ? '#C85C3E' : '#76645B'}
                          />
                          <View style={{ flex: 1 }}>
                            <Text style={[styles.fieldLabel, { marginTop: 0 }]}>
                              Filter by Topics (Optional)
                              {totalFilteredTopics > 0 ? ` · ${totalFilteredTopics} selected` : ''}
                            </Text>
                            <Text style={[styles.helperText, { marginTop: 1 }]}>
                              {totalFilteredTopics > 0
                                ? 'Only selected topics will be included'
                                : 'Tap to drop down topics (all topics included by default)'}
                            </Text>
                          </View>
                        </View>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                          {totalFilteredTopics > 0 && (
                            <Pressable
                              onPress={(e) => {
                                e?.stopPropagation?.();
                                setSelectedTopicIdsByChapter({});
                                if (hasLoadedBank) setBankFiltersDirty(true);
                              }}
                            >
                              <Text style={styles.linkText}>Clear</Text>
                            </Pressable>
                          )}
                          <Ionicons
                            name={showTopicsFilter ? 'chevron-up' : 'chevron-down'}
                            size={16}
                            color="#C85C3E"
                          />
                        </View>
                      </Pressable>

                      {showTopicsFilter && (
                        <View style={{ marginTop: 8 }}>
                          {selectedChapters.map((chapter, cIdx) => {
                            const query = topicQueries[cIdx];
                            const chTopics = topicsByChapter[cIdx] ?? [];
                            const chTopicIds = chTopics.map(getId);
                            const selectedForCh = selectedTopicIdsByChapter[chapter._key] ?? [];
                            const allTopicsSelected =
                              chTopicIds.length > 0 && chTopicIds.every((id) => selectedForCh.includes(id));
                            const isChExpanded =
                              expandedTopicChapters.includes(chapter._key) || selectedForCh.length > 0;

                            return (
                              <View key={`topics-${chapter._key}`} style={styles.topicGroupBox}>
                                <Pressable
                                  style={styles.topicGroupHeader}
                                  onPress={() =>
                                    setExpandedTopicChapters((prev) =>
                                      prev.includes(chapter._key)
                                        ? prev.filter((k) => k !== chapter._key)
                                        : [...prev, chapter._key],
                                    )
                                  }
                                >
                                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 }}>
                                    <Ionicons
                                      name={isChExpanded ? 'chevron-down' : 'chevron-forward'}
                                      size={14}
                                      color="#76645B"
                                    />
                                    <Text style={styles.topicGroupTitle} numberOfLines={1}>
                                      {chapter.name}
                                    </Text>
                                    {selectedForCh.length > 0 && (
                                      <Text style={{ fontSize: 10, fontWeight: '700', color: '#C85C3E' }}>
                                        ({selectedForCh.length})
                                      </Text>
                                    )}
                                  </View>
                                  {isChExpanded && chTopics.length > 0 && (
                                    <Pressable
                                      onPress={(e) => {
                                        e?.stopPropagation?.();
                                        toggleAllTopics(chapter._key, chTopicIds);
                                      }}
                                    >
                                      <Text style={styles.linkText}>
                                        {allTopicsSelected ? 'Clear' : 'Select all'}
                                      </Text>
                                    </Pressable>
                                  )}
                                </Pressable>

                                {isChExpanded && (
                                  query?.isLoading ? (
                                    <ActivityIndicator color="#C85C3E" style={{ marginVertical: 8 }} />
                                  ) : chTopics.length === 0 ? (
                                    <Text style={styles.helperText}>No topics found in this chapter.</Text>
                                  ) : (
                                    <View style={styles.organizedListStack}>
                                      {chTopics.map((topic, tIdx) => {
                                        const tId = getId(topic);
                                        const selected = selectedForCh.includes(tId);
                                        return (
                                          <Pressable
                                            key={topic._key}
                                            style={[styles.organizedListRowCompact, selected && styles.organizedListRowSelected]}
                                            onPress={() => toggleTopic(chapter._key, tId)}
                                          >
                                            <View style={[styles.organizedIndexBadge, selected && styles.organizedIndexBadgeSelected]}>
                                              <Text style={[styles.organizedIndexText, selected && styles.organizedIndexTextSelected]}>
                                                {tIdx + 1}
                                              </Text>
                                            </View>
                                            <Text style={[styles.organizedRowText, selected && styles.organizedRowTextSelected]}>
                                              {topic.name}
                                            </Text>
                                            <Ionicons
                                              name={selected ? 'checkmark-circle' : 'ellipse-outline'}
                                              size={17}
                                              color={selected ? '#C85C3E' : '#C5B5A8'}
                                            />
                                          </Pressable>
                                        );
                                      })}
                                    </View>
                                  )
                                )}
                              </View>
                            );
                          })}
                        </View>
                      )}
                    </View>
                  );
                })()}

                {/* Difficulty filter */}
                <View style={{ marginTop: 14 }}>
                  <Text style={styles.fieldLabel}>Difficulty Filter</Text>
                  <View style={styles.chipRow}>
                    {DIFFICULTIES.map((difficulty) => {
                      const selected = selectedDifficulties.includes(difficulty.value);
                      return (
                        <Pressable
                          key={difficulty.value}
                          style={[styles.difficultyChip, selected && { borderColor: difficulty.color, backgroundColor: `${difficulty.color}15` }]}
                          onPress={() => toggleDifficulty(difficulty.value)}
                        >
                          <Ionicons name={selected ? 'checkmark-circle' : 'ellipse-outline'} size={14} color={selected ? difficulty.color : '#B7A69A'} />
                          <Text style={[styles.difficultyText, selected && { color: difficulty.color, fontWeight: '800' }]}>{difficulty.label}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                {/* Skip Seen Questions toggle */}
                {questionSource !== 'generated' && (
                  <View style={[styles.switchRow, { marginTop: 12 }]}>
                    <View style={styles.switchCopy}>
                      <Text style={styles.switchTitle}>Unseen Questions Only</Text>
                      <Text style={styles.helperText}>
                        {unseenOnly
                          ? 'Skips questions you already used before (turn off to include all)'
                          : 'Showing all questions including previously seen ones'}
                      </Text>
                    </View>
                    <Switch
                      value={unseenOnly}
                      onValueChange={(val) => {
                        setUnseenOnly(val);
                        if (hasLoadedBank) setBankFiltersDirty(true);
                      }}
                      trackColor={{ false: '#D9CEC5', true: '#DDA18D' }}
                      thumbColor={unseenOnly ? '#C85C3E' : '#FFF'}
                    />
                  </View>
                )}

                {/* Number of Questions + Load Action OR Quality Cards Picker */}
                {mode === 'quality_cards' ? (
                  <View style={{ marginTop: 14 }}>
                    <View style={styles.inlineControl}>
                      <View style={{ flex: 1, paddingRight: 8 }}>
                        <Text style={styles.fieldLabel}>Questions needed per card / topic (1–20)</Text>
                        <Text style={styles.helperText}>
                          Creates up to 10 quality-ranked cards ({Math.min(Math.max(1, Number.parseInt(qualityPerCardCount, 10) || 5), 20)} Qs per card). Card 1 has the highest score; pick any question across cards.
                        </Text>
                      </View>
                      <TextInput
                        style={styles.numberInput}
                        value={qualityPerCardCount}
                        onChangeText={(value) => setQualityPerCardCount(value.replace(/[^0-9]/g, '').slice(0, 2))}
                        keyboardType="number-pad"
                        placeholder="5"
                      />
                    </View>

                    <Pressable
                      style={[
                        styles.loadQuestionsBtn,
                        (isLoadingQualityCards || (!selectedSubjects.length && !selectedChapters.length)) && styles.loadQuestionsBtnDisabled,
                      ]}
                      disabled={isLoadingQualityCards || (!selectedSubjects.length && !selectedChapters.length)}
                      onPress={() => loadQualityCardsDeck(false)}
                    >
                      {isLoadingQualityCards ? (
                        <ActivityIndicator size="small" color="#FFF" />
                      ) : (
                        <Ionicons name="albums-outline" size={16} color="#FFF" />
                      )}
                      <Text style={styles.loadQuestionsBtnText}>
                        {isLoadingQualityCards
                          ? 'Ranking Top Questions into 10 Cards…'
                          : `Generate 10 Quality Cards (${Math.min(Math.max(1, Number.parseInt(qualityPerCardCount, 10) || 5), 20)} Qs each)`}
                      </Text>
                    </Pressable>

                    {qualityCardsError ? (
                      <View style={{ marginTop: 6, gap: 6 }}>
                        <Text style={styles.errorText}>{qualityCardsError}</Text>
                        {qualityCardsError.toLowerCase().includes('unseen') && (
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                            <Pressable
                              style={styles.quickOrganizeBtn}
                              onPress={() => {
                                setUnseenOnly(false);
                                loadQualityCardsDeck(true);
                              }}
                            >
                              <Ionicons name="eye-outline" size={13} color="#A84932" />
                              <Text style={styles.quickOrganizeText}>Include Seen & Reload</Text>
                            </Pressable>
                            <Pressable
                              style={styles.quickOrganizeBtn}
                              disabled={isResettingSeen}
                              onPress={() => handleResetSeenAndReload('quality_cards')}
                            >
                              <Ionicons name="refresh-outline" size={13} color="#A84932" />
                              <Text style={styles.quickOrganizeText}>
                                {isResettingSeen ? 'Resetting…' : 'Reset Topic Seen History'}
                              </Text>
                            </Pressable>
                          </View>
                        )}
                      </View>
                    ) : null}

                    {qualityCards.length > 0 && (
                      <View style={styles.qualityDeckBox}>
                        <View style={styles.qualityDeckTopBar}>
                          <View style={{ flex: 1 }}>
                            <Text style={styles.qualityDeckTitle}>
                              {qualityCards.length} Ranked Cards ({qualityTotalAvailable} matching)
                            </Text>
                            <Text style={styles.helperText}>
                              Picked: <Text style={{ fontWeight: '800', color: '#C85C3E' }}>{selectedQualityIds.length}</Text> / {Math.min(Math.max(1, Number.parseInt(qualityPerCardCount, 10) || 5), 20)} needed · Quota is only used when added
                            </Text>
                          </View>
                          {selectedQualityIds.length > 0 && (
                            <Pressable onPress={() => setSelectedQualityIds([])}>
                              <Text style={styles.linkText}>Clear</Text>
                            </Pressable>
                          )}
                        </View>

                        <Pressable
                          style={[
                            styles.commitSelectedBtn,
                            (selectedQualityIds.length === 0 || isCommittingQuality) && styles.loadQuestionsBtnDisabled,
                          ]}
                          disabled={selectedQualityIds.length === 0 || isCommittingQuality}
                          onPress={commitQualitySelections}
                        >
                          {isCommittingQuality ? (
                            <ActivityIndicator size="small" color="#FFF" />
                          ) : (
                            <Ionicons name="checkmark-done-circle-outline" size={17} color="#FFF" />
                          )}
                          <Text style={styles.commitSelectedBtnText}>
                            {isCommittingQuality
                              ? 'Adding to Paper…'
                              : selectedQualityIds.length > 0
                                ? `Add ${selectedQualityIds.length} Selected to Paper`
                                : 'Select Questions from Any Card Below'}
                          </Text>
                        </Pressable>

                        {qualityCards.map((card) => {
                          const isExpanded = expandedQualityCard === card.cardIndex;
                          const pickedInCard = card.questions.filter((q) =>
                            selectedQualityIds.includes(String(q.id ?? '')),
                          ).length;
                          const allCardPicked =
                            card.questions.length > 0 && pickedInCard === card.questions.length;

                          return (
                            <View
                              key={`qcard-${card.cardIndex}`}
                              style={[
                                styles.qualityTierCard,
                                pickedInCard > 0 && styles.qualityTierCardHasPicks,
                              ]}
                            >
                              <Pressable
                                style={styles.qualityTierHeader}
                                onPress={() =>
                                  setExpandedQualityCard(isExpanded ? null : card.cardIndex)
                                }
                              >
                                <View style={styles.qualityTierBadge}>
                                  <Text style={styles.qualityTierBadgeText}>#{card.cardIndex}</Text>
                                </View>
                                <View style={{ flex: 1 }}>
                                  <Text style={styles.qualityTierLabel} numberOfLines={1}>
                                    {card.label}
                                  </Text>
                                  <Text style={styles.qualityTierMeta}>
                                    Score ★ {card.minScore === card.maxScore ? card.avgScore : `${card.minScore}–${card.maxScore}`} · {card.questions.length} Qs{pickedInCard > 0 ? ` · ${pickedInCard} picked` : ''}
                                  </Text>
                                </View>
                                <Pressable
                                  style={[
                                    styles.qualitySelectCardBtn,
                                    allCardPicked && styles.qualitySelectCardBtnActive,
                                  ]}
                                  onPress={() => toggleEntireQualityCard(card)}
                                >
                                  <Text
                                    style={[
                                      styles.qualitySelectCardBtnText,
                                      allCardPicked && { color: '#FFF' },
                                    ]}
                                  >
                                    {allCardPicked ? 'All Picked' : `Pick All ${card.questions.length}`}
                                  </Text>
                                </Pressable>
                                <Ionicons
                                  name={isExpanded ? 'chevron-up' : 'chevron-down'}
                                  size={16}
                                  color="#76645B"
                                />
                              </Pressable>

                              {isExpanded && (
                                <View style={styles.qualityTierBody}>
                                  {card.questions.map((q, qIdx) => {
                                    const qIdStr = String(q.id ?? '');
                                    const isPicked = selectedQualityIds.includes(qIdStr);
                                    const rankVal = Number((q as any).qualityRank ?? (q as any).qualityScore ?? card.avgScore);
                                    const opts = Array.isArray(q.options) ? q.options.slice(0, 4) : [];

                                    return (
                                      <Pressable
                                        key={`qcard-item-${card.cardIndex}-${qIdStr}-${qIdx}`}
                                        style={[
                                          styles.qualityQuestionRow,
                                          isPicked && styles.qualityQuestionRowSelected,
                                        ]}
                                        onPress={() => toggleQualityQuestion(qIdStr)}
                                      >
                                        <View style={{ flex: 1 }}>
                                          <View style={styles.qualityQuestionMetaRow}>
                                            <View style={styles.qualityScorePill}>
                                              <Ionicons name="star" size={10} color="#B4690E" />
                                              <Text style={styles.qualityScorePillText}>
                                                {rankVal.toFixed(1)}
                                              </Text>
                                            </View>
                                            <Text style={styles.qualityDiffTag}>
                                              {String(q.difficulty || 'medium').toUpperCase()}
                                            </Text>
                                            {q.diagram || q.textDiagram ? (
                                              <Text style={styles.qualityDiagramTag}>Diagram</Text>
                                            ) : null}
                                            {(q as any).questionCode ? (
                                              <Text style={styles.qualityCodeTag}>
                                                #{String((q as any).questionCode).slice(-6)}
                                              </Text>
                                            ) : null}
                                          </View>

                                          <View style={{ pointerEvents: 'none' }}>
                                            <MathText text={q.question} style={styles.qualityQuestionText} />
                                          </View>

                                          {opts.length > 0 && (
                                            <View style={styles.qualityOptionsGrid}>
                                              {opts.map((o, oIdx) => (
                                                <View key={`opt-${qIdStr}-${oIdx}`} style={styles.qualityOptionChip}>
                                                  <Text style={styles.qualityOptionLetter}>({String.fromCharCode(65 + oIdx)})</Text>
                                                  <View style={{ flex: 1 }}>
                                                    <MathText text={cleanOptionText(o)} style={styles.qualityOptionsPreview} />
                                                  </View>
                                                </View>
                                              ))}
                                            </View>
                                          )}
                                        </View>

                                        <View
                                          style={[
                                            styles.partAssignBadge,
                                            isPicked ? styles.partAssignBadgeActive : null,
                                          ]}
                                        >
                                          <Ionicons
                                            name={isPicked ? 'checkmark-circle' : 'add-circle-outline'}
                                            size={15}
                                            color={isPicked ? '#FFFFFF' : '#C85C3E'}
                                          />
                                          <Text
                                            style={[
                                              styles.partAssignBadgeText,
                                              isPicked ? { color: '#FFFFFF' } : null,
                                            ]}
                                          >
                                            {isPicked ? 'Picked' : 'Pick'}
                                          </Text>
                                        </View>
                                      </Pressable>
                                    );
                                  })}
                                </View>
                              )}
                            </View>
                          );
                        })}
                      </View>
                    )}
                  </View>
                ) : (
                  <View style={{ marginTop: 14 }}>
                    <View style={styles.inlineControl}>
                      <Text style={styles.fieldLabel}>Number of Questions (1–100)</Text>
                      <TextInput
                        style={styles.numberInput}
                        value={questionCount}
                        onChangeText={(value) => {
                          setQuestionCount(value.replace(/[^0-9]/g, '').slice(0, 3));
                          if (hasLoadedBank) setBankFiltersDirty(true);
                        }}
                        keyboardType="number-pad"
                        placeholder="20"
                      />
                    </View>

                    {questionSource !== 'generated' && (
                      <>
                        <Pressable
                          style={[
                            styles.loadQuestionsBtn,
                            (isLoadingBank || (!selectedSubjects.length && !selectedChapters.length)) && styles.loadQuestionsBtnDisabled,
                          ]}
                          disabled={isLoadingBank || (!selectedSubjects.length && !selectedChapters.length)}
                          onPress={() => loadBankQuestions(false)}
                        >
                          {isLoadingBank ? (
                            <ActivityIndicator size="small" color="#FFF" />
                          ) : (
                            <Ionicons name="download-outline" size={16} color="#FFF" />
                          )}
                          <Text style={styles.loadQuestionsBtnText}>
                            {isLoadingBank
                              ? 'Loading Selected Questions…'
                              : hasLoadedBank
                                ? (() => {
                                    const req = Math.min(Math.max(1, Number.parseInt(questionCount, 10) || 20), 100);
                                    const kept = sectionsActive
                                      ? loadedBankPool.filter((q) => customKeys.includes(q._key) || q._key.startsWith('qpick::')).length
                                      : excludedQuestionKeys.length > 0
                                        ? loadedBankPool.filter((q) => !excludedQuestionKeys.includes(q._key)).length
                                        : loadedBankPool.filter((q) => q._key.startsWith('qpick::')).length;
                                    return kept > 0
                                      ? `Keep ${kept} Selected & Load ${req} More`
                                      : `Reload ${req} Questions`;
                                  })()
                                : `Load ${Math.min(Math.max(1, Number.parseInt(questionCount, 10) || 20), 100)} Questions`}
                          </Text>
                        </Pressable>
                        {loadedBankPool.length > 0 && (
                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 6 }}>
                            <Text style={styles.helperText}>
                              Pool: {loadedBankPool.length} loaded · {paperQuestions.length} in paper
                            </Text>
                            <Pressable
                              onPress={() => {
                                setLoadedBankPool([]);
                                setHasLoadedBank(false);
                                setBankFiltersDirty(false);
                                setExcludedQuestionKeys([]);
                                setSelectedPaperKeys([]);
                                setCustomKeys([]);
                                setActiveSubsectionByQuestion({});
                                setSections((cur) => cur.map((s) => ({ ...s, questionKeys: [], orderKeys: s.questions.map((q) => q._key) })));
                                setBankLoadError('');
                              }}
                            >
                              <Text style={styles.linkText}>Clear Pool</Text>
                            </Pressable>
                          </View>
                        )}
                        {bankFiltersDirty && (
                          <Text style={styles.dirtyHintText}>
                            Filters updated — tap above to load questions for your new selection.
                          </Text>
                        )}
                        {bankLoadError ? (
                          <View style={{ marginTop: 6, gap: 6 }}>
                            <Text style={styles.errorText}>{bankLoadError}</Text>
                            {bankLoadError.toLowerCase().includes('unseen') && (
                              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                <Pressable
                                  style={styles.quickOrganizeBtn}
                                  onPress={() => {
                                    setUnseenOnly(false);
                                    loadBankQuestions(false, true);
                                  }}
                                >
                                  <Ionicons name="eye-outline" size={13} color="#A84932" />
                                  <Text style={styles.quickOrganizeText}>Include Seen & Load</Text>
                                </Pressable>
                                <Pressable
                                  style={styles.quickOrganizeBtn}
                                  disabled={isResettingSeen}
                                  onPress={() => handleResetSeenAndReload('bank')}
                                >
                                  <Ionicons name="refresh-outline" size={13} color="#A84932" />
                                  <Text style={styles.quickOrganizeText}>
                                    {isResettingSeen ? 'Resetting…' : 'Reset Topic Seen History'}
                                  </Text>
                                </Pressable>
                              </View>
                            )}
                          </View>
                        ) : null}
                      </>
                    )}

                    {mode === 'random' && (
                      <Pressable
                        style={styles.secondaryButton}
                        onPress={() => {
                          if (questionSource !== 'generated') {
                            loadBankQuestions(true);
                          } else {
                            setShuffleSeed((seed) => seed + 1);
                          }
                        }}
                      >
                        <Ionicons name="shuffle" size={15} color="#C85C3E" />
                        <Text style={styles.secondaryButtonText}>Shuffle Random Selection</Text>
                      </Pressable>
                    )}
                  </View>
                )}

                {/* Toggle Sections & Subsections (Teacher mode only) */}
                {audienceMode === 'teacher' && mode !== 'custom' && (
                  <View style={[styles.switchRow, { marginTop: 14 }]}>
                    <View style={styles.switchCopy}>
                      <Text style={styles.switchTitle}>Organize into Sections &amp; Subsections</Text>
                      <Text style={styles.helperText}>Group loaded questions into Section A, B… &amp; Parts</Text>
                    </View>
                    <Switch
                      value={enableSections}
                      onValueChange={handleToggleEnableSections}
                      trackColor={{ false: '#D9CEC5', true: '#DDA18D' }}
                      thumbColor={enableSections ? '#C85C3E' : '#FFF'}
                    />
                  </View>
                )}

                {/* Paper Sections & Subsections Editor (Available in Teacher mode) */}
                {audienceMode === 'teacher' && sectionsActive && (
                  <View style={{ marginTop: 16 }}>
                    <View style={styles.sectionHeader}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.sectionTitle}>Paper Sections &amp; Parts</Text>
                        <Text style={styles.helperText}>Organize into sections (Section A, B…) and subsections (Part 1, 2…)</Text>
                      </View>
                      <Pressable style={styles.addSectionButton} onPress={addSection}>
                        <Ionicons name="add" size={16} color="#C85C3E" />
                        <Text style={styles.linkText}>Section</Text>
                      </Pressable>
                    </View>

                    {poolForSectionAssignment.length > 0 && (
                      <View style={styles.quickOrganizeRow}>
                        <Pressable style={styles.quickOrganizeBtn} onPress={putAllInActivePart}>
                          <Ionicons name="layers-outline" size={13} color="#A84932" />
                          <Text style={styles.quickOrganizeText}>All → Active Part</Text>
                        </Pressable>
                        <Pressable style={styles.quickOrganizeBtn} onPress={splitEvenlyAcrossSections}>
                          <Ionicons name="git-branch-outline" size={13} color="#A84932" />
                          <Text style={styles.quickOrganizeText}>Split Across Sections</Text>
                        </Pressable>
                        <Pressable style={styles.quickOrganizeBtn} onPress={groupByChapterIntoSections}>
                          <Ionicons name="book-outline" size={13} color="#A84932" />
                          <Text style={styles.quickOrganizeText}>Auto by Chapter</Text>
                        </Pressable>
                      </View>
                    )}
                    {sections.map((section, sIdx) => (
                      <View key={section.id} style={[styles.sectionEditor, activeSectionId === section.id && styles.sectionEditorActive]}>
                        <View style={styles.sectionEditorHeading}>
                          <Text style={styles.sectionIndex}>{String(sIdx + 1).padStart(2, '0')}</Text>
                          <TextInput
                            style={styles.sectionTitleInput}
                            value={section.title}
                            onChangeText={(title) => setSections((current) => current.map((item) => item.id === section.id ? { ...item, title } : item))}
                            placeholder="Section Title"
                          />
                          <Pressable disabled={sections.length <= 1} onPress={() => removeSection(section.id)}>
                            <Ionicons name="trash-outline" size={16} color={sections.length > 1 ? '#A84932' : '#C9BEB6'} />
                          </Pressable>
                        </View>
                        <View style={styles.chipRow}>
                          {section.subsections.map((subsection) => {
                            const isActive = activeSectionId === section.id && activeSubsection === subsection;
                            return (
                              <Pressable
                                key={`${section.id}:${subsection}`}
                                style={[styles.subsectionChip, isActive && styles.subsectionChipActive]}
                                onPress={() => { setActiveSectionId(section.id); setActiveSubsection(subsection); }}
                              >
                                <Text style={[styles.subsectionChipText, isActive && styles.subsectionChipTextActive]}>{subsection}</Text>
                              </Pressable>
                            );
                          })}
                          <Pressable style={styles.addSubsectionButton} onPress={() => { setActiveSectionId(section.id); addSubsection(section.id); }}>
                            <Ionicons name="add" size={13} color="#C85C3E" />
                            <Text style={styles.addSubsectionText}>Add Part</Text>
                          </Pressable>
                        </View>

                        {/* Active Part Management Box */}
                        {activeSectionId === section.id && (
                          <View style={styles.activePartBox}>
                            <View style={styles.activePartHeaderRow}>
                              <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <Ionicons name="folder-open-outline" size={15} color="#C85C3E" />
                                <TextInput
                                  style={styles.activePartTitleInput}
                                  value={activeSubsection}
                                  onChangeText={(newName) => renameSubsection(section.id, activeSubsection, newName)}
                                  placeholder="Part Name (e.g. Part 1: MCQs)"
                                />
                              </View>
                              {section.subsections.length > 1 && (
                                <Pressable
                                  style={styles.removePartBtn}
                                  onPress={() => removeSubsection(section.id, activeSubsection)}
                                >
                                  <Ionicons name="trash-outline" size={13} color="#A84932" />
                                  <Text style={styles.removePartBtnText}>Remove Part</Text>
                                </Pressable>
                              )}
                            </View>

                            <View style={styles.partStatsRow}>
                              <Text style={styles.partStatsText}>
                                Questions in {activeSubsection}:{' '}
                                <Text style={{ fontWeight: '800', color: '#C85C3E' }}>
                                  {(section.questions.filter((q) => q._subsectionName === activeSubsection).length) +
                                   (section.questionKeys.filter((k) => activeSubsectionByQuestion[k] === activeSubsection).length)}
                                </Text>
                              </Text>
                            </View>

                            {/* Section / Part Question Assign List */}
                            <Text style={[styles.fieldLabel, { marginTop: 10, marginBottom: 4 }]}>
                              Assign Questions to {activeSubsection}
                            </Text>
                            {poolForSectionAssignment.length === 0 ? (
                              <Text style={styles.emptyPartText}>
                                No questions loaded yet. Tap "Load Questions" or "Generate More with AI" below.
                              </Text>
                            ) : (
                              <ScrollView style={styles.partQuestionsScroll} nestedScrollEnabled>
                                {poolForSectionAssignment.map((q) => {
                                  const isAssigned = customKeys.includes(q._key) &&
                                    activeSubsectionByQuestion[q._key] === activeSubsection &&
                                    section.questionKeys.includes(q._key);
                                  const assignedToOther = customKeys.includes(q._key) && !isAssigned;

                                  return (
                                    <Pressable
                                      key={`assign-${q._key}`}
                                      style={[
                                        styles.partQuestionItem,
                                        isAssigned && styles.partQuestionItemActive,
                                      ]}
                                      onPress={() => toggleCustomQuestion(q._key)}
                                    >
                                      <View style={{ flex: 1, pointerEvents: 'none' }}>
                                        <MathText text={q.question} style={styles.partQuestionItemPrompt} />
                                        <Text style={styles.partQuestionItemMeta}>
                                          {q.difficulty?.toUpperCase() || 'MEDIUM'} · {q.options?.length || 4} Options
                                          {assignedToOther ? ' (in another section/part)' : ''}
                                        </Text>
                                      </View>
                                      <View
                                        style={[
                                          styles.partAssignBadge,
                                          isAssigned ? styles.partAssignBadgeActive : null,
                                        ]}
                                      >
                                        <Ionicons
                                          name={isAssigned ? 'checkmark-circle' : 'add-circle-outline'}
                                          size={15}
                                          color={isAssigned ? '#FFFFFF' : '#C85C3E'}
                                        />
                                        <Text
                                          style={[
                                            styles.partAssignBadgeText,
                                            isAssigned ? { color: '#FFFFFF' } : null,
                                          ]}
                                        >
                                          {isAssigned ? 'Added' : 'Add'}
                                        </Text>
                                      </View>
                                    </Pressable>
                                  );
                                })}
                              </ScrollView>
                            )}

                            {/* Write Custom Question for this Part */}
                            <View style={styles.manualInputWrap}>
                              <Text style={[styles.fieldLabel, { marginBottom: 4 }]}>
                                + Write Custom Question for {activeSubsection}
                              </Text>
                              <TextInput
                                style={styles.manualTextInput}
                                value={manualQuestionText}
                                onChangeText={setManualQuestionText}
                                placeholder="Type custom question text here..."
                                multiline
                              />
                              <View style={styles.manualActionRow}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                  <Text style={styles.helperText}>Marks:</Text>
                                  <TextInput
                                    style={styles.manualMarksInput}
                                    value={manualQuestionMarks}
                                    onChangeText={setManualQuestionMarks}
                                    keyboardType="number-pad"
                                  />
                                </View>
                                <Pressable
                                  style={[styles.manualAddBtn, !manualQuestionText.trim() && { opacity: 0.5 }]}
                                  disabled={!manualQuestionText.trim()}
                                  onPress={addManualQuestion}
                                >
                                  <Ionicons name="add" size={14} color="#FFFFFF" />
                                  <Text style={styles.manualAddBtnText}>Add to Part</Text>
                                </Pressable>
                              </View>
                            </View>
                          </View>
                        )}
                      </View>
                    ))}
                  </View>
                )}

                {/* AI Generator Button */}
                <Pressable
                  style={styles.generateButton}
                  disabled={isGenerating || !selectedChapterKeys.length}
                  onPress={generateQuestionPool}
                >
                  {isGenerating ? <ActivityIndicator size="small" color="#C85C3E" /> : <Ionicons name="sparkles" size={15} color="#C85C3E" />}
                  <Text style={styles.generateButtonText}>
                    {isGenerating ? 'Generating Question Pool…' : 'Generate More with AI'}
                  </Text>
                </Pressable>
                {generationError ? <Text style={styles.errorText}>{generationError}</Text> : null}
              </View>

              {/* Card 2: Student Sheet Header (Student Mode) OR Full Paper Header & Branding (Teacher Mode) */}
              {audienceMode === 'student' ? (
                <View style={styles.controlCard}>
                  <View style={styles.cardHeaderRow}>
                    <Ionicons name="document-text-outline" size={18} color="#C85C3E" />
                    <Text style={styles.sectionTitle}>2. Study Sheet Details</Text>
                  </View>
                  <Text style={styles.fieldLabel}>Sheet Title</Text>
                  <TextInput style={styles.textField} value={paperTitle} onChangeText={setPaperTitle} placeholder="e.g. Chapter Revision Notes" />
                  <Text style={styles.fieldLabel}>Subject Name</Text>
                  <TextInput style={styles.textField} value={paperSubject} onChangeText={setPaperSubject} placeholder={subjectName} />
                </View>
              ) : (
              <View style={styles.controlCard}>
                <View style={styles.cardHeaderRow}>
                  <Ionicons name="school" size={18} color="#C85C3E" />
                  <Text style={styles.sectionTitle}>2. Paper Header & Branding</Text>
                </View>

                <Text style={styles.fieldLabel}>Paper Title</Text>
                <TextInput style={styles.textField} value={paperTitle} onChangeText={setPaperTitle} placeholder="Practice Paper Title" />

                <Text style={styles.fieldLabel}>Subject Name</Text>
                <TextInput style={styles.textField} value={paperSubject} onChangeText={setPaperSubject} placeholder={subjectName} />

                <Text style={styles.fieldLabel}>Academic Session</Text>
                <TextInput
                  style={styles.textField}
                  value={academicSession}
                  onChangeText={setAcademicSession}
                  placeholder="e.g. 2025–2026"
                />

                <Text style={styles.fieldLabel}>School / Institution Name</Text>
                <TextInput style={styles.textField} value={institution} onChangeText={setInstitution} placeholder="Institution name (optional)" />

                <View style={styles.logoControlsCard}>
                  <View style={styles.inlineControl}>
                    <Text style={styles.fieldLabel}>Institution Name Size ({institutionNameSize}pt)</Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Pressable
                        style={styles.logoStepBtn}
                        onPress={() => setInstitutionNameSize((s) => Math.max(9, s - 2))}
                      >
                        <Ionicons name="remove" size={14} color="#3D2D27" />
                      </Pressable>
                      <TextInput
                        style={[styles.numberInput, { minWidth: 56, height: 32 }]}
                        value={String(institutionNameSize)}
                        onChangeText={(v) => {
                          const n = Number.parseInt(v.replace(/[^0-9]/g, ''), 10);
                          if (Number.isFinite(n)) setInstitutionNameSize(Math.min(36, Math.max(9, n)));
                          else if (!v) setInstitutionNameSize(9);
                        }}
                        keyboardType="number-pad"
                      />
                      <Pressable
                        style={styles.logoStepBtn}
                        onPress={() => setInstitutionNameSize((s) => Math.min(36, s + 2))}
                      >
                        <Ionicons name="add" size={14} color="#3D2D27" />
                      </Pressable>
                    </View>
                  </View>
                  <View style={styles.chipRow}>
                    {[
                      { label: 'Small (11)', val: 11 },
                      { label: 'Medium (14)', val: 14 },
                      { label: 'Large (18)', val: 18 },
                      { label: 'XL (24)', val: 24 },
                    ].map((preset) => (
                      <Pressable
                        key={preset.val}
                        style={[styles.subsectionChip, institutionNameSize === preset.val && styles.subsectionChipActive]}
                        onPress={() => setInstitutionNameSize(preset.val)}
                      >
                        <Text style={[styles.subsectionChipText, institutionNameSize === preset.val && styles.subsectionChipTextActive]}>
                          {preset.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>

                <Pressable style={styles.imageButton} onPress={addInstitutionLogo}>
                  <Ionicons name="image-outline" size={16} color="#A84932" />
                  <Text style={styles.secondaryButtonText}>{institutionLogo ? 'Change Institution Logo' : 'Add Institution Logo'}</Text>
                </Pressable>
                {institutionLogo ? (
                  <View style={styles.logoControlsCard}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                      <Image source={{ uri: institutionLogo }} style={styles.logoPreview} resizeMode="contain" />
                      <Pressable onPress={() => setInstitutionLogo('')}>
                        <Text style={styles.removeImageText}>Remove Logo</Text>
                      </Pressable>
                    </View>

                    <Text style={[styles.fieldLabel, { marginTop: 10, marginBottom: 4 }]}>Logo Position</Text>
                    <View style={styles.chipRow}>
                      {([
                        { id: 'left', label: 'Left', icon: 'align-left' },
                        { id: 'top-center', label: 'Top Center', icon: 'align-center' },
                        { id: 'right', label: 'Right', icon: 'align-right' },
                      ] as const).map((pos) => {
                        const active = logoPosition === pos.id;
                        return (
                          <Pressable
                            key={pos.id}
                            style={[styles.subsectionChip, active && styles.subsectionChipActive]}
                            onPress={() => setLogoPosition(pos.id)}
                          >
                            <Text style={[styles.subsectionChipText, active && styles.subsectionChipTextActive]}>
                              {pos.label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>

                    <View style={[styles.inlineControl, { marginTop: 10 }]}>
                      <Text style={styles.fieldLabel}>Logo Size ({logoSize}px)</Text>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Pressable
                          style={styles.logoStepBtn}
                          onPress={() => setLogoSize((s) => Math.max(36, s - 12))}
                        >
                          <Ionicons name="remove" size={14} color="#3D2D27" />
                        </Pressable>
                        <TextInput
                          style={[styles.numberInput, { minWidth: 56, height: 32 }]}
                          value={String(logoSize)}
                          onChangeText={(v) => {
                            const n = Number.parseInt(v.replace(/[^0-9]/g, ''), 10);
                            if (Number.isFinite(n)) setLogoSize(Math.min(240, Math.max(32, n)));
                            else if (!v) setLogoSize(32);
                          }}
                          keyboardType="number-pad"
                        />
                        <Pressable
                          style={styles.logoStepBtn}
                          onPress={() => setLogoSize((s) => Math.min(240, s + 12))}
                        >
                          <Ionicons name="add" size={14} color="#3D2D27" />
                        </Pressable>
                      </View>
                    </View>
                    <View style={styles.chipRow}>
                      {[
                        { label: 'Small (48)', val: 48 },
                        { label: 'Medium (84)', val: 84 },
                        { label: 'Large (124)', val: 124 },
                        { label: 'XL (168)', val: 168 },
                      ].map((preset) => (
                        <Pressable
                          key={preset.val}
                          style={[styles.subsectionChip, logoSize === preset.val && styles.subsectionChipActive]}
                          onPress={() => setLogoSize(preset.val)}
                        >
                          <Text style={[styles.subsectionChipText, logoSize === preset.val && styles.subsectionChipTextActive]}>
                            {preset.label}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                ) : null}

                <View style={styles.detailInputRow}>
                  <View style={styles.detailInputCell}>
                    <Text style={styles.fieldLabel}>Exam Name</Text>
                    <TextInput style={styles.textField} value={examName} onChangeText={setExamName} placeholder="e.g. Term Exam / Unit Test" />
                  </View>
                  <View style={styles.detailInputCell}>
                    <Text style={styles.fieldLabel}>Grade / Class</Text>
                    <TextInput style={styles.textField} value={grade} onChangeText={setGrade} placeholder="e.g. Standard 11" />
                  </View>
                </View>

                <View style={styles.inlineControl}>
                  <Text style={styles.fieldLabel}>Time Allowed</Text>
                  <TextInput
                    style={[styles.textField, { minWidth: 140, textAlign: 'center', marginTop: 0 }]}
                    value={duration}
                    onChangeText={setDuration}
                    placeholder="e.g. 3 Hours or 180"
                  />
                </View>

                <Text style={styles.fieldLabel}>General Instructions (one per line)</Text>
                <TextInput
                  style={[styles.textField, styles.instructionsField]}
                  value={instructions}
                  onChangeText={setInstructions}
                  placeholder="Enter numbered or line-by-line instructions..."
                  multiline
                />

                <Text style={styles.fieldLabel}>Watermark Settings</Text>
                <View style={styles.logoControlsCard}>
                  <Text style={[styles.fieldLabel, { marginTop: 0, marginBottom: 4 }]}>Watermark Type</Text>
                  <View style={styles.chipRow}>
                    {([
                      { id: 'text', label: 'Text Only' },
                      { id: 'logo', label: 'Logo Only' },
                      { id: 'both', label: 'Logo + Text' },
                    ] as const).map((opt) => {
                      const active = watermarkContent === opt.id;
                      return (
                        <Pressable
                          key={opt.id}
                          style={[styles.subsectionChip, active && styles.subsectionChipActive]}
                          onPress={() => setWatermarkContent(opt.id)}
                        >
                          <Text style={[styles.subsectionChipText, active && styles.subsectionChipTextActive]}>
                            {opt.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>

                  {watermarkContent !== 'logo' && (
                    <>
                      <Text style={[styles.fieldLabel, { marginTop: 10 }]}>Watermark Text</Text>
                      <TextInput
                        style={styles.textField}
                        value={watermark}
                        onChangeText={setWatermark}
                        placeholder="e.g. OFFICIAL PAPER / KNOWLEDGE PARK"
                      />
                    </>
                  )}

                  {watermarkContent !== 'text' && (
                    <View style={{ marginTop: 10 }}>
                      <Text style={styles.fieldLabel}>Watermark Logo</Text>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4, flexWrap: 'wrap' }}>
                        {(watermarkLogo || institutionLogo) ? (
                          <Image
                            source={{ uri: watermarkLogo || institutionLogo }}
                            style={{ width: 54, height: 38, borderRadius: 6, backgroundColor: '#FFF', borderWidth: 1, borderColor: '#E5D8CE' }}
                            resizeMode="contain"
                          />
                        ) : null}
                        <Pressable style={[styles.imageButton, { marginTop: 0 }]} onPress={addWatermarkLogo}>
                          <Ionicons name="image-outline" size={14} color="#A84932" />
                          <Text style={styles.secondaryButtonText}>
                            {watermarkLogo ? 'Change Watermark Logo' : 'Upload Custom Logo'}
                          </Text>
                        </Pressable>
                        {watermarkLogo ? (
                          <Pressable onPress={() => setWatermarkLogo('')}>
                            <Text style={styles.removeImageText}>Use Header Logo</Text>
                          </Pressable>
                        ) : null}
                      </View>
                    </View>
                  )}

                  <Text style={[styles.fieldLabel, { marginTop: 10, marginBottom: 4 }]}>Watermark Pattern</Text>
                  <View style={styles.chipRow}>
                    {([
                      { id: 'diagonal', label: 'Single Diagonal' },
                      { id: 'tiled', label: 'Repeating Pattern' },
                      { id: 'horizontal', label: 'Center Straight' },
                      { id: 'top_bottom', label: 'Top · Mid · Bottom' },
                    ] as const).map((pat) => {
                      const active = watermarkPattern === pat.id;
                      return (
                        <Pressable
                          key={pat.id}
                          style={[styles.subsectionChip, active && styles.subsectionChipActive]}
                          onPress={() => setWatermarkPattern(pat.id)}
                        >
                          <Text style={[styles.subsectionChipText, active && styles.subsectionChipTextActive]}>
                            {pat.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>

                  <View style={[styles.inlineControl, { marginTop: 10 }]}>
                    <Text style={styles.fieldLabel}>Watermark Size ({watermarkSize}pt)</Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Pressable
                        style={styles.logoStepBtn}
                        onPress={() => setWatermarkSize((s) => Math.max(18, s - 6))}
                      >
                        <Ionicons name="remove" size={14} color="#3D2D27" />
                      </Pressable>
                      <TextInput
                        style={[styles.numberInput, { minWidth: 56, height: 32 }]}
                        value={String(watermarkSize)}
                        onChangeText={(v) => {
                          const n = Number.parseInt(v.replace(/[^0-9]/g, ''), 10);
                          if (Number.isFinite(n)) setWatermarkSize(Math.min(88, Math.max(18, n)));
                          else if (!v) setWatermarkSize(18);
                        }}
                        keyboardType="number-pad"
                      />
                      <Pressable
                        style={styles.logoStepBtn}
                        onPress={() => setWatermarkSize((s) => Math.min(88, s + 6))}
                      >
                        <Ionicons name="add" size={14} color="#3D2D27" />
                      </Pressable>
                    </View>
                  </View>
                  <View style={styles.chipRow}>
                    {[
                      { label: 'Small (26)', val: 26 },
                      { label: 'Medium (44)', val: 44 },
                      { label: 'Large (62)', val: 62 },
                      { label: 'XL (78)', val: 78 },
                    ].map((preset) => (
                      <Pressable
                        key={preset.val}
                        style={[styles.subsectionChip, watermarkSize === preset.val && styles.subsectionChipActive]}
                        onPress={() => setWatermarkSize(preset.val)}
                      >
                        <Text style={[styles.subsectionChipText, watermarkSize === preset.val && styles.subsectionChipTextActive]}>
                          {preset.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>

                  <Text style={[styles.fieldLabel, { marginTop: 10, marginBottom: 4 }]}>Watermark Strength</Text>
                  <View style={styles.chipRow}>
                    {[
                      { label: 'Subtle (10%)', val: 0.1 },
                      { label: 'Normal (15%)', val: 0.15 },
                      { label: 'Medium (24%)', val: 0.24 },
                      { label: 'Bold (34%)', val: 0.34 },
                    ].map((op) => (
                      <Pressable
                        key={op.val}
                        style={[styles.subsectionChip, watermarkOpacity === op.val && styles.subsectionChipActive]}
                        onPress={() => setWatermarkOpacity(op.val)}
                      >
                        <Text style={[styles.subsectionChipText, watermarkOpacity === op.val && styles.subsectionChipTextActive]}>
                          {op.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>

                <View style={styles.detailInputRow}>
                  <View style={styles.detailInputCell}>
                    <Text style={styles.fieldLabel}>Footer Left Text</Text>
                    <TextInput style={styles.textField} value={footer} onChangeText={setFooter} placeholder="e.g. Examination Paper" />
                  </View>
                  <View style={styles.detailInputCell}>
                    <Text style={styles.fieldLabel}>Footer Right Text</Text>
                    <TextInput style={styles.textField} value={footerRight} onChangeText={setFooterRight} placeholder="e.g. For Academic Use" />
                  </View>
                </View>
              </View>
              )}

              {/* Card 3: Answer Key & Layout Mode */}
              <View style={styles.controlCard}>
                <View style={styles.cardHeaderRow}>
                  <Ionicons name="key" size={18} color="#C85C3E" />
                  <Text style={styles.sectionTitle}>3. Answer Key & Layout Mode</Text>
                </View>
                <Text style={styles.helperText}>Select how answers and solutions are included in your paper.</Text>

                <View style={styles.answerLayoutGrid}>
                  {[
                    {
                      mode: 'none' as AnswerKeyMode,
                      title: '1. Questions Only',
                      subtitle: 'Pure student exam paper (100% questions only · no answers anywhere)',
                      icon: 'document-text-outline',
                    },
                    {
                      mode: 'key_end' as AnswerKeyMode,
                      title: '2. Answer Key on Separate Page at End',
                      subtitle: 'All questions first, then a separate page break with the Answer Key table (Q1: B, Q2: A)',
                      icon: 'grid-outline',
                    },
                    {
                      mode: 'solutions_end' as AnswerKeyMode,
                      title: '3. Solutions on Separate Page at End',
                      subtitle: 'All questions first, then a separate page break with step-by-step explanations',
                      icon: 'book-outline',
                    },
                    {
                      mode: 'inline' as AnswerKeyMode,
                      title: '4. Teacher Master Mode (Inline Answers & Solutions)',
                      subtitle: 'Correct answer & explanation directly underneath each question',
                      icon: 'school-outline',
                    },
                  ].map((option) => {
                    const selected = answerKeyMode === option.mode;
                    return (
                      <Pressable
                        key={option.mode}
                        style={[styles.answerLayoutCard, selected && styles.answerLayoutCardSelected]}
                        onPress={() => setAnswerKeyMode(option.mode)}
                      >
                        <View style={[styles.answerLayoutIconWrap, selected && styles.answerLayoutIconWrapSelected]}>
                          <Ionicons name={option.icon as any} size={18} color={selected ? '#C85C3E' : '#76645B'} />
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={[styles.answerLayoutTitle, selected && styles.answerLayoutTitleSelected]}>
                            {option.title}
                          </Text>
                          <Text style={styles.answerLayoutSub}>
                            {option.subtitle}
                          </Text>
                        </View>
                        <Ionicons
                          name={selected ? 'checkmark-circle' : 'ellipse-outline'}
                          size={18}
                          color={selected ? '#C85C3E' : '#D1C4B8'}
                        />
                      </Pressable>
                    );
                  })}
                </View>

                {/* Marks and Page toggles */}
                <View style={styles.inlineControl}>
                  <Text style={styles.fieldLabel}>Default Marks per Question</Text>
                  <TextInput
                    style={styles.numberInput}
                    value={defaultMark}
                    onChangeText={(value) => setDefaultMark(value.replace(/[^0-9.]/g, '').slice(0, 5))}
                    keyboardType="decimal-pad"
                  />
                </View>

                <View style={styles.inlineControl}>
                  <Text style={styles.fieldLabel}>Page Size</Text>
                  <View style={styles.chipRow}>
                    {(['A4', 'Letter'] as const).map((size) => (
                      <Pressable
                        key={size}
                        style={[styles.subsectionChip, pageSize === size && styles.subsectionChipActive]}
                        onPress={() => setPageSize(size)}
                      >
                        <Text style={[styles.subsectionChipText, pageSize === size && styles.subsectionChipTextActive]}>{size}</Text>
                      </Pressable>
                    ))}
                  </View>
                </View>

                <View style={styles.inlineControl}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.fieldLabel}>Column Layout</Text>
                    <Text style={styles.helperText}>
                      {isBilingualPdf
                        ? '2 Columns places Language 1 on left and Language 2 on right with a middle line'
                        : '2 columns adds a middle line to fit more Qs per page'}
                    </Text>
                  </View>
                  <View style={styles.chipRow}>
                    {([
                      { id: 'single', label: isBilingualPdf ? '1 Col (Stacked)' : '1 Column' },
                      { id: 'double', label: isBilingualPdf ? '2 Cols (Side-by-Side)' : '2 Columns' },
                    ] as const).map((col) => (
                      <Pressable
                        key={col.id}
                        style={[styles.subsectionChip, columnLayout === col.id && styles.subsectionChipActive]}
                        onPress={() => setColumnLayout(col.id)}
                      >
                        <Text style={[styles.subsectionChipText, columnLayout === col.id && styles.subsectionChipTextActive]}>
                          {col.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>

                <View style={styles.switchRow}>
                  <View style={styles.switchCopy}>
                    <Text style={styles.switchTitle}>Page Numbers</Text>
                    <Text style={styles.helperText}>Number each page at footer</Text>
                  </View>
                  <Switch
                    value={showPageNumbers}
                    onValueChange={setShowPageNumbers}
                    trackColor={{ false: '#D9CEC5', true: '#DDA18D' }}
                    thumbColor={showPageNumbers ? '#C85C3E' : '#FFF'}
                  />
                </View>

                <View style={styles.switchRow}>
                  <View style={styles.switchCopy}>
                    <Text style={styles.switchTitle}>Student Name & Date Fields</Text>
                    <Text style={styles.helperText}>Print blanks on paper header</Text>
                  </View>
                  <Switch
                    value={showStudentFields}
                    onValueChange={setShowStudentFields}
                    trackColor={{ false: '#D9CEC5', true: '#DDA18D' }}
                    thumbColor={showStudentFields ? '#C85C3E' : '#FFF'}
                  />
                </View>

                <View style={styles.switchRow}>
                  <View style={styles.switchCopy}>
                    <Text style={styles.switchTitle}>Answer Writing Lines</Text>
                    <Text style={styles.helperText}>Ruled lines beneath descriptive questions</Text>
                  </View>
                  <Switch
                    value={showAnswerLines}
                    onValueChange={setShowAnswerLines}
                    trackColor={{ false: '#D9CEC5', true: '#DDA18D' }}
                    thumbColor={showAnswerLines ? '#C85C3E' : '#FFF'}
                  />
                </View>
              </View>

              {/* On mobile: big button to jump to review */}
              {!isWideScreen && (
                <Pressable
                  style={styles.reviewPaperJumpBtn}
                  onPress={() => setActiveTab('preview')}
                >
                  <Ionicons name="document-text" size={18} color="#FFF" />
                  <Text style={styles.reviewPaperJumpBtnText}>
                    Review Paper Sheet ({paperQuestions.length} Questions) →
                  </Text>
                </Pressable>
              )}
          </ScrollView>
        )}

        {/* ══════════════════════════════════════════════════════
            PAPER SHEET PREVIEW COLUMN (Independently scrollable on desktop, tab-controlled on mobile)
        ══════════════════════════════════════════════════════ */}
        {(isWideScreen || activeTab === 'preview') && (
          <ScrollView
            style={[styles.builderColumn, isWideScreen ? styles.paperColumn : { flex: 1 }]}
            contentContainerStyle={isWideScreen ? styles.splitColumnContent : styles.content}
            showsVerticalScrollIndicator={isWideScreen}
            keyboardShouldPersistTaps="handled"
          >
            <View style={[styles.paperSheetCard, isCompactMobile && styles.paperSheetCardMobile]}>
                {(() => {
                  if (audienceMode === 'student') return null;
                  const activeText = watermarkContent === 'logo' ? '' : watermark.trim().toUpperCase();
                  const activeLogo = watermarkContent === 'text' ? '' : (watermarkLogo || institutionLogo);
                  if (!activeText && !activeLogo) return null;

                  const isTiled = watermarkPattern === 'tiled';
                  const previewFontPx = isTiled
                    ? Math.max(12, Math.round(watermarkSize * 0.42))
                    : Math.round(watermarkSize * (isCompactMobile ? 0.65 : 0.9));
                  const previewImgPx = isTiled
                    ? Math.max(42, Math.round(watermarkSize * 1.3))
                    : Math.round(watermarkSize * (isCompactMobile ? 2.1 : 2.9));
                  const rotateDeg =
                    watermarkPattern === 'horizontal'
                      ? '0deg'
                      : isTiled
                        ? '-30deg'
                        : watermarkPattern === 'top_bottom'
                          ? '-24deg'
                          : '-32deg';

                  const renderUnit = (key: string | number) => (
                    <View
                      key={key}
                      style={{
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 4,
                        transform: [{ rotate: rotateDeg }],
                      }}
                    >
                      {activeLogo ? (
                        <Image
                          source={{ uri: activeLogo }}
                          style={{
                            width: previewImgPx,
                            height: Math.round(previewImgPx * 0.72),
                          }}
                          resizeMode="contain"
                        />
                      ) : null}
                      {activeText ? (
                        <Text
                          style={[
                            styles.sheetWatermarkText,
                            {
                              fontSize: previewFontPx,
                              color: '#4B4B4B',
                              transform: [{ rotate: '0deg' }],
                            },
                          ]}
                        >
                          {activeText}
                        </Text>
                      ) : null}
                    </View>
                  );

                  if (isTiled) {
                    const rowCount = Math.max(3, Math.min(10, Math.ceil(paperQuestions.length / 2) + 2));
                    return (
                      <View
                        pointerEvents="none"
                        style={[
                          styles.sheetWatermarkOverlay,
                          { opacity: watermarkOpacity, justifyContent: 'space-around', paddingHorizontal: 12 },
                        ]}
                      >
                        {Array.from({ length: rowCount }).map((_, rIdx) => (
                          <View
                            key={rIdx}
                            style={{
                              width: '100%',
                              flexDirection: 'row',
                              justifyContent: 'space-around',
                              alignItems: 'center',
                            }}
                          >
                            {renderUnit(`${rIdx}-a`)}
                            {renderUnit(`${rIdx}-b`)}
                            {!isCompactMobile && renderUnit(`${rIdx}-c`)}
                          </View>
                        ))}
                      </View>
                    );
                  }

                  const stampCount =
                    watermarkPattern === 'top_bottom'
                      ? Math.max(3, Math.min(6, Math.ceil(paperQuestions.length / 4) + 1))
                      : Math.max(1, Math.min(5, Math.ceil(paperQuestions.length / 5) + 1));

                  return (
                    <View pointerEvents="none" style={[styles.sheetWatermarkOverlay, { opacity: watermarkOpacity }]}>
                      {Array.from({ length: stampCount }).map((_, wmIdx) => renderUnit(wmIdx))}
                    </View>
                  );
                })()}

                {/* Paper / Study Header */}
                {audienceMode === 'student' ? (
                  <View style={[styles.sheetHeaderCard, { alignItems: 'center', paddingBottom: 10, borderBottomWidth: 1.5, borderBottomColor: '#111', marginBottom: 12 }]}>
                    {studentName ? (
                      <Text style={{ fontSize: 11, fontWeight: '700', color: '#4B5563', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                        STUDENT: {studentName}
                      </Text>
                    ) : null}
                    <Text style={[styles.sheetTitle, isCompactMobile && { fontSize: 15 }]}>
                      {(paperTitle.trim() || `${paperSubject} Study Sheet`).toUpperCase()}
                    </Text>
                    <Text style={[styles.sheetSubject, isCompactMobile && { fontSize: 11.5 }]}>
                      SUBJECT: {(paperSubject.trim() || subjectName).toUpperCase()} · {paperQuestions.length} QUESTIONS
                    </Text>
                  </View>
                ) : (
                <View style={styles.sheetHeaderCard}>
                  {institutionLogo && logoPosition === 'top-center' ? (
                    <View style={styles.sheetLogoTopCenter}>
                      <Image
                        source={{ uri: institutionLogo }}
                        style={{
                          width: logoSize,
                          height: Math.round(logoSize * 0.65),
                        }}
                        resizeMode="contain"
                      />
                    </View>
                  ) : null}

                  <View style={styles.sheetHeaderTopGrid}>
                    {logoPosition !== 'top-center' ? (
                      <View style={[styles.sheetLogoSlot, { width: Math.min(previewSideLogoSize + 6, 170), alignItems: 'flex-start' }]}>
                        {institutionLogo && logoPosition === 'left' ? (
                          <Image
                            source={{ uri: institutionLogo }}
                            style={{
                              width: previewSideLogoSize,
                              height: Math.round(previewSideLogoSize * 0.78),
                            }}
                            resizeMode="contain"
                          />
                        ) : null}
                      </View>
                    ) : null}

                    <View style={styles.sheetHeaderCenter}>
                      {institution.trim() ? (
                        <View style={styles.sheetInstitutionWrap}>
                          <Text
                            style={[
                              styles.sheetInstitution,
                              {
                                fontSize: isCompactMobile
                                  ? Math.min(24, Math.round(institutionNameSize * 1.05))
                                  : Math.round(institutionNameSize * 1.2),
                              },
                            ]}
                          >
                            {institution.trim()}
                          </Text>
                        </View>
                      ) : null}
                      <Text style={[styles.sheetTitle, isCompactMobile && { fontSize: 15 }]}>{(paperTitle.trim() || `${paperSubject} Examination`).toUpperCase()}</Text>
                      <Text style={[styles.sheetSubject, isCompactMobile && { fontSize: 11.5 }]}>SUBJECT: {(paperSubject.trim() || subjectName).toUpperCase()}</Text>
                      {academicSession.trim() ? (
                        <Text style={styles.sheetSession}>ACADEMIC SESSION: {academicSession.trim().toUpperCase()}</Text>
                      ) : null}
                    </View>

                    {logoPosition !== 'top-center' ? (
                      <View style={[styles.sheetLogoSlot, { width: Math.min(previewSideLogoSize + 6, 170), alignItems: 'flex-end' }]}>
                        {institutionLogo && logoPosition === 'right' ? (
                          <Image
                            source={{ uri: institutionLogo }}
                            style={{
                              width: previewSideLogoSize,
                              height: Math.round(previewSideLogoSize * 0.78),
                            }}
                            resizeMode="contain"
                          />
                        ) : null}
                      </View>
                    ) : null}
                  </View>

                  {showStudentFields && (
                    <View style={styles.sheetStudentFieldsRow}>
                      <Text style={styles.sheetStudentFieldText}>Name: ________________________</Text>
                      <Text style={styles.sheetStudentFieldText}>Roll No: ________</Text>
                      <Text style={styles.sheetStudentFieldText}>Date: ____________</Text>
                    </View>
                  )}

                  {/* 4-Column Bordered Information Table */}
                  <View style={[styles.sheetInfoTable, isCompactMobile && { flexWrap: 'wrap' }]}>
                    <View style={[styles.sheetInfoCell, isCompactMobile && styles.sheetInfoCellMobileTopLeft]}>
                      <Text style={styles.sheetInfoLabel}>EXAMINATION:</Text>
                      <Text style={styles.sheetInfoVal}>{examName.trim() || '—'}</Text>
                    </View>
                    <View style={[styles.sheetInfoCell, isCompactMobile && styles.sheetInfoCellMobileTopRight]}>
                      <Text style={styles.sheetInfoLabel}>CLASS:</Text>
                      <Text style={styles.sheetInfoVal}>{grade.trim() || '—'}</Text>
                    </View>
                    <View style={[styles.sheetInfoCell, isCompactMobile && styles.sheetInfoCellMobileBotLeft]}>
                      <Text style={styles.sheetInfoLabel}>TIME ALLOWED:</Text>
                      <Text style={styles.sheetInfoVal}>{formatDurationLabel(duration) || '—'}</Text>
                    </View>
                    <View style={[styles.sheetInfoCell, { borderRightWidth: 0 }, isCompactMobile && styles.sheetInfoCellMobileBotRight]}>
                      <Text style={styles.sheetInfoLabel}>MAXIMUM MARKS:</Text>
                      <Text style={styles.sheetInfoVal}>{totalMarks}</Text>
                    </View>
                  </View>

                  {/* General Instructions */}
                  {instructions.trim() ? (
                    <View style={styles.sheetInstructionsBox}>
                      <Text style={styles.sheetInstructionsTitle}>GENERAL INSTRUCTIONS</Text>
                      {instructions
                        .split(/\r?\n/)
                        .map((line) => line.trim().replace(/^\d+[\.\)]\s*/, ''))
                        .filter(Boolean)
                        .map((line, lIdx) => (
                          <Text key={`inst-${lIdx}`} style={styles.sheetInstructionsText}>
                            {lIdx + 1}.  {line}
                          </Text>
                        ))}
                    </View>
                  ) : (
                    <View style={styles.sheetBoldRule} />
                  )}
                </View>
                )}

                {/* Multi-Select & Bulk Organization Bar directly on Paper Sheet */}
                {audienceMode === 'teacher' && paperQuestions.length > 0 && (
                  <View style={styles.bulkActionPanel}>
                    <View style={styles.bulkTopRow}>
                      <Pressable style={styles.bulkSelectAllBtn} onPress={toggleSelectAllPaperQuestions}>
                        <Ionicons
                          name={
                            paperQuestions.every((q) => selectedPaperKeys.includes(q._key))
                              ? 'checkbox'
                              : 'square-outline'
                          }
                          size={15}
                          color="#C85C3E"
                        />
                        <Text style={styles.bulkSelectAllText}>
                          {paperQuestions.every((q) => selectedPaperKeys.includes(q._key))
                            ? `Deselect All (${paperQuestions.length})`
                            : `Select All (${paperQuestions.length})`}
                        </Text>
                      </Pressable>
                      {selectedPaperKeys.length > 0 ? (
                        <View style={styles.bulkSelectedBadgeRow}>
                          <Text style={styles.bulkSelectedBadge}>{selectedPaperKeys.length} selected</Text>
                          <Pressable onPress={() => setSelectedPaperKeys([])}>
                            <Text style={styles.linkText}>Clear</Text>
                          </Pressable>
                        </View>
                      ) : (
                        <Text style={styles.bulkHintText}>Tick multiple questions to move, group or delete</Text>
                      )}
                    </View>

                    {selectedPaperKeys.length > 0 && (
                      <View style={styles.bulkToolsWrap}>
                        {/* Move to existing Section / Part */}
                        <Text style={styles.bulkActionLabel}>Move {selectedPaperKeys.length} selected to Section / Part:</Text>
                        <View style={styles.bulkChipsWrap}>
                          {sections.map((sec) =>
                            sec.subsections.map((part) => (
                              <Pressable
                                key={`bulk-move-${sec.id}-${part}`}
                                style={styles.bulkMoveChip}
                                onPress={() =>
                                  moveSelectedToSectionPart({ targetSectionId: sec.id, targetPartName: part })
                                }
                              >
                                <Ionicons name="folder-open-outline" size={12} color="#3D2D27" />
                                <Text style={styles.bulkMoveChipText}>
                                  {sec.title}
                                  {sec.subsections.length > 1 || part !== 'Part 1' ? ` › ${part}` : ''}
                                </Text>
                              </Pressable>
                            )),
                          )}
                        </View>

                        {/* Create New Section OR New Subsection directly with selected */}
                        <View style={styles.bulkCreateRow}>
                          <View style={styles.bulkCreateGroup}>
                            <TextInput
                              style={styles.bulkNameInput}
                              value={bulkNewSectionTitle}
                              onChangeText={setBulkNewSectionTitle}
                              placeholder={`Section ${String.fromCharCode(65 + sections.length)}`}
                            />
                            <Pressable
                              style={styles.bulkPrimaryActionBtn}
                              onPress={() =>
                                moveSelectedToSectionPart({ createNewSectionTitle: bulkNewSectionTitle })
                              }
                            >
                              <Ionicons name="add-circle-outline" size={14} color="#FFF" />
                              <Text style={styles.bulkPrimaryActionText}>New Section</Text>
                            </Pressable>
                          </View>

                          <View style={styles.bulkCreateGroup}>
                            <TextInput
                              style={styles.bulkNameInput}
                              value={bulkNewPartTitle}
                              onChangeText={setBulkNewPartTitle}
                              placeholder="New Subsection / Part"
                            />
                            <Pressable
                              style={styles.bulkSecondaryActionBtn}
                              onPress={() => {
                                const targetId =
                                  sections.some((s) => s.id === bulkTargetSectionId)
                                    ? bulkTargetSectionId
                                    : sections[0]?.id;
                                if (targetId) {
                                  moveSelectedToSectionPart({
                                    createNewPartInSectionId: targetId,
                                    createNewPartName: bulkNewPartTitle,
                                  });
                                }
                              }}
                            >
                              <Ionicons name="git-merge-outline" size={14} color="#A84932" />
                              <Text style={styles.bulkSecondaryActionText}>
                                + Subsection ({sections.find((s) => s.id === bulkTargetSectionId)?.title ?? sections[0]?.title ?? 'Section A'})
                              </Text>
                            </Pressable>
                          </View>
                        </View>

                        {/* Target section chooser for + Subsection if multiple sections exist */}
                        {sections.length > 1 && (
                          <View style={styles.bulkTargetRow}>
                            <Text style={styles.bulkTargetLabel}>Subsection inside:</Text>
                            {sections.map((sec) => (
                              <Pressable
                                key={`sub-target-${sec.id}`}
                                style={[
                                  styles.bulkTargetPill,
                                  bulkTargetSectionId === sec.id && styles.bulkTargetPillActive,
                                ]}
                                onPress={() => setBulkTargetSectionId(sec.id)}
                              >
                                <Text
                                  style={[
                                    styles.bulkTargetPillText,
                                    bulkTargetSectionId === sec.id && styles.bulkTargetPillTextActive,
                                  ]}
                                >
                                  {sec.title}
                                </Text>
                              </Pressable>
                            ))}
                          </View>
                        )}

                        {/* Set Marks & Delete Selected */}
                        <View style={styles.bulkFooterRow}>
                          <View style={styles.bulkMarksRow}>
                            <Text style={styles.bulkTargetLabel}>Marks:</Text>
                            {['1', '2', '3', '4', '5'].map((m) => (
                              <Pressable
                                key={`bm-${m}`}
                                style={styles.bulkMarkChip}
                                onPress={() => bulkSetMarksForSelected(m)}
                              >
                                <Text style={styles.bulkMarkChipText}>{m}m</Text>
                              </Pressable>
                            ))}
                            <TextInput
                              style={styles.bulkMarkInput}
                              value={bulkMarkInput}
                              onChangeText={(v) => setBulkMarkInput(v.replace(/[^0-9.]/g, '').slice(0, 4))}
                              placeholder="Custom"
                              keyboardType="decimal-pad"
                            />
                            {bulkMarkInput ? (
                              <Pressable
                                style={styles.bulkMarkChip}
                                onPress={() => bulkSetMarksForSelected(bulkMarkInput)}
                              >
                                <Text style={styles.bulkMarkChipText}>Set</Text>
                              </Pressable>
                            ) : null}
                          </View>

                          <Pressable style={styles.bulkDeleteBtn} onPress={bulkDeleteSelectedQuestions}>
                            <Ionicons name="trash-outline" size={14} color="#FFF" />
                            <Text style={styles.bulkDeleteBtnText}>Delete ({selectedPaperKeys.length})</Text>
                          </Pressable>
                        </View>
                      </View>
                    )}
                  </View>
                )}

                {/* Question List in Sheet */}
                {columnLayout === 'double' && paperQuestions.length > 0 && (
                  <View style={styles.twoColPreviewBanner}>
                    <Ionicons name="pause-outline" size={13} color="#C85C3E" />
                    <Text style={styles.twoColPreviewBannerText}>
                      {isBilingualPdf
                        ? `Bilingual 2-Column Active · Left: ${LANGUAGES.find((l) => l.code === selectedLanguage)?.native || selectedLanguage.toUpperCase()} | Right: ${LANGUAGES.find((l) => l.code === secondaryLanguage)?.native || secondaryLanguage.toUpperCase()}${translatingBilingual ? ' (Translating…)' : ''}`
                        : '2-Column Layout Active · Center divider line applied in PDF (~20 Qs/page)'}
                    </Text>
                  </View>
                )}
                <View style={styles.questionsListSheet}>
                  {questionSource !== 'generated' && isLoadingQuestions && paperQuestions.length === 0 ? (
                    <View style={styles.loadingRow}>
                      <ActivityIndicator color="#C85C3E" />
                      <Text style={styles.helperText}>Loading chapter questions…</Text>
                    </View>
                  ) : questionSource !== 'generated' && hasQuestionError && paperQuestions.length === 0 ? (
                    <Text style={styles.message}>{bankLoadError || 'Some chapter questions could not be loaded.'}</Text>
                  ) : sectionsActive ? (
                    paperQuestions.length ? (
                      (() => {
                        let runningNum = 0;
                        return customSections.map((section) => {
                          if (!section.questions.length) return null;
                          const secMarks = section.questions.reduce((sum, q) => sum + getMarks(q), 0);
                          const showSubHeading =
                            section.subsections.length > 1 ||
                            (section.subsections[0] && section.subsections[0].trim() !== 'Part 1');
                          return (
                            <View key={`review:${section.id}`} style={styles.reviewSection}>
                              <View style={styles.reviewSectionHeaderRow}>
                                <View style={{ width: 70 }} />
                                <Text style={styles.reviewSectionTitle}>{section.title.toUpperCase()}</Text>
                                <Text style={styles.reviewSectionMarks}>(Marks: {secMarks})</Text>
                              </View>
                              {section.subsections.map((subsection) => {
                                const subsectionQuestions = section.questions.filter((question) => question._subsectionName === subsection);
                                if (!subsectionQuestions.length) return null;
                                const subStart = runningNum;
                                runningNum += subsectionQuestions.length;
                                return (
                                  <View key={`review:${section.id}:${subsection}`}>
                                    {showSubHeading && <Text style={styles.reviewSubsectionTitle}>{subsection}</Text>}
                                    {renderQuestionColumnGroup(subsectionQuestions, subStart, true, section.id)}
                                  </View>
                                );
                              })}
                              {(() => {
                                const ungrouped = section.questions.filter((question) => !question._subsectionName);
                                if (!ungrouped.length) return null;
                                const start = runningNum;
                                runningNum += ungrouped.length;
                                return renderQuestionColumnGroup(ungrouped, start, true, section.id);
                              })()}
                            </View>
                          );
                        });
                      })()
                    ) : (
                      <Text style={styles.message}>Load questions and assign them (or tap "All → Active Part" / "Auto by Chapter").</Text>
                    )
                  ) : questionSource === 'generated' && activeGeneratedPool.length === 0 ? (
                    <View style={styles.emptySheetState}>
                      <Ionicons name="sparkles-outline" size={36} color="#C9BEB6" />
                      <Text style={styles.emptySheetTitle}>No AI Generated Questions in Session</Text>
                      <Text style={styles.emptySheetSub}>
                        Generate questions in chat, tap "Generate More with AI" in Setup, or switch to Question Bank.
                      </Text>
                      <Pressable
                        style={[styles.secondaryButton, { marginTop: 12 }]}
                        onPress={() => setQuestionSource('bank')}
                      >
                        <Ionicons name="library-outline" size={15} color="#C85C3E" />
                        <Text style={styles.secondaryButtonText}>Switch to Question Bank</Text>
                      </Pressable>
                    </View>
                  ) : paperQuestions.length > 0 ? (
                    renderQuestionColumnGroup(paperQuestions, 0)
                  ) : (
                    <View style={styles.emptySheetState}>
                      <Ionicons name="options-outline" size={36} color="#C9BEB6" />
                      <Text style={styles.emptySheetTitle}>
                        {hasLoadedBank ? 'No Matching Questions Loaded' : 'Select Filters & Load Questions'}
                      </Text>
                      <Text style={styles.emptySheetSub}>
                        {hasLoadedBank
                          ? 'Try changing your Subject, Chapters, Topics, Difficulty, or Question Count and tap Load Questions.'
                          : 'Choose Subject, Chapters, Topics, and Question Count in Setup, then tap Load Questions.'}
                      </Text>
                      {!isWideScreen && (
                        <Pressable style={[styles.secondaryButton, { marginTop: 8 }]} onPress={() => setActiveTab('setup')}>
                          <Ionicons name="arrow-back" size={14} color="#C85C3E" />
                          <Text style={styles.secondaryButtonText}>Go to Setup Filters</Text>
                        </Pressable>
                      )}
                    </View>
                  )}
                </View>

                {/* ── SEPARATE END PAGE PREVIEW (For Answer Key and Solutions modes) ── */}
                {paperQuestions.length > 0 && answerKeyMode === 'key_end' && (
                  <View style={styles.separateEndPageContainer}>
                    <View style={styles.pageBreakDivider}>
                      <View style={styles.pageBreakLine} />
                      <View style={styles.pageBreakBadge}>
                        <Ionicons name="document-text-outline" size={13} color="#C85C3E" />
                        <Text style={styles.pageBreakBadgeText}>SEPARATE PAGE BREAK</Text>
                      </View>
                      <View style={styles.pageBreakLine} />
                    </View>

                    <View style={styles.separateEndPageCard}>
                      <View style={styles.separateEndPageHeader}>
                        <View style={styles.separateEndPageIconWrap}>
                          <Ionicons name="grid" size={16} color="#C85C3E" />
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.separateEndPageTitle}>Official Answer Key (Separate End Page)</Text>
                          <Text style={styles.separateEndPageSub}>
                            Printed on its own separate page at the very end of the exam paper
                          </Text>
                        </View>
                      </View>

                      <View style={styles.answerKeyGridBox}>
                        {paperQuestions.map((q, idx) => {
                          const val = extractLetterOrAnswer({
                            ...q,
                            _editedAnswer: editedAnswerByKey[q._key] ?? q.answer,
                            _editedOptions: editedOptionsByKey[q._key] ?? q.options,
                          });
                          return (
                            <View key={`key-grid-${q._key}`} style={styles.answerKeyGridCell}>
                              <Text style={styles.answerKeyGridCellNum}>Q{idx + 1}</Text>
                              <MathText text={val} style={styles.answerKeyGridCellVal} />
                            </View>
                          );
                        })}
                      </View>
                    </View>
                  </View>
                )}

                {paperQuestions.length > 0 && answerKeyMode === 'solutions_end' && (
                  <View style={styles.separateEndPageContainer}>
                    <View style={styles.pageBreakDivider}>
                      <View style={styles.pageBreakLine} />
                      <View style={styles.pageBreakBadge}>
                        <Ionicons name="book-outline" size={13} color="#7653A4" />
                        <Text style={[styles.pageBreakBadgeText, { color: '#7653A4' }]}>SEPARATE PAGE BREAK</Text>
                      </View>
                      <View style={styles.pageBreakLine} />
                    </View>

                    <View style={styles.separateEndPageCard}>
                      <View style={styles.separateEndPageHeader}>
                        <View style={[styles.separateEndPageIconWrap, { backgroundColor: '#F3ECFA' }]}>
                          <Ionicons name="book" size={16} color="#7653A4" />
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={[styles.separateEndPageTitle, { color: '#7653A4' }]}>
                            Detailed Explanations & Solutions (Separate End Page)
                          </Text>
                          <Text style={styles.separateEndPageSub}>
                            Printed on its own separate page at the very end of the exam paper
                          </Text>
                        </View>
                      </View>

                      <View style={styles.solutionsListWrap}>
                        {paperQuestions.map((q, idx) => {
                          const ans = formatAnswer({
                            ...q,
                            _editedAnswer: editedAnswerByKey[q._key] ?? q.answer,
                            _editedOptions: editedOptionsByKey[q._key] ?? q.options,
                          });
                          const expl = editedExplanationByKey[q._key] ?? q.explanation ?? q.solution ?? (ans ? `The correct choice is ${ans}.` : '');
                          return (
                            <View key={`sol-list-${q._key}`} style={styles.solutionSheetCard}>
                              <View style={styles.solutionSheetHead}>
                                <Text style={styles.solutionSheetQNum}>Question {idx + 1}</Text>
                                {ans ? (
                                  <View style={styles.solutionSheetAnsBadge}>
                                    <MathText text={`Answer: ${ans}`} style={styles.solutionSheetAnsText} />
                                  </View>
                                ) : null}
                              </View>
                              {expl ? (
                                <MathText text={expl} style={styles.solutionSheetExplText} />
                              ) : (
                                <Text style={styles.solutionSheetEmptyText}>No step-by-step explanation provided.</Text>
                              )}
                            </View>
                          );
                        })}
                      </View>
                    </View>
                  </View>
                )}

                {/* Official 3-Column Footer of Sheet */}
                <View style={styles.sheetFooterWrap}>
                  <Text style={styles.sheetFooterText}>
                    {(footer.trim() || paperTitle.trim() || `${paperSubject} Examination`).toUpperCase()}
                  </Text>
                  <Text style={styles.sheetFooterCenter}>{showPageNumbers ? 'Page 1' : ''}</Text>
                  <Text style={styles.sheetFooterRight}>{footerRight.trim()}</Text>
                </View>
              </View>

              {/* Action Buttons underneath paper */}
              <View style={styles.exportButtonGroup}>
                <Pressable
                  style={[styles.createButton, !canExport && styles.createButtonDisabled]}
                  disabled={!canExport}
                  onPress={createPdf}
                >
                  <Ionicons name="print-outline" size={19} color="#FFF" />
                  <Text style={styles.createButtonText}>Print / Save as PDF · {totalMarks} Marks</Text>
                </Pressable>
              </View>
          </ScrollView>
        )}
      </View>

      <ReportQuestionModal
        visible={Boolean(reportTarget)}
        target={reportTarget}
        onClose={() => setReportTarget(null)}
        onSubmitted={(t) => {
          if (t.localKey) setReportedPdfKeys((prev) => new Set(prev).add(t.localKey!));
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#F4EEE5', overflow: 'hidden' },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', rowGap: 10, columnGap: 12, paddingHorizontal: 16, paddingBottom: 12, backgroundColor: '#FFFDF9', borderBottomWidth: 1, borderBottomColor: '#E9DED4' },
  headerWide: { paddingHorizontal: 32, paddingBottom: 12, flexWrap: 'nowrap' },
  headerLeftGroup: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1, minWidth: 220 },
  backButton: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: '#F4EEE5', flexShrink: 0 },
  headerCopy: { flex: 1, minWidth: 0 },
  title: { color: '#3D2D27', fontSize: 16, fontWeight: '800' },
  subtitle: { color: '#8B786D', fontSize: 11, marginTop: 2 },
  headerActionsRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0 },
  headerActionsRowMobile: { width: '100%', justifyContent: 'flex-start' },
  headerSlideButton: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 11, borderWidth: 1, borderColor: '#D9C8F0', backgroundColor: '#F9F5FF' },
  headerSlideButtonText: { color: '#7653A4', fontSize: 12, fontWeight: '700' },
  headerPreviewButton: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 11, borderWidth: 1, borderColor: '#E3D7CC', backgroundColor: '#FFFDF9' },
  headerPreviewButtonDisabled: { opacity: 0.5 },
  headerPreviewButtonText: { color: '#68564D', fontSize: 12, fontWeight: '700' },
  headerPreviewButtonTextDisabled: { color: '#A8988C' },
  headerExportButton: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 11, backgroundColor: '#C85C3E' },
  headerExportButtonDisabled: { backgroundColor: '#E5DCD4' },
  headerExportButtonText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  headerExportButtonTextDisabled: { color: '#A8988C' },

  /* Mobile Tab Bar */
  mobileTabBar: { flexDirection: 'row', backgroundColor: '#FFFDF9', borderBottomWidth: 1, borderBottomColor: '#E9DED4', paddingHorizontal: 16, paddingVertical: 8, gap: 10 },
  mobileTabBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 9, borderRadius: 10, borderWidth: 1, borderColor: '#E9DED4', backgroundColor: '#FFFDF9' },
  mobileTabBtnActive: { borderColor: '#C85C3E', backgroundColor: '#FFF4ED' },
  mobileTabBtnText: { fontSize: 12, fontWeight: '700', color: '#76645B' },
  mobileTabBtnTextActive: { color: '#C85C3E' },

  content: { width: '100%', alignSelf: 'center', padding: 16, paddingBottom: 36 },
  mobileBodyContainer: { flex: 1, width: '100%' },
  splitDesktopContainer: {
    flex: 1,
    flexDirection: 'row',
    width: '100%',
    maxWidth: 1600,
    alignSelf: 'center',
    paddingHorizontal: 28,
    gap: 24,
    overflow: 'hidden',
  },
  splitColumnContent: { paddingTop: 20, paddingBottom: 48 },
  builderColumn: { minWidth: 0 },
  setupColumn: { flex: 0.9, height: '100%' },
  paperColumn: { flex: 1.1, height: '100%' },

  cardHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 },
  sectionTitle: { color: '#3D2D27', fontSize: 14, fontWeight: '800' },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 14, marginBottom: 8 },
  linkText: { color: '#C85C3E', fontSize: 11, fontWeight: '700' },
  helperText: { color: '#8B786D', fontSize: 11, lineHeight: 16, marginTop: 2 },
  fieldLabel: { color: '#76645B', fontSize: 11, fontWeight: '700', marginTop: 12, marginBottom: 6 },
  textField: { minHeight: 40, paddingHorizontal: 11, paddingVertical: 8, borderWidth: 1, borderColor: '#E9DED4', borderRadius: 10, backgroundColor: '#FFF', color: '#3D2D27', fontSize: 12 },
  instructionsField: { minHeight: 64, textAlignVertical: 'top' },
  detailInputRow: { flexDirection: 'row', gap: 10 },
  detailInputCell: { flex: 1 },

  controlCard: { padding: 16, marginBottom: 16, borderWidth: 1, borderColor: '#EFE3D8', borderRadius: 16, backgroundColor: '#FFFDF9' },
  audienceCard: { padding: 12, marginBottom: 14, borderWidth: 1, borderColor: '#EFE3D8', borderRadius: 16, backgroundColor: '#FFFDF9', gap: 10 },
  audiencePillRow: { flexDirection: 'row', gap: 8 },
  audiencePill: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, paddingVertical: 10, paddingHorizontal: 10, borderRadius: 12, backgroundColor: '#F6EFE8', borderWidth: 1, borderColor: '#E9DED4' },
  audiencePillActive: { backgroundColor: '#C85C3E', borderColor: '#C85C3E' },
  audiencePillText: { fontSize: 12, fontWeight: '700', color: '#76645B' },
  audiencePillTextActive: { color: '#FFFFFF' },
  studentQuickBar: { paddingTop: 4, borderTopWidth: 1, borderTopColor: '#F1E7DD' },
  studentQuickLabel: { fontSize: 11, fontWeight: '700', color: '#76645B', marginBottom: 4 },
  modeGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  modeCard: { minHeight: 44, flexGrow: 1, flexBasis: '46%', flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, borderWidth: 1, borderColor: '#E9DED4', borderRadius: 12, backgroundColor: '#FFF' },
  modeCardSelected: { borderColor: '#C85C3E', backgroundColor: '#FFF6F0' },
  modeText: { color: '#76645B', fontSize: 11, fontWeight: '700' },
  modeTextSelected: { color: '#A84932' },

  chapterChipsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, marginTop: 4 },
  chapterChip: { maxWidth: 260, minHeight: 36, flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 10, borderWidth: 1, borderColor: '#E9DED4', borderRadius: 11, backgroundColor: '#FFF' },
  chapterChipSelected: { borderColor: '#C85C3E', backgroundColor: '#FFF6F0' },
  chapterChipText: { color: '#76645B', fontSize: 11, fontWeight: '600' },
  chapterChipTextSelected: { color: '#A84932', fontWeight: '700' },
  sectionTitleCluster: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  sectionCountMeta: { color: '#8D7A6E', fontSize: 11, fontWeight: '700', backgroundColor: '#F3ECE4', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 999 },
  sectionHeaderActions: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  linkMutedText: { color: '#7D6A5E', fontSize: 12, fontWeight: '600' },
  subjectGridWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  subjectGridCell: { flexBasis: '47%', flexGrow: 1, minHeight: 42, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 11, paddingVertical: 8, borderWidth: 1, borderColor: '#E9DED4', borderRadius: 11, backgroundColor: '#FFF' },
  organizedListStack: { flexDirection: 'column', gap: 6, marginTop: 6 },
  organizedListRow: { width: '100%', minHeight: 42, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 11, paddingVertical: 9, borderWidth: 1, borderColor: '#E9DED4', borderRadius: 11, backgroundColor: '#FFF' },
  organizedListRowCompact: { width: '100%', minHeight: 38, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 10, paddingVertical: 7, borderWidth: 1, borderColor: '#E9DED4', borderRadius: 10, backgroundColor: '#FFF' },
  organizedListRowSelected: { borderColor: '#C85C3E', backgroundColor: '#FFF6F0' },
  organizedIndexBadge: { width: 22, height: 22, borderRadius: 7, backgroundColor: '#F4ECE4', alignItems: 'center', justifyContent: 'center' },
  organizedIndexBadgeSelected: { backgroundColor: '#FCE5DA' },
  organizedIndexText: { color: '#7D6A5E', fontSize: 11, fontWeight: '700' },
  organizedIndexTextSelected: { color: '#A84932' },
  organizedRowText: { flex: 1, color: '#5F4F47', fontSize: 12, lineHeight: 16, fontWeight: '600' },
  organizedRowTextSelected: { color: '#8F3822', fontWeight: '700' },
  collapsedSummaryBar: { marginTop: 6, minHeight: 42, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 9, borderWidth: 1, borderColor: '#E9DED4', borderRadius: 11, backgroundColor: '#FFF9F4' },
  collapsedSummaryText: { flex: 1, color: '#6E5B52', fontSize: 12, fontWeight: '700' },

  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, marginTop: 6 },
  difficultyChip: { minHeight: 32, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, borderWidth: 1, borderColor: '#E9DED4', borderRadius: 16, backgroundColor: '#FFF' },
  difficultyText: { color: '#76645B', fontSize: 11 },

  inlineControl: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 10 },
  numberInput: { minWidth: 60, height: 38, paddingHorizontal: 9, borderWidth: 1, borderColor: '#E9DED4', borderRadius: 10, backgroundColor: '#FFF', color: '#3D2D27', textAlign: 'center', fontSize: 13, fontWeight: '700' },
  secondaryButton: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 8 },
  secondaryButtonText: { color: '#A84932', fontSize: 11, fontWeight: '700' },
  generateButton: { minHeight: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 14, borderWidth: 1, borderColor: '#E4C2B1', borderRadius: 12, backgroundColor: '#FFF8F3' },
  generateButtonText: { color: '#A84932', fontSize: 11, fontWeight: '800' },
  loadQuestionsBtn: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 12, borderRadius: 12, backgroundColor: '#C85C3E' },
  loadQuestionsBtnDisabled: { backgroundColor: '#D9C8BC' },
  loadQuestionsBtnText: { color: '#FFF', fontSize: 12, fontWeight: '800' },
  dirtyHintText: { color: '#A84932', fontSize: 11, fontWeight: '600', marginTop: 6 },
  topicGroupBox: { marginTop: 10, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: '#EFE3D8', backgroundColor: '#FAF5F0' },
  topicGroupHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6, gap: 8 },
  topicGroupTitle: { flex: 1, fontSize: 11, fontWeight: '800', color: '#5C4C44' },
  errorText: { color: '#B42318', fontSize: 11, lineHeight: 16, marginTop: 7 },
  loader: { marginVertical: 20 },
  message: { color: '#8B786D', fontSize: 11, lineHeight: 17, paddingVertical: 12 },

  imageButton: { minHeight: 36, alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 10, borderWidth: 1, borderColor: '#E4C2B1', borderRadius: 10, backgroundColor: '#FFF8F3', marginTop: 10 },
  removeImageText: { color: '#A84932', fontSize: 11, fontWeight: '700' },
  logoPreview: { width: 100, height: 60, borderRadius: 8, backgroundColor: '#F8F2EC' },
  logoControlsCard: { marginTop: 8, padding: 10, borderRadius: 10, borderWidth: 1, borderColor: '#EFE3D8', backgroundColor: '#FAF6F2' },
  logoStepBtn: { width: 32, height: 32, borderRadius: 8, borderWidth: 1, borderColor: '#E0CFC2', backgroundColor: '#FFF', alignItems: 'center', justifyContent: 'center' },
  sheetLogoTopCenter: { width: '100%', alignItems: 'center', justifyContent: 'center', marginBottom: 6 },

  /* Answer Key Layout Grid */
  answerLayoutGrid: { gap: 8, marginTop: 8 },
  answerLayoutCard: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderWidth: 1.5, borderColor: '#E9DED4', borderRadius: 12, backgroundColor: '#FFF' },
  answerLayoutCardSelected: { borderColor: '#C85C3E', backgroundColor: '#FFF7F2' },
  answerLayoutIconWrap: { width: 34, height: 34, borderRadius: 9, backgroundColor: '#F8F2EC', alignItems: 'center', justifyContent: 'center' },
  answerLayoutIconWrapSelected: { backgroundColor: '#FBE6DD' },
  answerLayoutTitle: { fontSize: 12, fontWeight: '700', color: '#3D2D27' },
  answerLayoutTitleSelected: { color: '#A84932' },
  answerLayoutSub: { fontSize: 10, color: '#8B786D', marginTop: 2, lineHeight: 14 },

  subsectionChip: { minHeight: 30, justifyContent: 'center', paddingHorizontal: 11, borderWidth: 1, borderColor: '#E9DED4', borderRadius: 15, backgroundColor: '#FFF' },
  subsectionChipActive: { borderColor: '#C85C3E', backgroundColor: '#FFF2EB' },
  subsectionChipText: { color: '#76645B', fontSize: 11, fontWeight: '700' },
  subsectionChipTextActive: { color: '#A84932' },

  switchRow: { minHeight: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginTop: 8, borderTopWidth: 1, borderTopColor: '#F1E8E0' },
  switchCopy: { flex: 1 },
  switchTitle: { color: '#3D2D27', fontSize: 12, fontWeight: '700' },
  reviewPaperJumpBtn: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 14, backgroundColor: '#C85C3E', marginVertical: 10 },
  reviewPaperJumpBtnText: { color: '#FFF', fontSize: 13, fontWeight: '800' },

  /* ══════════════════════════════════════════════════════
     REALISTIC PAPER SHEET STYLING
  ══════════════════════════════════════════════════════ */
  paperSheetCard: {
    position: 'relative',
    overflow: 'hidden',
    backgroundColor: '#FFFFFF',
    borderRadius: 4,
    borderWidth: 1,
    borderColor: '#111111',
    padding: 24,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 8,
    elevation: 2,
  },
  paperSheetCardMobile: {
    padding: 14,
  },
  sheetWatermarkOverlay: {
    position: 'absolute',
    top: 40,
    left: 0,
    right: 0,
    bottom: 40,
    alignItems: 'center',
    justifyContent: 'space-around',
    zIndex: 25,
    overflow: 'hidden',
  },
  sheetWatermarkText: {
    fontSize: 38,
    fontWeight: '700',
    color: 'rgba(120, 120, 120, 0.14)',
    letterSpacing: 3,
    transform: [{ rotate: '-32deg' }],
    textAlign: 'center',
    fontFamily: Platform.OS === 'web' ? '"Times New Roman", Times, Georgia, serif' : 'serif',
  },
  sheetHeaderCard: {
    paddingBottom: 6,
    marginBottom: 14,
  },
  sheetHeaderTopGrid: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  sheetLogoSlot: { width: 64, alignItems: 'flex-start', justifyContent: 'center' },
  sheetHeaderCenter: { flex: 1, alignItems: 'center' },
  sheetLogo: { width: 60, height: 60 },
  sheetInstitutionWrap: { borderBottomWidth: 1, borderBottomColor: '#111111', paddingHorizontal: 16, paddingBottom: 3, marginBottom: 5 },
  sheetInstitution: { fontSize: 12, fontWeight: '600', color: '#111111', textTransform: 'uppercase', letterSpacing: 0.5, textAlign: 'center', fontFamily: Platform.OS === 'web' ? '"Times New Roman", Times, Georgia, serif' : 'serif' },
  sheetTitle: { fontSize: 18, fontWeight: '700', color: '#000000', marginTop: 2, textAlign: 'center', letterSpacing: 0.4, fontFamily: Platform.OS === 'web' ? '"Times New Roman", Times, Georgia, serif' : 'serif' },
  sheetSubject: { fontSize: 13, fontWeight: '700', color: '#000000', marginTop: 3, textAlign: 'center', fontFamily: Platform.OS === 'web' ? '"Times New Roman", Times, Georgia, serif' : 'serif' },
  sheetSession: { fontSize: 11, fontWeight: '400', color: '#111111', marginTop: 3, textAlign: 'center', fontFamily: Platform.OS === 'web' ? '"Times New Roman", Times, Georgia, serif' : 'serif' },
  sheetInfoTable: {
    flexDirection: 'row',
    width: '100%',
    borderWidth: 1,
    borderColor: '#000000',
    marginTop: 12,
  },
  sheetInfoCell: {
    flex: 1,
    borderRightWidth: 1,
    borderRightColor: '#000000',
    paddingVertical: 6,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetInfoCellMobileTopLeft: { flexBasis: '50%', minWidth: '50%', borderRightWidth: 1, borderBottomWidth: 1, borderBottomColor: '#000000' },
  sheetInfoCellMobileTopRight: { flexBasis: '50%', minWidth: '50%', borderRightWidth: 0, borderBottomWidth: 1, borderBottomColor: '#000000' },
  sheetInfoCellMobileBotLeft: { flexBasis: '50%', minWidth: '50%', borderRightWidth: 1 },
  sheetInfoCellMobileBotRight: { flexBasis: '50%', minWidth: '50%', borderRightWidth: 0 },
  sheetInfoLabel: { fontSize: 9.5, fontWeight: '700', color: '#000000', textAlign: 'center', fontFamily: Platform.OS === 'web' ? '"Times New Roman", Times, Georgia, serif' : 'serif' },
  sheetInfoVal: { fontSize: 10.5, fontWeight: '400', color: '#111111', textAlign: 'center', marginTop: 2, fontFamily: Platform.OS === 'web' ? '"Times New Roman", Times, Georgia, serif' : 'serif' },
  sheetMetaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', width: '100%', marginTop: 10, paddingTop: 6, borderTopWidth: 1, borderTopColor: '#CCCCCC' },
  sheetMetaItem: { fontSize: 11, color: '#222222', fontWeight: '600' },
  sheetMetaMarks: { fontSize: 11, fontWeight: '700', color: '#000000' },
  sheetStudentFieldsRow: { flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, width: '100%', marginTop: 10, paddingTop: 6, borderTopWidth: 1, borderTopColor: '#BBBBBB', borderStyle: 'dashed' },
  sheetStudentFieldText: { fontSize: 10.5, color: '#111111', fontWeight: '600', fontFamily: Platform.OS === 'web' ? '"Times New Roman", Times, Georgia, serif' : 'serif' },
  sheetInstructionsBox: { width: '100%', marginTop: 10, paddingTop: 8, paddingBottom: 10, borderTopWidth: 1, borderTopColor: '#000000', borderBottomWidth: 1.5, borderBottomColor: '#000000' },
  sheetBoldRule: { width: '100%', marginTop: 10, borderBottomWidth: 1.5, borderBottomColor: '#000000' },
  sheetInstructionsTitle: { fontSize: 12, fontWeight: '700', color: '#000000', textAlign: 'center', textDecorationLine: 'underline', marginBottom: 6, letterSpacing: 0.4, fontFamily: Platform.OS === 'web' ? '"Times New Roman", Times, Georgia, serif' : 'serif' },
  sheetInstructionsText: { fontSize: 11, color: '#111111', lineHeight: 18, marginBottom: 2, fontFamily: Platform.OS === 'web' ? '"Times New Roman", Times, Georgia, serif' : 'serif' },

  questionsListSheet: { gap: 10 },
  emptySheetState: { alignItems: 'center', paddingVertical: 40, gap: 8 },
  emptySheetTitle: { fontSize: 14, fontWeight: '800', color: '#3D2D27' },
  emptySheetSub: { fontSize: 11, color: '#8B786D', textAlign: 'center' },
  sheetFooterWrap: { marginTop: 22, paddingTop: 8, borderTopWidth: 1, borderTopColor: '#000000', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  sheetFooterText: { flex: 1, fontSize: 9.5, color: '#111111', fontFamily: Platform.OS === 'web' ? '"Times New Roman", Times, Georgia, serif' : 'serif' },
  sheetFooterCenter: { fontSize: 9.5, fontWeight: '700', color: '#111111', textAlign: 'center', fontFamily: Platform.OS === 'web' ? '"Times New Roman", Times, Georgia, serif' : 'serif' },
  sheetFooterRight: { flex: 1, fontSize: 9.5, color: '#111111', textAlign: 'right', fontFamily: Platform.OS === 'web' ? '"Times New Roman", Times, Georgia, serif' : 'serif' },

  /* Question Preview Card in Sheet (Official Black & White Serif) */
  previewCard: { paddingVertical: 10, paddingHorizontal: 8, borderWidth: 1, borderColor: 'transparent', borderRadius: 6, backgroundColor: 'transparent' },
  previewCardSelected: { borderColor: '#C85C3E', backgroundColor: '#FFF9F5' },
  selectQuestionCheckbox: { padding: 2, marginRight: 2 },
  bulkActionPanel: { marginBottom: 14, padding: 10, borderRadius: 10, borderWidth: 1, borderColor: '#E4C2B1', backgroundColor: '#FFF8F3', gap: 8 },
  bulkTopRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
  bulkSelectAllBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: '#E4C2B1', backgroundColor: '#FFFFFF' },
  bulkSelectAllText: { fontSize: 11, fontWeight: '700', color: '#3D2D27' },
  bulkSelectedBadgeRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  bulkSelectedBadge: { fontSize: 11, fontWeight: '800', color: '#FFFFFF', backgroundColor: '#C85C3E', paddingHorizontal: 9, paddingVertical: 3, borderRadius: 10 },
  bulkHintText: { fontSize: 10.5, color: '#76645B' },
  bulkToolsWrap: { gap: 8, paddingTop: 6, borderTopWidth: 1, borderTopColor: '#F0DFD3' },
  bulkActionLabel: { fontSize: 11, fontWeight: '700', color: '#3D2D27' },
  bulkChipsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  bulkMoveChip: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 9, paddingVertical: 5, borderRadius: 8, borderWidth: 1, borderColor: '#DCC9BC', backgroundColor: '#FFFFFF' },
  bulkMoveChipText: { fontSize: 10.5, fontWeight: '700', color: '#3D2D27' },
  bulkCreateRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  bulkCreateGroup: { flex: 1, minWidth: 210, flexDirection: 'row', alignItems: 'center', gap: 6 },
  bulkNameInput: { flex: 1, height: 32, paddingHorizontal: 8, borderRadius: 7, borderWidth: 1, borderColor: '#E0CFC2', backgroundColor: '#FFFFFF', fontSize: 11, color: '#2F2925' },
  bulkPrimaryActionBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, height: 32, borderRadius: 7, backgroundColor: '#C85C3E' },
  bulkPrimaryActionText: { color: '#FFFFFF', fontSize: 10.5, fontWeight: '800' },
  bulkSecondaryActionBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, height: 32, borderRadius: 7, borderWidth: 1, borderColor: '#C85C3E', backgroundColor: '#FFFFFF' },
  bulkSecondaryActionText: { color: '#A84932', fontSize: 10.5, fontWeight: '700' },
  bulkTargetRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  bulkTargetLabel: { fontSize: 10.5, fontWeight: '700', color: '#5C4C44' },
  bulkTargetPill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 12, borderWidth: 1, borderColor: '#E0CFC2', backgroundColor: '#FFFFFF' },
  bulkTargetPillActive: { borderColor: '#C85C3E', backgroundColor: '#FBEAE3' },
  bulkTargetPillText: { fontSize: 10, fontWeight: '600', color: '#5C4C44' },
  bulkTargetPillTextActive: { color: '#A84932', fontWeight: '800' },
  bulkFooterRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, paddingTop: 4 },
  bulkMarksRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 5 },
  bulkMarkChip: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, borderWidth: 1, borderColor: '#DCC9BC', backgroundColor: '#FFFFFF' },
  bulkMarkChipText: { fontSize: 10.5, fontWeight: '700', color: '#3D2D27' },
  bulkMarkInput: { width: 52, height: 28, paddingHorizontal: 6, borderRadius: 6, borderWidth: 1, borderColor: '#E0CFC2', backgroundColor: '#FFFFFF', fontSize: 10.5, color: '#2F2925', textAlign: 'center' },
  bulkDeleteBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 11, paddingVertical: 6, borderRadius: 7, backgroundColor: '#B42318' },
  bulkDeleteBtnText: { color: '#FFFFFF', fontSize: 10.5, fontWeight: '800' },
  previewHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 6 },
  previewHeadingLeft: { flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 },
  previewNumBadge: { minWidth: 26, alignItems: 'flex-start', justifyContent: 'center' },
  previewNumber: { color: '#000000', fontSize: 12, fontWeight: '700', fontFamily: Platform.OS === 'web' ? '"Times New Roman", Times, Georgia, serif' : 'serif' },
  questionChapter: { color: '#555555', fontSize: 10, fontWeight: '600' },
  questionSourceTag: { color: '#777777', fontSize: 9, marginTop: 1 },
  markField: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  markInput: { width: 34, height: 26, paddingHorizontal: 3, borderWidth: 1, borderColor: '#CCCCCC', borderRadius: 4, color: '#000000', textAlign: 'center', fontSize: 10.5, fontWeight: '600', backgroundColor: '#FFF', fontFamily: Platform.OS === 'web' ? '"Times New Roman", Times, Georgia, serif' : 'serif' },
  markSuffix: { color: '#111111', fontSize: 10.5, fontFamily: Platform.OS === 'web' ? '"Times New Roman", Times, Georgia, serif' : 'serif' },
  customOrderActions: { flexDirection: 'row', alignItems: 'center', gap: 8, marginLeft: 8 },

  questionDisplayBlock: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginVertical: 2, paddingLeft: 26 },
  mathTextContainer: { flex: 1 },
  previewQuestionMath: { color: '#000000', fontSize: 13, lineHeight: 20, fontWeight: '400', fontFamily: Platform.OS === 'web' ? '"Times New Roman", Times, Georgia, serif' : 'serif' },
  editQuestionToggle: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 4, borderWidth: 1, borderColor: '#D4D4D4', backgroundColor: '#FAFAFA' },
  editQuestionToggleText: { color: '#333333', fontSize: 10, fontWeight: '600' },

  optionsList: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8, paddingLeft: 32 },
  optionItemRow: { minWidth: '45%', flexGrow: 1, flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  optionLetterText: { color: '#000000', fontSize: 12, fontWeight: '400', marginTop: 1, fontFamily: Platform.OS === 'web' ? '"Times New Roman", Times, Georgia, serif' : 'serif' },
  optionContentWrap: { flex: 1 },
  optionMathText: { color: '#000000', fontSize: 12, lineHeight: 18, fontFamily: Platform.OS === 'web' ? '"Times New Roman", Times, Georgia, serif' : 'serif' },
  sheetAnswerLinesWrap: { marginTop: 8, paddingLeft: 32, gap: 16 },
  sheetAnswerLine: { height: 1, borderBottomWidth: 1, borderBottomColor: '#333333', width: '100%' },

  /* Inline Teacher Master Key in Sheet */
  keyPreview: { marginTop: 10, padding: 10, borderRadius: 8, backgroundColor: '#F8F4EE', gap: 6 },
  answerRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  keyLabel: { color: '#4F936C', fontSize: 11, fontWeight: '800' },
  keyText: { color: '#065F46', fontSize: 11, fontWeight: '700' },
  answerMathWrap: { flex: 1 },
  explanationRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: 4 },
  explanationLabel: { color: '#76645B', fontSize: 11, fontWeight: '800' },
  explanationText: { color: '#5C4C44', fontSize: 11, lineHeight: 16 },
  explanationMathWrap: { flex: 1 },

  /* ══════════════════════════════════════════════════════
     SEPARATE END PAGE PREVIEW STYLES
  ══════════════════════════════════════════════════════ */
  separateEndPageContainer: { marginTop: 24 },
  pageBreakDivider: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 16 },
  pageBreakLine: { flex: 1, height: 1.5, backgroundColor: '#D8C7B8' },
  pageBreakBadge: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 11, paddingVertical: 4, borderRadius: 14, borderWidth: 1, borderColor: '#D8C7B8', backgroundColor: '#F8F2EC' },
  pageBreakBadgeText: { fontSize: 10, fontWeight: '800', color: '#C85C3E', letterSpacing: 0.5 },

  separateEndPageCard: {
    backgroundColor: '#FFFCFA',
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: '#E8DCD2',
    padding: 18,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 6,
    elevation: 2,
  },
  separateEndPageHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingBottom: 12, marginBottom: 14, borderBottomWidth: 1.5, borderBottomColor: '#EFE7DE' },
  separateEndPageIconWrap: { width: 32, height: 32, borderRadius: 8, backgroundColor: '#FDECE6', alignItems: 'center', justifyContent: 'center' },
  separateEndPageTitle: { fontSize: 13, fontWeight: '800', color: '#3D2D27' },
  separateEndPageSub: { fontSize: 10.5, color: '#8B786D', marginTop: 2 },

  answerKeyGridBox: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  answerKeyGridCell: { minWidth: 64, flexGrow: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 11, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: '#E8DDD2', backgroundColor: '#FFF' },
  answerKeyGridCellNum: { fontSize: 11, fontWeight: '700', color: '#76645B' },
  answerKeyGridCellVal: { fontSize: 12, fontWeight: '900', color: '#C85C3E' },

  solutionsListWrap: { gap: 10 },
  solutionSheetCard: { padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#EBE2D8', backgroundColor: '#FFF' },
  solutionSheetHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: 6 },
  solutionSheetQNum: { fontSize: 12, fontWeight: '800', color: '#7653A4' },
  solutionSheetAnsBadge: { flexShrink: 1, maxWidth: '100%', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: '#F4EEFB' },
  solutionSheetAnsText: { fontSize: 11, fontWeight: '800', color: '#7653A4' },
  solutionSheetExplText: { fontSize: 12, color: '#3D2D27', lineHeight: 18 },
  solutionSheetEmptyText: { fontSize: 11, fontStyle: 'italic', color: '#8B786D' },

  /* ══════════════════════════════════════════════════════
     PER-QUESTION RICH INLINE EDITOR
  ══════════════════════════════════════════════════════ */
  questionEditorCard: {
    padding: 14,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#C85C3E',
    backgroundColor: '#FFFDF9',
    marginTop: 6,
    marginBottom: 6,
  },
  editorFieldLabel: { fontSize: 11, fontWeight: '800', color: '#3D2D27', marginBottom: 4 },
  editorHelperText: { fontSize: 10, color: '#8B786D', marginBottom: 8 },
  editorTextInput: {
    minHeight: 52,
    borderWidth: 1,
    borderColor: '#E9DED4',
    borderRadius: 8,
    padding: 9,
    backgroundColor: '#FFF',
    color: '#2F2925',
    fontSize: 12,
    textAlignVertical: 'top',
  },
  editorSingleInput: {
    height: 38,
    borderWidth: 1,
    borderColor: '#E9DED4',
    borderRadius: 8,
    paddingHorizontal: 9,
    backgroundColor: '#FFF',
    color: '#2F2925',
    fontSize: 12,
  },
  editorOptionRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 },
  editorCorrectRadio: { padding: 2 },
  editorCorrectRadioActive: {},
  editorOptionBadge: { width: 22, height: 22, borderRadius: 11, backgroundColor: '#EFE7DE', alignItems: 'center', justifyContent: 'center' },
  editorOptionBadgeText: { fontSize: 10, fontWeight: '800', color: '#5C4C44' },
  editorOptionInput: { flex: 1, height: 36, borderWidth: 1, borderColor: '#E9DED4', borderRadius: 8, paddingHorizontal: 8, backgroundColor: '#FFF', fontSize: 12, color: '#2F2925' },
  editorRemoveOptBtn: { padding: 4 },
  editorAddOptBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 6, alignSelf: 'flex-start' },
  editorAddOptBtnText: { fontSize: 11, fontWeight: '700', color: '#7653A4' },
  editorActionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 10, marginTop: 14 },
  editorResetBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8, borderWidth: 1, borderColor: '#E9DED4' },
  editorResetBtnText: { fontSize: 11, fontWeight: '600', color: '#76645B' },
  editorSaveBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 14, paddingVertical: 7, borderRadius: 8, backgroundColor: '#4F936C' },
  editorSaveBtnText: { fontSize: 11, fontWeight: '800', color: '#FFF' },

  manualImagePreview: { width: '100%', height: 160, borderRadius: 8, backgroundColor: '#F8F2EC', marginTop: 8 },
  exportButtonGroup: { marginTop: 16 },
  createButton: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 14, backgroundColor: '#C85C3E' },
  createButtonDisabled: { opacity: 0.5 },
  createButtonText: { color: '#FFF', fontSize: 13, fontWeight: '800' },
  loadingRow: { minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 10 },

  /* Custom Mode Section styling */
  sectionEditor: { padding: 12, marginBottom: 10, borderWidth: 1, borderColor: '#E9DED4', borderRadius: 12, backgroundColor: '#FFF' },
  sectionEditorActive: { borderColor: '#C85C3E', backgroundColor: '#FFFBF8' },
  sectionEditorHeading: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 },
  sectionIndex: { color: '#C85C3E', fontSize: 12, fontWeight: '800' },
  sectionTitleInput: { flex: 1, height: 34, borderWidth: 1, borderColor: '#E9DED4', borderRadius: 8, paddingHorizontal: 8, fontSize: 12, fontWeight: '700', color: '#3D2D27' },
  addSectionButton: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderWidth: 1, borderColor: '#E4C2B1', borderRadius: 8 },
  quickOrganizeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 },
  quickOrganizeBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 9, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: '#E4C2B1', backgroundColor: '#FFF7F2' },
  quickOrganizeText: { color: '#A84932', fontSize: 10.5, fontWeight: '700' },
  addSubsectionButton: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 8, paddingVertical: 4, borderWidth: 1, borderColor: '#E4C2B1', borderStyle: 'dashed', borderRadius: 14 },
  addSubsectionText: { color: '#A84932', fontSize: 10, fontWeight: '700' },
  reviewSection: { marginBottom: 14, paddingBottom: 10, borderBottomWidth: 1, borderBottomColor: '#DDDDDD' },
  reviewSectionHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  reviewSectionTitle: { fontSize: 14, fontWeight: '700', color: '#000000', textAlign: 'center', letterSpacing: 0.4, fontFamily: Platform.OS === 'web' ? '"Times New Roman", Times, Georgia, serif' : 'serif' },
  reviewSectionMarks: { width: 70, fontSize: 11, fontWeight: '700', color: '#000000', textAlign: 'right', fontFamily: Platform.OS === 'web' ? '"Times New Roman", Times, Georgia, serif' : 'serif' },
  reviewSubsectionTitle: { fontSize: 12, fontWeight: '700', fontStyle: 'italic', color: '#111111', marginVertical: 6, fontFamily: Platform.OS === 'web' ? '"Times New Roman", Times, Georgia, serif' : 'serif' },

  /* Active Part Controls */
  activePartBox: { marginTop: 10, padding: 10, backgroundColor: '#FAF5EF', borderRadius: 10, borderWidth: 1, borderColor: '#EBDDCF' },
  activePartHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 },
  activePartTitleInput: { flex: 1, height: 32, fontSize: 12.5, fontWeight: '700', color: '#3D2D27', paddingVertical: 2, paddingHorizontal: 8, backgroundColor: '#FFFFFF', borderRadius: 6, borderWidth: 1, borderColor: '#E0D0C2' },
  removePartBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, backgroundColor: '#FDECE6' },
  removePartBtnText: { fontSize: 11, fontWeight: '700', color: '#A84932' },
  partStatsRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 6, borderBottomWidth: 1, borderBottomColor: '#EDE2D7' },
  partStatsText: { fontSize: 11.5, color: '#76645B' },
  emptyPartText: { fontSize: 11.5, color: '#A49186', fontStyle: 'italic', paddingVertical: 8 },
  partQuestionsScroll: { maxHeight: 220, marginVertical: 6 },
  partQuestionItem: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: 8, marginBottom: 6, borderRadius: 8, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#EBDDCF' },
  partQuestionItemActive: { borderColor: '#C85C3E', backgroundColor: '#FFF7F4' },
  partQuestionItemPrompt: { fontSize: 12, color: '#3D2D27', fontWeight: '600', lineHeight: 16 },
  partQuestionItemMeta: { fontSize: 10, color: '#8D7A6F', marginTop: 2 },
  partAssignBadge: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 10, backgroundColor: '#F7EDE6' },
  partAssignBadgeActive: { backgroundColor: '#C85C3E' },
  partAssignBadgeText: { fontSize: 10.5, fontWeight: '700', color: '#C85C3E' },
  manualInputWrap: { marginTop: 8, paddingTop: 8, borderTopWidth: 1, borderTopColor: '#EDE2D7' },
  manualTextInput: { fontSize: 12, color: '#3D2D27', padding: 8, backgroundColor: '#FFFFFF', borderRadius: 6, borderWidth: 1, borderColor: '#E0D0C2', minHeight: 44 },
  manualActionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 6 },
  manualMarksInput: { width: 40, height: 28, paddingHorizontal: 4, fontSize: 12, fontWeight: '700', textAlign: 'center', backgroundColor: '#FFFFFF', borderRadius: 6, borderWidth: 1, borderColor: '#E0D0C2', color: '#3D2D27' },
  manualAddBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6, backgroundColor: '#C85C3E' },
  manualAddBtnText: { fontSize: 11, fontWeight: '700', color: '#FFFFFF' },

  /* Quality Cards Deck Picker */
  qualityDeckBox: { marginTop: 12, padding: 12, borderRadius: 12, backgroundColor: '#FAF5EF', borderWidth: 1, borderColor: '#EBDDCF', gap: 8 },
  qualityDeckTopBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  qualityDeckTitle: { fontSize: 12.5, fontWeight: '800', color: '#3D2D27' },
  commitSelectedBtn: { minHeight: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, borderRadius: 10, backgroundColor: '#4F936C', paddingHorizontal: 12 },
  commitSelectedBtnText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  qualityTierCard: { borderRadius: 10, borderWidth: 1, borderColor: '#E4D5C7', backgroundColor: '#FFFFFF', overflow: 'hidden' },
  qualityTierCardHasPicks: { borderColor: '#C85C3E' },
  qualityTierHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 9, backgroundColor: '#FFFDFB' },
  qualityTierBadge: { minWidth: 28, height: 24, paddingHorizontal: 6, borderRadius: 6, backgroundColor: '#FBEAE3', alignItems: 'center', justifyContent: 'center' },
  qualityTierBadgeText: { fontSize: 11, fontWeight: '800', color: '#C85C3E' },
  qualityTierLabel: { fontSize: 12, fontWeight: '800', color: '#3D2D27' },
  qualityTierMeta: { fontSize: 10.5, color: '#76645B', marginTop: 1 },
  qualitySelectCardBtn: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 7, borderWidth: 1, borderColor: '#E4C2B1', backgroundColor: '#FFF6F0' },
  qualitySelectCardBtnActive: { backgroundColor: '#C85C3E', borderColor: '#C85C3E' },
  qualitySelectCardBtnText: { fontSize: 10.5, fontWeight: '700', color: '#A84932' },
  qualityTierBody: { borderTopWidth: 1, borderTopColor: '#EFE5DC', padding: 8, gap: 6, backgroundColor: '#FCF9F6' },
  qualityQuestionRow: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 8, borderRadius: 8, borderWidth: 1, borderColor: '#EBDDCF', backgroundColor: '#FFFFFF' },
  qualityQuestionRowSelected: { borderColor: '#C85C3E', backgroundColor: '#FFF7F4' },
  qualityQuestionMetaRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 4 },
  qualityScorePill: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: '#FFF4DE' },
  qualityScorePillText: { fontSize: 10, fontWeight: '800', color: '#945200' },
  qualityDiffTag: { fontSize: 9.5, fontWeight: '700', color: '#5C4C44', backgroundColor: '#F3ECE5', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5 },
  qualityDiagramTag: { fontSize: 9.5, fontWeight: '700', color: '#2F6F4E', backgroundColor: '#E8F5EE', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5 },
  qualityCodeTag: { fontSize: 9.5, fontWeight: '600', color: '#8D7A6F' },
  qualityQuestionText: { fontSize: 12, fontWeight: '600', color: '#2F2925', lineHeight: 18 },
  qualityOptionsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  qualityOptionChip: { flexDirection: 'row', alignItems: 'flex-start', gap: 4, minWidth: '45%', flexShrink: 1 },
  qualityOptionLetter: { fontSize: 10.5, fontWeight: '700', color: '#76645B', marginTop: 2 },
  qualityOptionsPreview: { fontSize: 11, color: '#5A4A42', lineHeight: 16 },
  twoColPreviewBanner: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: '#FFF6F0', borderWidth: 1, borderColor: '#F0D8C9', marginBottom: 10 },
  twoColPreviewBannerText: { fontSize: 10.5, fontWeight: '700', color: '#A84932' },
  previewTwoColWrap: { flexDirection: 'row', alignItems: 'stretch', gap: 10 },
  previewColHalf: { flex: 1, minWidth: 0, gap: 6 },
  previewColDivider: { width: 1, backgroundColor: '#111111', marginVertical: 4 },
  bilingualPreviewGrid: { flexDirection: 'row', alignItems: 'stretch', gap: 10, marginTop: 4 },
  bilingualPreviewColLeft: { flex: 1, minWidth: 0 },
  bilingualPreviewColRight: { flex: 1, minWidth: 0 },
  bilingualPreviewDividerV: { width: 1, backgroundColor: '#111111' },
  bilingualPreviewLangTag: { fontSize: 10, fontWeight: '800', color: '#C85C3E', textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 4 },
});
