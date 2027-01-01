import katex from 'katex';
import 'katex/contrib/mhchem';

export const KATEX_MACROS: Record<string, string> = {
  '\\degree': '^\\circ',
  '\\degC': '^\\circ\\text{C}',
  '\\celsius': '^\\circ\\text{C}',
  '\\angstrom': '\\text{\\AA}',
  '\\ohm': '\\Omega',
  '\\micro': '\\mu',
  '\\R': '\\mathbb{R}',
  '\\N': '\\mathbb{N}',
  '\\Z': '\\mathbb{Z}',
  '\\Q': '\\mathbb{Q}',
  '\\C': '\\mathbb{C}',
  '\\coloneqq': ':=',
  '\\abs': '\\left|#1\\right|',
  '\\norm': '\\left\\|#1\\right\\|',
  '\\bm': '\\boldsymbol{#1}',
};

export const KATEX_BASE_OPTIONS = {
  throwOnError: false,
  strict: false,
  trust: true,
  macros: KATEX_MACROS,
};

const DELIM_PATTERN =
  /(\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|(?<!\\)\$(?!\$)(?:[^$\r\n\\]|\\.)+?(?<!\\)\$|\\\([\s\S]*?\\\))/g;

const DIAGRAM_RE =
  /<diagram[^>]*type=["'](svg|image|smiles)["'](?:[^>]*url=["']([^"']+)["'])?[^>]*>([\s\S]*?)<\/diagram>/gi;

const MATH_ENV_NAMES = new Set([
  'align', 'align*', 'aligned', 'alignat', 'alignat*',
  'equation', 'equation*', 'gather', 'gather*', 'gathered',
  'multline', 'multline*', 'cases', 'rcases',
  'matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix', 'smallmatrix',
  'array', 'split',
]);

const BRACED_MATH_CMDS = new Set([
  'frac', 'dfrac', 'tfrac', 'cfrac', 'sqrt', 'ce', 'pu',
  'vec', 'hat', 'bar', 'overline', 'widehat', 'widetilde', 'overrightarrow', 'overleftarrow',
  'dot', 'ddot', 'mathrm', 'mathbf', 'mathit', 'mathcal', 'mathbb', 'mathfrak', 'mathsf', 'mathtt',
  'boldsymbol', 'operatorname', 'binom', 'dbinom', 'tbinom', 'cancel', 'bcancel', 'xcancel',
  'stackrel', 'overset', 'underset',
]);

const STANDALONE_MATH_SYMBOLS = new Set([
  'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'varepsilon', 'zeta', 'eta',
  'theta', 'vartheta', 'iota', 'kappa', 'lambda', 'mu', 'nu', 'xi', 'pi', 'varpi',
  'rho', 'varrho', 'sigma', 'varsigma', 'tau', 'upsilon', 'phi', 'varphi', 'chi', 'psi', 'omega',
  'Gamma', 'Delta', 'Theta', 'Lambda', 'Xi', 'Pi', 'Sigma', 'Upsilon', 'Phi', 'Psi', 'Omega',
  'infty', 'partial', 'nabla', 'forall', 'exists', 'nexists', 'emptyset', 'varnothing',
  'in', 'notin', 'subset', 'subseteq', 'supset', 'supseteq', 'cup', 'cap', 'setminus',
  'times', 'div', 'cdot', 'ast', 'star', 'pm', 'mp', 'oplus', 'otimes', 'circ', 'bullet',
  'leq', 'le', 'geq', 'ge', 'neq', 'ne', 'approx', 'equiv', 'sim', 'simeq', 'cong', 'propto',
  'll', 'gg', 'perp', 'parallel', 'angle', 'triangle',
  'rightarrow', 'to', 'leftarrow', 'gets', 'leftrightarrow', 'Rightarrow', 'implies',
  'Leftarrow', 'Leftrightarrow', 'iff', 'rightleftharpoons', 'leftharpoons',
  'uparrow', 'downarrow', 'updownarrow', 'mapsto',
  'degree', 'degC', 'celsius', 'angstrom', 'ohm', 'micro',
  'sum', 'prod', 'int', 'iint', 'iiint', 'oint', 'lim', 'log', 'ln', 'exp',
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan',
]);

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function readBalancedBraces(src: string, openIdx: number): { inner: string; endIdx: number } | null {
  if (src[openIdx] !== '{') return null;
  let depth = 0;
  let i = openIdx;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') { i += 2; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return { inner: src.slice(openIdx + 1, i), endIdx: i + 1 };
    }
    i++;
  }
  return null;
}

