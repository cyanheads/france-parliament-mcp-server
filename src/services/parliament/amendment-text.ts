/** @fileoverview Normalize character references in returned amendment HTML without rewriting markup. */
import { Parser } from 'htmlparser2';
import { type DefaultTreeAdapterTypes, parseFragment } from 'parse5';
import type { Data } from './queries.js';

const rawTextElements = new Set([
  'script',
  'style',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  'noscript',
  'plaintext',
]);
const rawTextTag = new RegExp(`<(?:${[...rawTextElements].join('|')})(?=[\\t\\n\\f\\r />]|$)`, 'i');

/** Leave the stored source intact, including null and omitted text fields. */
export function amendmentText(amendment: Data): Data {
  for (const field of ['dispositif', 'expose']) {
    const source = amendment[field];
    if (typeof source === 'string' && source.includes('&')) {
      amendment[field] =
        amendment.chamber === 'assemblee' && source.startsWith('{')
          ? decodeStructuredText(source)
          : decodeHtmlText(source);
    }
  }
  return amendment;
}

function decodeStructuredText(source: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return decodeHtmlText(source);
  }
  return JSON.stringify(parsed, (key, value: unknown) =>
    typeof value === 'string' && !key.startsWith('@') && value.includes('&')
      ? decodeHtmlText(value)
      : value,
  );
}

function decodeHtmlText(source: string): string {
  const rawText = rawTextTag.test(source) ? rawTextRanges(source) : [];
  const text: string[] = [];
  const normalized: string[] = [];
  let pos = 0;
  let rawIndex = 0;
  let entity: { start: number; end: number; value: string } | undefined;
  function flushEntity() {
    if (!entity) return;
    const { start, end, value } = entity;
    entity = undefined;
    let raw = rawText[rawIndex];
    while (raw && raw.end <= start) raw = rawText[++rawIndex];
    if ((raw && raw.start < end) || /[&<>"'\r]/u.test(value)) return;
    normalized.push(source.slice(pos, start), value);
    pos = end;
  }
  const parser = new Parser({
    ontext(value) {
      text.push(value);
      const start = parser.startIndex;
      const end = parser.endIndex + 1;
      // Named references can emit multiple code points for one source range.
      if (entity && start === end && end === entity.end) {
        entity.value += value;
        return;
      }
      flushEntity();
      if (source[start] === '&' && source.slice(start, end) !== value)
        entity = { start, end, value };
    },
  });
  parser.end(source);
  flushEntity();
  if (!normalized.length) return source;
  normalized.push(source.slice(pos));
  const result = normalized.join('');
  // A decoded character can complete an adjacent unrecognized or semicolonless reference.
  const parsed: string[] = [];
  new Parser({ ontext: (value) => parsed.push(value) }).end(result);
  return parsed.join('') === text.join('') ? result : source;
}

function rawTextRanges(source: string) {
  const root = parseFragment(source, { sourceCodeLocationInfo: true, scriptingEnabled: true });
  const nodes: DefaultTreeAdapterTypes.ChildNode[] = [...root.childNodes];
  const ranges: { start: number; end: number }[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!node || !('tagName' in node)) continue;
    if (rawTextElements.has(node.tagName)) {
      // HTML5 tracks the script escape states and scripting-enabled noscript boundaries.
      const location = node.sourceCodeLocation;
      if (location?.startTag)
        ranges.push({
          start: location.startTag.endOffset,
          // At EOF an unclosed element can have an earlier end offset than its text.
          end:
            location.endTag?.startOffset ??
            node.childNodes.at(-1)?.sourceCodeLocation?.endOffset ??
            location.endOffset,
        });
      continue;
    }
    for (const child of node.childNodes) nodes.push(child);
    if ('content' in node && node.tagName === 'template') {
      for (const child of node.content.childNodes) nodes.push(child);
    }
  }
  return ranges.sort((a, b) => a.start - b.start);
}
