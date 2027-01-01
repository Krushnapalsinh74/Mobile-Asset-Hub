import { Platform } from 'react-native';
import * as Print from 'expo-print';
import { renderLatexToHtml } from '@/utils/latex';
import type { DownloadedPdfRecord, PdfQuestionSnapshot } from '@/context/AppContext';

function escapeHtml(value: unknown): string {
  const str = value == null ? '' : String(value);
  return str.replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]!);
}

function cleanOptionText(option: unknown): string {
  const str = option == null ? '' : String(option);
  return str.replace(/^(?:\(?[A-Ea-e]\)?[.:\-]\s*|\(?[A-Ea-e]\)\s*)/, '').trim();
}

function extractLetterOrAnswer(question: PdfQuestionSnapshot): string {
  const answer = (question.answer || '').trim();
  const options = Array.isArray(question.options) ? question.options : [];
  const letter = answer.match(/^([A-E])(?:[).:]|$)/i)?.[1]?.toUpperCase();
  if (letter) return `(${letter})`;
  if (options.length) {
    const matchIdx = options.findIndex(
      (o) => cleanOptionText(o).toLowerCase() === cleanOptionText(answer).toLowerCase()
    );
    if (matchIdx >= 0) return `(${String.fromCharCode(65 + matchIdx)})`;
  }
  return answer || '—';
}

export function printHtmlOnWeb(html: string) {
  if (typeof window === 'undefined') return;

  const printWindow = window.open('', '_blank', 'width=950,height=900');
  if (printWindow) {
    printWindow.document.open();
    printWindow.document.write(html);
    printWindow.document.close();
    printWindow.focus();
    setTimeout(() => {
      try {
        printWindow.print();
      } catch (e) {
        console.warn('Popup print trigger warning:', e);
      }
    }, 600);
    return;
  }

  const oldFrame = document.getElementById('__question_paper_print_frame__');
  if (oldFrame && oldFrame.parentNode) {
    oldFrame.parentNode.removeChild(oldFrame);
  }

  const iframe = document.createElement('iframe');
  iframe.id = '__question_paper_print_frame__';
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '210mm';
  iframe.style.height = '297mm';
  iframe.style.border = 'none';
  iframe.style.opacity = '0.01';
  iframe.style.pointerEvents = 'none';
  iframe.style.zIndex = '-99999';

  document.body.appendChild(iframe);

  const frameDoc = iframe.contentWindow?.document;
  if (frameDoc) {
    frameDoc.open();
    frameDoc.write(html);
    frameDoc.close();
    let hasTriggered = false;
    const triggerPrint = () => {
      if (hasTriggered) return;
      hasTriggered = true;
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } catch (e) {
        console.warn('Iframe print error:', e);
      } finally {
        setTimeout(() => {
          if (document.body.contains(iframe)) {
            document.body.removeChild(iframe);
          }
        }, 60000);
      }
    };
    if (iframe.contentWindow) {
      iframe.contentWindow.onload = () => setTimeout(triggerPrint, 350);
    }
    setTimeout(triggerPrint, 700);
  }
}