export function normalizeMathEnvironment(tex: string): string {
  return tex
    .trim()
    .replace(/\\begin\{align\*?\}/g, '\\begin{aligned}')
    .replace(/\\end\{align\*?\}/g, '\\end{aligned}')
    .replace(/\\begin\{gather\*?\}/g, '\\begin{gathered}')
    .replace(/\\end\{gather\*?\}/g, '\\end{gathered}')
    .replace(/\\begin\{multline\*?\}/g, '\\begin{aligned}')
    .replace(/\\end\{multline\*?\}/g, '\\end{aligned}')
    .replace(/\\begin\{equation\*?\}/g, '')
    .replace(/\\end\{equation\*?\}/g, '')
    .trim();
}

function consumeMathCommandWithArgs(src: string, startIdx: number): number | null {
  const m = src.slice(startIdx).match(/^\\([a-zA-Z]+)/);
  if (!m) return null;
  const cmd = m[1];
  let pos = startIdx + m[0].length;

  if (BRACED_MATH_CMDS.has(cmd)) {
    while (pos < src.length) {
      while (pos < src.length && (src[pos] === ' ' || src[pos] === '\t')) pos++;
      if (src[pos] === '[') {
        const closeBracket = src.indexOf(']', pos + 1);
        if (closeBracket !== -1) { pos = closeBracket + 1; continue; }
      }
      break;
    }
    let argCount = 0;
    const expectedMax = ['frac', 'dfrac', 'tfrac', 'cfrac', 'binom', 'dbinom', 'tbinom', 'stackrel', 'overset', 'underset'].includes(cmd) ? 2 : 1;
    while (argCount < expectedMax) {
      let probe = pos;
      while (probe < src.length && (src[probe] === ' ' || src[probe] === '\t')) probe++;
      if (src[probe] === '{') {
        const balanced = readBalancedBraces(src, probe);
        if (balanced) { pos = balanced.endIdx; argCount++; continue; }
      }
      break;
    }
    if (argCount === 0) return null;
    while (pos < src.length) {
      const subSup = src.slice(pos).match(/^(?:\^|_)(?:\{[^}]*\}|[a-zA-Z0-9])/);
      if (!subSup) break;
      pos += subSup[0].length;
    }
    return pos;
  }

  if (STANDALONE_MATH_SYMBOLS.has(cmd)) {
    while (pos < src.length) {
      const subSup = src.slice(pos).match(/^(?:\^|_)(?:\{[^}]*\}|[a-zA-Z0-9])/);
      if (!subSup) break;
      pos += subSup[0].length;
    }
    return pos;
  }

  if (cmd === 'text' || cmd === 'textrm') {
    let probe = pos;
    while (probe < src.length && (src[probe] === ' ' || src[probe] === '\t')) probe++;
    if (src[probe] === '{') {
      const balanced = readBalancedBraces(src, probe);
      if (balanced && /^\s*(?:\^|_)(?:\{[^}]*\}|[a-zA-Z0-9])/.test(src.slice(balanced.endIdx))) {
        let endPos = balanced.endIdx;
        while (endPos < src.length) {
          const subSup = src.slice(endPos).match(/^\s*(?:\^|_)(?:\{[^}]*\}|[a-zA-Z0-9])/);
          if (!subSup) break;
          endPos += subSup[0].length;
        }
        return endPos;
      }
    }
  }

  return null;
}

