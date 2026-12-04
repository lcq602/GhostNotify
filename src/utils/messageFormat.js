/**
 * Lightweight, XSS-safe structured message formatter for GhostDisplay.
 * Supports Markdown headings/lists/quotes/bold/links, fenced code blocks,
 * and auto-pretty-printed collapsible JSON payloads without v-html.
 */

const INLINE_TOKEN_RE =
  /(`[^`\n]+`|\[[^\]]+\]\(https?:\/\/[^\s)]+\)|\*\*[^*\n]+\*\*|https?:\/\/[^\s<>"')\]}]+)/g;

function summarizeJson(val) {
  if (Array.isArray(val)) {
    return `JSON 数组 · ${val.length} 项`;
  }
  if (val && typeof val === 'object') {
    const keys = Object.keys(val);
    return `JSON 对象 · ${keys.length} 个字段`;
  }
  return 'JSON';
}

function tryFormatJson(raw) {
  const s = String(raw || '').trim();
  if (!s || (!s.startsWith('{') && !s.startsWith('['))) return null;
  try {
    const parsed = JSON.parse(s);
    if (parsed !== null && typeof parsed === 'object') {
      const pretty = JSON.stringify(parsed, null, 2);
      const lineCount = pretty.split('\n').length;
      return {
        pretty,
        lineCount,
        summary: summarizeJson(parsed),
      };
    }
  } catch {
    // Not valid JSON
  }
  return null;
}

export function parseInlineRuns(text) {
  const input = String(text || '');
  if (!input) return [];
  const runs = [];
  let lastIndex = 0;

  for (const match of input.matchAll(INLINE_TOKEN_RE)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      runs.push({ kind: 'text', text: input.slice(lastIndex, idx) });
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      runs.push({ kind: 'code', text: token.slice(1, -1) });
    } else if (token.startsWith('**') && token.endsWith('**') && token.length >= 4) {
      runs.push({ kind: 'bold', text: token.slice(2, -2) });
    } else if (token.startsWith('[')) {
      const m = token.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
      if (m) {
        runs.push({ kind: 'link', text: m[1], url: m[2] });
      } else {
        runs.push({ kind: 'text', text: token });
      }
    } else if (/^https?:\/\//i.test(token)) {
      runs.push({ kind: 'link', text: token, url: token });
    } else {
      runs.push({ kind: 'text', text: token });
    }
    lastIndex = idx + token.length;
  }

  if (lastIndex < input.length) {
    runs.push({ kind: 'text', text: input.slice(lastIndex) });
  }
  return runs;
}

function parseMarkdownProse(chunk, idPrefix) {
  const blocks = [];
  const lines = String(chunk || '').replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  let seq = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      blocks.push({
        id: `${idPrefix}_h_${seq++}`,
        type: 'heading',
        level: headingMatch[1].length,
        runs: parseInlineRuns(headingMatch[2]),
      });
      i += 1;
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      const qLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({
        id: `${idPrefix}_q_${seq++}`,
        type: 'quote',
        runs: parseInlineRuns(qLines.join('\n')),
      });
      continue;
    }

    const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      const items = [];
      while (i < lines.length) {
        const m = lines[i].trim().match(/^[-*•]\s+(.+)$/);
        if (!m) break;
        items.push(parseInlineRuns(m[1]));
        i += 1;
      }
      blocks.push({
        id: `${idPrefix}_ul_${seq++}`,
        type: 'list',
        ordered: false,
        items,
      });
      continue;
    }

    const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      const items = [];
      while (i < lines.length) {
        const m = lines[i].trim().match(/^\d+\.\s+(.+)$/);
        if (!m) break;
        items.push(parseInlineRuns(m[1]));
        i += 1;
      }
      blocks.push({
        id: `${idPrefix}_ol_${seq++}`,
        type: 'list',
        ordered: true,
        items,
      });
      continue;
    }

    const pLines = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        /^(#{1,3})\s+/.test(cur) ||
        /^>\s?/.test(cur) ||
        /^[-*•]\s+/.test(cur) ||
        /^\d+\.\s+/.test(cur)
      ) {
        break;
      }
      pLines.push(lines[i]);
      i += 1;
    }
    if (pLines.length) {
      blocks.push({
        id: `${idPrefix}_p_${seq++}`,
        type: 'paragraph',
        runs: parseInlineRuns(pLines.join('\n')),
      });
    }
  }

  return blocks;
}

export function parseMessageContent(rawContent) {
  const source = String(rawContent || '').replace(/\r\n/g, '\n');
  if (!source.trim()) return [];

  const standaloneJson = tryFormatJson(source);
  if (standaloneJson) {
    return [
      {
        id: 'json_root_0',
        type: 'code',
        lang: 'json',
        isJson: true,
        summary: standaloneJson.summary,
        lineCount: standaloneJson.lineCount,
        text: standaloneJson.pretty,
        defaultCollapsed: standaloneJson.lineCount > 8,
      },
    ];
  }

  const blocks = [];
  const fenceRe = /```([a-zA-Z0-9_-]*)[ \t]*\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let idx = 0;

  for (const m of source.matchAll(fenceRe)) {
    const start = m.index ?? 0;
    if (start > lastIndex) {
      blocks.push(...parseMarkdownProse(source.slice(lastIndex, start), `prose_${idx}`));
    }
    const rawLang = String(m[1] || '').trim().toLowerCase();
    const rawCode = String(m[2] || '').replace(/\n$/, '');
    const formattedJson =
      rawLang === 'json' || !rawLang ? tryFormatJson(rawCode) : null;

    if (formattedJson) {
      blocks.push({
        id: `code_${idx}`,
        type: 'code',
        lang: 'json',
        isJson: true,
        summary: formattedJson.summary,
        lineCount: formattedJson.lineCount,
        text: formattedJson.pretty,
        defaultCollapsed: formattedJson.lineCount > 10,
      });
    } else {
      const lineCount = rawCode.split('\n').length;
      blocks.push({
        id: `code_${idx}`,
        type: 'code',
        lang: rawLang || 'code',
        isJson: false,
        summary: '',
        lineCount,
        text: rawCode,
        defaultCollapsed: false,
      });
    }
    lastIndex = start + m[0].length;
    idx += 1;
  }

  if (lastIndex < source.length) {
    blocks.push(...parseMarkdownProse(source.slice(lastIndex), `prose_tail_${idx}`));
  }

  return blocks;
}