export function buildPdfRecordHtml(record: DownloadedPdfRecord): string {
  const langs = record.languages && record.languages.length > 0
    ? record.languages
    : (record.language ? record.language.split(',').map((s) => s.trim()).filter(Boolean) : []);
  const isBilingualSideBySide = langs.length === 2 && record.columnLayout === 'double';
  const isTwoCol = !isBilingualSideBySide && record.columnLayout === 'double';
  const answerMode = record.answerKeyMode || 'solutions_end';
  const title = record.title || `${record.subjectName} Practice Sheet`;

  const renderOptsHtml = (rawOpts?: string[]) => {
    const opts = Array.isArray(rawOpts) ? rawOpts.map((o) => cleanOptionText(o)) : [];
    if (!opts.length) return '';
    const maxLen = Math.max(...opts.map((o) => o.length), 0);
    const hasMulti = opts.some((o) => o.includes('\n') || o.includes('$$') || o.includes('\\['));
    const gridClass = isBilingualSideBySide
      ? 'optionsGrid2'
      : !hasMulti && maxLen <= 18
        ? 'optionsGrid4'
        : !hasMulti && maxLen <= 44
          ? 'optionsGrid2'
          : 'optionsGrid1';
    return `<div class="optionsGrid ${gridClass}">${opts
      .map((opt, oi) => `<div class="optionCell"><span class="optionLabel">(${String.fromCharCode(65 + oi)})</span><span class="optionText">${renderLatexToHtml(opt)}</span></div>`)
      .join('')}</div>`;
  };

  const questionsHtml = record.questions
    .map((q, idx) => {
      const ans = q.answer ? cleanOptionText(q.answer) : '';
      const expl = q.explanation || q.solution || '';
      if (isBilingualSideBySide) {
        const l1 = langs[0]!;
        const l2 = langs[1]!;
        const tr1 = q.translations?.[l1];
        const tr2 = q.translations?.[l2];
        const q1 = tr1?.question || q.question;
        const o1 = tr1?.options?.length === q.options?.length ? tr1?.options : q.options;
        const e1 = tr1?.explanation || tr1?.solution || expl;
        const q2 = tr2?.question || q.question;
        const o2 = tr2?.options?.length === q.options?.length ? tr2?.options : q.options;
        const e2 = tr2?.explanation || tr2?.solution || expl;
        const marksLabel = typeof q.marks === 'number' ? `[${q.marks}]` : '';
        return `<article class="question bilingualSplit">
          <div class="biCol biColLeft">
            <div class="promptRow"><span class="qNum">${idx + 1}.</span><div class="qText">${renderLatexToHtml(q1)}</div><span></span></div>
            ${renderOptsHtml(o1)}
            ${answerMode === 'inline' && ans ? `<div class="inlineAnswer"><strong>Answer:</strong> ${renderLatexToHtml(ans)}</div>` : ''}
            ${answerMode === 'inline' && e1 ? `<div class="inlineExplanation">${renderLatexToHtml(e1)}</div>` : ''}
          </div>
          <div class="biCol biColRight">
            <div class="promptRow"><span class="qNum">${idx + 1}.</span><div class="qText">${renderLatexToHtml(q2)}</div><span class="qMarks">${marksLabel}</span></div>
            ${renderOptsHtml(o2)}
            ${answerMode === 'inline' && ans ? `<div class="inlineAnswer"><strong>Answer:</strong> ${renderLatexToHtml(ans)}</div>` : ''}
            ${answerMode === 'inline' && e2 ? `<div class="inlineExplanation">${renderLatexToHtml(e2)}</div>` : ''}
          </div>
        </article>`;
      }
      const optsHtml = renderOptsHtml(q.options);
      const inlineAns = answerMode === 'inline' && ans
        ? `<div class="inlineAnswer"><strong>Answer:</strong> ${renderLatexToHtml(ans)}</div>`
        : '';
      const inlineExp = answerMode === 'inline' && expl
        ? `<div class="inlineExplanation"><strong>Explanation:</strong> ${renderLatexToHtml(expl)}</div>`
        : '';
      const marksLabel = typeof q.marks === 'number' ? `[${q.marks}]` : '';
      return `<article class="question"><div class="promptRow"><span class="qNum">${idx + 1}.</span><div class="qText">${renderLatexToHtml(q.question)}</div><span class="qMarks">${marksLabel}</span></div>${optsHtml}${inlineAns}${inlineExp}</article>`;
    })
    .join('');

  let endHtml = '';
  if (answerMode === 'key_end') {
    endHtml = `<div class="pageBreak"></div><section class="separateEndPage"><div class="endPageBanner"><h2 class="endSectionTitle">${escapeHtml(title)} — ANSWER KEY</h2></div><div class="answerKeyGrid">${record.questions
      .map((q, idx) => `<div class="keyCell"><span class="keyNum">Q${idx + 1}</span><span class="keyVal">${escapeHtml(extractLetterOrAnswer(q))}</span></div>`)
      .join('')}</div></section>`;
  } else if (answerMode === 'solutions_end') {
    endHtml = `<div class="pageBreak"></div><section class="separateEndPage"><div class="endPageBanner"><h2 class="endSectionTitle">${escapeHtml(title)} — SOLUTIONS</h2></div>${record.questions
      .map((q, idx) => {
        const ans = q.answer ? cleanOptionText(q.answer) : extractLetterOrAnswer(q);
        const expl = q.explanation || q.solution || '';
        return `<article class="solutionCard"><div class="solutionHead"><span class="solQNum">Question ${idx + 1}</span>${ans ? `<span class="solAns">Answer: ${renderLatexToHtml(ans)}</span>` : ''}</div>${expl ? `<div class="solBody">${renderLatexToHtml(expl)}</div>` : ''}</article>`;
      })
      .join('')}</section>`;
  }

  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.22/dist/katex.min.css"><style>
    @page{size:A4 portrait;margin:${(isTwoCol || isBilingualSideBySide) ? '13mm 10mm 15mm 10mm' : '16mm 14mm'}}
    *{box-sizing:border-box}
    body{font-family:"Times New Roman",Times,Georgia,serif;font-size:11pt;line-height:1.45;color:#000;background:#fff;margin:0;padding:0}
    .sheetContainer{max-width:${(isTwoCol || isBilingualSideBySide) ? '196mm' : '190mm'};margin:0 auto}
    @media screen{body{padding:16px;background:#f5f5f5}.sheetContainer{background:#fff;border:1px solid #d4d4d4;padding:16mm}}
    .examHeader{text-align:center;border-bottom:1.5px solid #000;padding-bottom:8px;margin-bottom:12px}
    .paperTitle{font-size:16pt;font-weight:700;text-transform:uppercase;margin:0 0 4px}
    .paperMeta{font-size:10.5pt;color:#222}
    .paperBody.twoColumns{column-count:2;column-gap:9mm;column-rule:0.9pt solid #111;font-size:9.3pt;line-height:1.32}
    .question{break-inside:avoid;page-break-inside:avoid;margin:0 0 12px}
    .bilingualSplit{display:grid;grid-template-columns:1fr 1fr;border-bottom:0.5pt dashed #ccc;padding-bottom:8px;margin-bottom:9px;font-size:9.3pt;line-height:1.32}
    .biColLeft{padding-right:5mm;border-right:0.9pt solid #111;min-width:0}
    .biColRight{padding-left:5mm;min-width:0}
    .paperBody.twoColumns .question{margin:0 0 8px}
    .promptRow{display:grid;grid-template-columns:24px 1fr auto;gap:5px;align-items:baseline}
    .qNum{font-weight:700}.qText{min-width:0;word-wrap:break-word}.qMarks{font-size:9.5pt;margin-left:8px}
    .optionsGrid{display:grid;gap:4px 12px;margin:6px 0 2px 24px}
    .optionsGrid4{grid-template-columns:repeat(4,minmax(0,1fr))}.optionsGrid2{grid-template-columns:repeat(2,minmax(0,1fr))}.optionsGrid1{grid-template-columns:1fr}
    .paperBody.twoColumns .optionsGrid4{grid-template-columns:repeat(2,minmax(0,1fr))}
    .optionCell{display:flex;gap:4px;font-size:10pt}.optionLabel{font-weight:600}
    .bilingualSplit .optionCell{font-size:8.8pt}.bilingualSplit .optionsGrid{margin:4px 0 2px 22px}
    .inlineAnswer,.inlineExplanation{margin:5px 0 0 24px;padding:5px 8px;border-left:2px solid #000;background:#fafafa;font-size:9.5pt}
    .pageBreak{page-break-before:always;break-before:page;height:0}
    .endPageBanner{text-align:center;border-bottom:1.5px solid #000;padding-bottom:8px;margin-bottom:14px}
    .endSectionTitle{font-size:13pt;font-weight:700;margin:0}
    .answerKeyGrid{display:grid;grid-template-columns:repeat(5,1fr);gap:8px}
    .keyCell{display:flex;justify-content:space-between;border:1px solid #000;padding:5px 8px;font-size:10pt;font-weight:700}
    .solutionCard{border:1px solid #333;padding:8px 10px;margin-bottom:8px;break-inside:avoid}
    .solutionHead{display:flex;justify-content:space-between;border-bottom:1px solid #ddd;padding-bottom:4px;margin-bottom:5px;font-weight:700;font-size:10pt}
  </style></head><body><div class="sheetContainer"><header class="examHeader"><h1 class="paperTitle">${escapeHtml(title)}</h1><div class="paperMeta">${escapeHtml(record.subjectName)}${record.chapterName ? ` · ${escapeHtml(record.chapterName)}` : ''} · ${record.questionCount} Questions</div></header><main class="paperBody${isTwoCol ? ' twoColumns' : ''}">${questionsHtml}</main>${endHtml}</div></body></html>`;
}

export async function printPdfRecord(record: DownloadedPdfRecord): Promise<void> {
  const html = buildPdfRecordHtml(record);
  if (Platform.OS === 'web') {
    printHtmlOnWeb(html);
    return;
  }
  await Print.printAsync({ html });
}