function wrapBareMathInPlainSegment(segment: string): string {
  if (!segment) return segment;
  let out = '';
  let i = 0;

  while (i < segment.length) {
    const beginMatch = segment.slice(i).match(/^\\begin\{([a-zA-Z*]+)\}/);
    if (beginMatch && MATH_ENV_NAMES.has(beginMatch[1])) {
      const envName = beginMatch[1];
      const endTok = `\\end{${envName}}`;
      const endIdx = segment.indexOf(endTok, i + beginMatch[0].length);
      if (endIdx !== -1) {
        const block = segment.slice(i, endIdx + endTok.length);
        out += `$$${normalizeMathEnvironment(block)}$$`;
        i = endIdx + endTok.length;
        continue;
      }
    }

    if (segment.startsWith('\\\\', i)) {
      const doubleDelim = segment.slice(i).match(/^\\\\(\(|\[)([\s\S]*?)\\\\(\)|\])/);
      if (doubleDelim && ((doubleDelim[1] === '(' && doubleDelim[3] === ')') || (doubleDelim[1] === '[' && doubleDelim[3] === ']'))) {
        const inner = doubleDelim[2];
        if (!/^\s*[a-dA-D1-4]\s*$/.test(inner)) {
          out += `${doubleDelim[1] === '[' ? '\\[' : '\\('}${inner}${doubleDelim[3] === ']' ? '\\]' : '\\)'}`;
          i += doubleDelim[0].length;
          continue;
        }
      }
      out += '\\\\';
      i += 2;
      continue;
    }

    if (segment[i] === '\\') {
      const cmdEnd = consumeMathCommandWithArgs(segment, i);
      if (cmdEnd && cmdEnd > i) {
        out += `$${segment.slice(i, cmdEnd)}$`;
        i = cmdEnd;
        continue;
      }
    }

    if (/[A-Za-z0-9)\]]/.test(segment[i])) {
      const subSupMatch = segment
        .slice(i)
        .match(/^[A-Za-z0-9]+(?:\.[0-9]+)?(?:\s*(?:\^(?:\{[^}\r\n]+\}|\\circ)|_\{[^}\r\n]+\}))+/);
      if (subSupMatch) {
        out += `$${subSupMatch[0]}$`;
        i += subSupMatch[0].length;
        continue;
      }
    }

    out += segment[i];
    i++;
  }

  return out;
}

export function preprocessLatexText(raw: string): string {
  if (!raw) return '';
  const str = String(raw);

  const diagrams: string[] = [];
  const withoutDiagrams = str.replace(/<diagram[\s\S]*?<\/diagram>/gi, (m) => {
    const idx = diagrams.push(m) - 1;
    return `\x00D${idx}\x00`;
  });

  let out = '';
  let last = 0;
  for (const m of withoutDiagrams.matchAll(DELIM_PATTERN)) {
    const start = m.index ?? 0;
    if (start > last) {
      out += wrapBareMathInPlainSegment(withoutDiagrams.slice(last, start));
    }
    const token = m[0];
    if (token.startsWith('$$')) out += `$$${normalizeMathEnvironment(token.slice(2, -2))}$$`;
    else if (token.startsWith('\\[')) out += `\\[${normalizeMathEnvironment(token.slice(2, -2))}\\]`;
    else if (token.startsWith('\\(')) out += `\\(${normalizeMathEnvironment(token.slice(2, -2))}\\)`;
    else out += `$${normalizeMathEnvironment(token.slice(1, -1))}$`;
    last = start + token.length;
  }
  if (last < withoutDiagrams.length) {
    out += wrapBareMathInPlainSegment(withoutDiagrams.slice(last));
  }

  return out.replace(/\x00D(\d+)\x00/g, (_, idx) => diagrams[Number(idx)] ?? '');
}

