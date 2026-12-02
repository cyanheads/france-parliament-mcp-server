/**
 * @fileoverview Produce a search projection of parliamentary HTML without modifying the published text.
 * @module services/parliament/text
 */
import { Parser } from 'htmlparser2';

const boundaries = new Set([
  'br',
  'p',
  'div',
  'li',
  'tr',
  'td',
  'th',
  'section',
  'h1',
  'h2',
  'h3',
  'h4',
  'blockquote',
]);

/** Decode character entities and preserve word boundaries between paragraphs and table cells. */
export function plainSearchText(html: string): string {
  const parts: string[] = [];
  const parser = new Parser({
    ontext(text) {
      parts.push(text);
    },
    onopentag(name) {
      if (boundaries.has(name)) parts.push(' ');
    },
    onclosetag(name) {
      if (boundaries.has(name)) parts.push(' ');
    },
  });
  parser.end(html);
  return parts.join('').replace(/\s+/gu, ' ').trim();
}

/** Fold French search and label tokens; published text stays unchanged. */
export function tokens(value: string): string[] {
  return (
    value
      .normalize('NFD')
      .replace(/\p{M}+/gu, '')
      .toLocaleLowerCase('fr')
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}