function normalizeSvgForWhitePaper(rawSvg: string): string {
  const unescaped = String(rawSvg || '').replace(/\\n/g, '\n').replace(/\\"/g, '"');
  const hasDarkBg = /<rect[^>]*fill=["'](?:#0|#1|#2|rgb\s*\(\s*[0-4]\d|black|slate)/i.test(unescaped);
  if (hasDarkBg) return unescaped;
  return unescaped
    .replace(/\bstroke=(["'])(?:#fff|#ffffff|white)\1/gi, 'stroke=$1#111827$1')
    .replace(/(<text[^>]*\bfill=)(["'])(?:#fff|#ffffff|white)\2/gi, '$1$2#111827$2');
}

function extractDiagrams(text: string): { text: string; diagrams: string[] } {
  const diagrams: string[] = [];
  const out = text.replace(DIAGRAM_RE, (_match, rawType: string, urlAttr: string | undefined, innerContent: string) => {
    const dtype = String(rawType || '').toLowerCase();
    let html = '';
    if (dtype === 'image' && urlAttr) {
      const trimmedUrl = urlAttr.trim();
      if (/^https?:\/\//i.test(trimmedUrl) || /^data:image\//i.test(trimmedUrl)) {
        html = `<div style="margin:10px 0;text-align:center;"><img src="${escapeHtml(trimmedUrl)}" alt="Diagram" style="max-width:100%;max-height:240px;object-fit:contain;border-radius:8px;border:1px solid #e2e8f0;background:#ffffff;" /></div>`;
      }
    } else if (dtype === 'svg') {
      const svg = normalizeSvgForWhitePaper(innerContent);
      html = `<div style="margin:10px 0;text-align:center;"><div class="diagramSvgCard" style="display:inline-block;width:100%;max-width:420px;overflow-x:auto;background:#ffffff;color:#111827;border:1px solid #e2e8f0;border-radius:10px;padding:10px 14px;line-height:0;box-sizing:border-box;">${svg}</div></div>`;
    }
    const idx = diagrams.length;
    diagrams.push(html);
    return `\x00DIAG${idx}\x00`;
  });
  return { text: out, diagrams };
}

function findEnvClose(src: string, startIdx: number, envName: 'enumerate' | 'itemize'): { bodyEnd: number; closeEnd: number } | null {
  const beginTok = `\\begin{${envName}}`;
  const endTok = `\\end{${envName}}`;
  let depth = 1;
  let i = startIdx;
  while (i < src.length) {
    const nextBegin = src.indexOf(beginTok, i);
    const nextEnd = src.indexOf(endTok, i);
    if (nextEnd === -1) return null;
    if (nextBegin !== -1 && nextBegin < nextEnd) {
      depth++;
      i = nextBegin + beginTok.length;
    } else {
      depth--;
      if (depth === 0) return { bodyEnd: nextEnd, closeEnd: nextEnd + endTok.length };
      i = nextEnd + endTok.length;
    }
  }
  return null;
}

function splitListItems(body: string): string[] {
  const items: string[] = [];
  let enumDepth = 0;
  let itemizeDepth = 0;
  let lastSplit = -1;
  let i = 0;
  while (i < body.length) {
    if (body.startsWith('\\begin{enumerate}', i)) { enumDepth++; i += 17; continue; }
    if (body.startsWith('\\end{enumerate}', i)) { enumDepth = Math.max(0, enumDepth - 1); i += 15; continue; }
    if (body.startsWith('\\begin{itemize}', i)) { itemizeDepth++; i += 15; continue; }
    if (body.startsWith('\\end{itemize}', i)) { itemizeDepth = Math.max(0, itemizeDepth - 1); i += 13; continue; }
    if (enumDepth === 0 && itemizeDepth === 0 && /^\\item(?![a-zA-Z])/.test(body.slice(i))) {
      if (lastSplit !== -1) items.push(body.slice(lastSplit, i).trim());
      let nextPos = i + 5;
      const optMatch = body.slice(nextPos).match(/^\s*\[[^\]]*\]/);
      if (optMatch) nextPos += optMatch[0].length;
      while (nextPos < body.length && (body[nextPos] === ' ' || body[nextPos] === '\t')) nextPos++;
      lastSplit = nextPos;
      i = nextPos;
      continue;
    }
    i++;
  }
  if (lastSplit !== -1) items.push(body.slice(lastSplit).trim());
  else if (body.trim()) items.push(body.trim());
  return items.filter(Boolean);
}

function parsePipeTableCells(line: string): string[] | null {
  if (!line.includes('|')) return null;
  let s = line.trim();
  if (!s) return null;
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  for (let idx = 0; idx < s.length; idx++) {
    if (s[idx] === '\\' && s[idx + 1] === '|') {
      cur += '|';
      idx++;
      continue;
    }
    if (s[idx] === '|') {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += s[idx];
  }
  cells.push(cur.trim());
  return cells.length >= 2 ? cells : null;
}

function tryParseMarkdownTable(src: string, startIdx: number): {
  headers: string[];
  alignments: ('left' | 'center' | 'right')[];
  rows: string[][];
  endIdx: number;
} | null {
  if (startIdx > 0 && src[startIdx - 1] !== '\n') return null;
  const lines: { text: string; end: number }[] = [];
  let pos = startIdx;
  while (pos < src.length) {
    const nl = src.indexOf('\n', pos);
    const lineEnd = nl === -1 ? src.length : nl;
    const rawLine = src.slice(pos, lineEnd).replace(/\r$/, '');
    if (!rawLine.trim() || !rawLine.includes('|')) break;
    lines.push({ text: rawLine, end: nl === -1 ? src.length : nl + 1 });
    pos = nl === -1 ? src.length : nl + 1;
  }
  if (lines.length < 2) return null;

  const headers = parsePipeTableCells(lines[0]!.text);
  const sep = parsePipeTableCells(lines[1]!.text);
  if (!headers || !sep || sep.length < 2) return null;
  const isStrictPipeLine = lines[1]!.text.trim().startsWith('|') && lines[1]!.text.trim().endsWith('|');
  const sepRe = isStrictPipeLine ? /^:?-{1,}:?$/ : /^:?-{2,}:?$/;
  if (!sep.every((c) => sepRe.test(c))) return null;

  const colCount = Math.max(headers.length, sep.length);
  const alignments: ('left' | 'center' | 'right')[] = Array.from({ length: colCount }, (_, ci) => {
    const cell = sep[ci] || '';
    if (cell.startsWith(':') && cell.endsWith(':')) return 'center';
    if (cell.endsWith(':')) return 'right';
    return 'left';
  });
  const normHeaders = Array.from({ length: colCount }, (_, ci) => headers[ci] ?? '');
  const rows: string[][] = [];
  for (let r = 2; r < lines.length; r++) {
    const parsed = parsePipeTableCells(lines[r]!.text);
    if (!parsed) break;
    rows.push(Array.from({ length: colCount }, (_, ci) => parsed[ci] ?? ''));
  }

  return {
    headers: normHeaders,
    alignments,
    rows,
    endIdx: lines[lines.length - 1]!.end,
  };
}

function renderProseLatexHtml(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const mdTable = tryParseMarkdownTable(src, i);
    if (mdTable) {
      const ths = mdTable.headers
        .map(
          (h, ci) =>
            `<th style="border:1px solid #cbd5e1;padding:6px 10px;text-align:${mdTable.alignments[ci]};font-weight:700;background:#f8fafc;color:#111827;">${renderProseLatexHtml(h)}</th>`
        )
        .join('');
      const trs = mdTable.rows
        .map(
          (row) =>
            `<tr>${row
              .map(
                (cell, ci) =>
                  `<td style="border:1px solid #cbd5e1;padding:6px 10px;text-align:${mdTable.alignments[ci]};vertical-align:top;">${renderProseLatexHtml(cell)}</td>`
              )
              .join('')}</tr>`
        )
        .join('');
      out += `<div class="mdTableWrap" style="margin:8px 0;overflow-x:auto;max-width:100%;"><table class="mdTable" style="width:100%;border-collapse:collapse;border:1px solid #cbd5e1;font-size:0.94em;background:#ffffff;"><thead><tr>${ths}</tr></thead>${trs ? `<tbody>${trs}</tbody>` : ''}</table></div>`;
      i = mdTable.endIdx;
      continue;
    }

    const envMatch = src.slice(i).match(/^\\begin\{(enumerate|itemize)\}(?:\s*\[[^\]]*\])?/);
    if (envMatch) {
      const envName = envMatch[1] as 'enumerate' | 'itemize';
      const closed = findEnvClose(src, i + envMatch[0].length, envName);
      if (closed) {
        const items = splitListItems(src.slice(i + envMatch[0].length, closed.bodyEnd));
        const tag = envName === 'enumerate' ? 'ol' : 'ul';
        const style = envName === 'enumerate'
          ? 'margin:6px 0;padding-left:22px;list-style-type:decimal;'
          : 'margin:6px 0;padding-left:22px;list-style-type:disc;';
        out += `<${tag} style="${style}">${items.map((it) => `<li style="margin:3px 0;">${renderProseLatexHtml(it)}</li>`).join('')}</${tag}>`;
        i = closed.closeEnd;
        if (src[i] === '\r') i++;
        if (src[i] === '\n') i++;
        continue;
      }
    }

    const macroMatch = src.slice(i).match(/^\\(textit|emph|textbf|underline|texttt|textrm|textsf|text|textsc|textsuperscript|textsubscript)\s*\{/);
    if (macroMatch) {
      const cmd = macroMatch[1];
      const arg = readBalancedBraces(src, i + macroMatch[0].length - 1);
      if (arg) {
        const inner = renderProseLatexHtml(arg.inner);
        if (cmd === 'textit' || cmd === 'emph') out += `<em>${inner}</em>`;
        else if (cmd === 'textbf') out += `<strong>${inner}</strong>`;
        else if (cmd === 'underline') out += `<u>${inner}</u>`;
        else if (cmd === 'texttt') out += `<code>${inner}</code>`;
        else if (cmd === 'textsc') out += `<span style="font-variant:small-caps">${inner}</span>`;
        else if (cmd === 'textsuperscript') out += `<sup>${inner}</sup>`;
        else if (cmd === 'textsubscript') out += `<sub>${inner}</sub>`;
        else out += inner;
        i = arg.endIdx;
        continue;
      }
    }

    const looseItem = src.slice(i).match(/^\\item(?![a-zA-Z])(?:\s*\[[^\]]*\])?\s*/);
    if (looseItem) {
      out += '• ';
      i += looseItem[0].length;
      continue;
    }

    if (src.startsWith('\\\\', i)) {
      out += '<br/>';
      i += 2;
      continue;
    }

    const newlineCmd = src.slice(i).match(/^\\newline(?![a-zA-Z])\s*/);
    if (newlineCmd) {
      out += '<br/>';
      i += newlineCmd[0].length;
      continue;
    }

    const escMatch = src.slice(i).match(/^\\([%&#_{}$])/);
    if (escMatch) {
      out += escapeHtml(escMatch[1]);
      i += escMatch[0].length;
      continue;
    }

    out += src[i] === '\n' ? '<br/>' : escapeHtml(src[i]);
    i++;
  }
  return out;
}

export function renderLatexToHtml(text: string, opts?: { formatMarkdown?: boolean }): string {
  if (!text) return '';

  const { text: withoutDiagrams, diagrams } = extractDiagrams(text);
  const safeText = preprocessLatexText(withoutDiagrams);

  const mathHtml: string[] = [];
  let tokenized = '';
  let lastIndex = 0;

  for (const match of safeText.matchAll(DELIM_PATTERN)) {
    tokenized += safeText.slice(lastIndex, match.index);
    const raw = match[0];
    const isDisplay = raw.startsWith('$$') || raw.startsWith('\\[');
    let inner = raw;
    if (raw.startsWith('$$')) inner = raw.slice(2, -2);
    else if (raw.startsWith('\\[')) inner = raw.slice(2, -2);
    else if (raw.startsWith('$')) inner = raw.slice(1, -1);
    else if (raw.startsWith('\\(')) inner = raw.slice(2, -2);

    let rendered = '';
    try {
      rendered = katex.renderToString(normalizeMathEnvironment(inner), {
        ...KATEX_BASE_OPTIONS,
        displayMode: isDisplay,
        output: 'html',
      });
    } catch {
      rendered = escapeHtml(raw);
    }
    const idx = mathHtml.push(rendered) - 1;
    tokenized += `\x00MATH${idx}\x00`;
    lastIndex = (match.index ?? 0) + raw.length;
  }
  tokenized += safeText.slice(lastIndex);

  let result = renderProseLatexHtml(tokenized);

  if (opts?.formatMarkdown) {
    result = result.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
    result = result.replace(/\*(.*?)\*/g, '<em>$1</em>');
  }

  if (mathHtml.length) {
    result = result.replace(/\x00MATH(\d+)\x00/g, (_, i) => mathHtml[Number(i)] ?? '');
  }

  if (diagrams.length) {
    result = result.replace(/\x00DIAG(\d+)\x00/g, (_, i) => diagrams[Number(i)] ?? '');
  }

  return result;
}
