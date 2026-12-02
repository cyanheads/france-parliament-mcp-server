/**
 * @fileoverview Parse selected PostgreSQL COPY blocks into private SQLite TEMP tables.
 */

import type { SqliteStatement, SqlValue } from '@cyanheads/mcp-ts-core/mirror';
import { zipEntries } from '../parliament/archives.js';
import type { SourceInput } from '../parliament/source-contract.js';

const batchSize = 2048;
const maxLineBytes = 8 * 1024 ** 2;
const maxBatchBytes = 16 * 1024 ** 2;
const latin1Repair = '€\x81‚ƒ„…†‡ˆ‰Š‹Œ\x8dŽ\x8f\x90‘’“”•–—˜™š›œ\x9džŸ';
const escapes = new Map([
  ['b', '\b'],
  ['f', '\f'],
  ['n', '\n'],
  ['r', '\r'],
  ['t', '\t'],
  ['v', '\v'],
]);
const copyEscape = /(?:\\(?:[0-7]{1,3}|x[0-9a-fA-F]{1,2}))+|\\(.)/g;
const byteEscape = /\\([0-7]{1,3}|x[0-9a-fA-F]{1,2})/g;
const copyHeader = /^COPY (?:public\.)?([a-z_][a-z_0-9]*) \(([^)]+)\) FROM stdin;$/;
const createHeader = /^CREATE TABLE (?:public\.)?([a-z_][a-z_0-9]*) \($/;
const fixedColumn = /^\s*"?([a-z_][a-z_0-9]*)"? character\(\d+\)/;

async function* copyLines(stream: AsyncIterable<Buffer>, encoding: BufferEncoding) {
  let parts: Buffer[] = [];
  let sizeBytes = 0;
  for await (const chunk of stream) {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      const part = chunk.subarray(start, end);
      sizeBytes += part.length;
      if (sizeBytes > maxLineBytes) throw new Error(`COPY line exceeds ${maxLineBytes} bytes`);
      if (newline < 0) {
        parts.push(part);
        break;
      }
      const line = parts.length ? Buffer.concat([...parts, part], sizeBytes) : part;
      yield line.toString(encoding, 0, line.at(-1) === 13 ? line.length - 1 : line.length);
      parts = [];
      sizeBytes = 0;
      start = end + 1;
    }
  }
  if (sizeBytes) yield Buffer.concat(parts, sizeBytes).toString(encoding).replace(/\r$/, '');
}

function decode(field: string, encoding: 'UTF8' | 'LATIN1', fixed: boolean): SqlValue {
  if (field === '\\N') return null;
  let value = field.replace(copyEscape, (match: string, escaped: string | undefined) => {
    if (escaped !== undefined) return escapes.get(escaped) ?? escaped;
    const bytes = Array.from(match.matchAll(byteEscape), ([, digits = '']) =>
      digits.startsWith('x') ? Number.parseInt(digits.slice(1), 16) : Number.parseInt(digits, 8),
    );
    return Buffer.from(bytes).toString(encoding === 'UTF8' ? 'utf8' : 'latin1');
  });
  value = value.replace(/[\u0080-\u009f]/g, (char) =>
    latin1Repair.charAt(char.charCodeAt(0) - 128),
  );
  return fixed ? value.replace(/ +$/, '') : value;
}

/** Read through the entire verified archive and require every selected table and COPY terminator. */
export async function importCopy(
  input: SourceInput,
  entryName: string,
  encoding: 'UTF8' | 'LATIN1',
  tables: ReadonlySet<string>,
  created: string[],
) {
  const { db, signal } = input;
  const pending = new Set(tables);
  let found = false;
  for await (const { name, stream } of zipEntries(input.path, signal)) {
    if (name !== entryName) {
      for await (const _ of stream) {
        /* The archive helper verifies every entry. */
      }
      continue;
    }
    if (found) throw new Error('Duplicate Sénat dump entry.');
    found = true;
    let declaredEncoding = false;
    let table: string | undefined;
    let ddl: string | undefined;
    let statement: SqliteStatement | undefined;
    let fixedFields: boolean[] = [];
    let rows: SqlValue[][] = [];
    let batchBytes = 0;
    const fixed = new Map<string, Set<string>>();
    const inputEncoding = encoding === 'UTF8' ? 'utf8' : 'latin1';
    const flush = () => {
      signal.throwIfAborted();
      if (!statement || rows.length === 0) return;
      const insert = statement;
      db.transaction(() => {
        for (const row of rows) insert.run(...row);
      });
      rows = [];
      batchBytes = 0;
    };
    for await (const line of copyLines(stream, inputEncoding)) {
      if (table !== undefined) {
        if (line === '\\.') {
          flush();
          table = undefined;
          statement = undefined;
          continue;
        }
        if (!statement) continue;
        const fields = line.split('\t');
        if (fields.length !== fixedFields.length)
          throw new Error(`Malformed COPY row in ${table}.`);
        const sizeBytes = Buffer.byteLength(line, inputEncoding);
        if (batchBytes + sizeBytes > maxBatchBytes) flush();
        rows.push(
          fields.map((field, index) => decode(field, encoding, fixedFields[index] === true)),
        );
        batchBytes += sizeBytes;
        if (rows.length === batchSize) flush();
        continue;
      }
      if (ddl) {
        if (line === ');') ddl = undefined;
        else {
          const column = fixedColumn.exec(line)?.[1];
          if (column) fixed.get(ddl)?.add(column);
        }
        continue;
      }
      if (line.startsWith('SET client_encoding = ')) {
        if (line !== `SET client_encoding = '${encoding}';`)
          throw new Error('Unexpected Sénat dump encoding.');
        declaredEncoding = true;
      }
      const declaredTable = createHeader.exec(line)?.[1];
      if (declaredTable && tables.has(declaredTable)) {
        ddl = declaredTable;
        fixed.set(ddl, new Set());
        continue;
      }
      if (!line.startsWith('COPY ')) continue;
      const [, tableName, header] = copyHeader.exec(line) ?? [];
      if (!tableName || !header || !declaredEncoding)
        throw new Error('Unexpected Sénat COPY header.');
      table = tableName;
      if (!tables.has(table)) continue;
      if (!pending.delete(table)) throw new Error(`Duplicate COPY block for ${table}.`);
      const fields = header.split(', ').map((column) => column.replace(/^"|"$/g, ''));
      if (!fields.every((field) => /^[a-z_][a-z_0-9]*$/.test(field)))
        throw new Error('Malformed Sénat COPY columns.');
      const names = fields.map((field) => `"${field}"`);
      const staged = `sn_${table}`;
      const fixedColumns = fixed.get(table);
      if (!fixedColumns) throw new Error(`Missing table declaration for ${table}.`);
      fixedFields = fields.map((field) => fixedColumns.has(field));
      db.exec(`CREATE TEMP TABLE ${staged} (${names.map((name) => `${name} TEXT`).join(', ')})`);
      created.push(staged);
      statement = db.prepare(
        `INSERT INTO temp.${staged} VALUES (${fields.map(() => '?').join(', ')})`,
      );
    }
    if (table || ddl) throw new Error('Unterminated Sénat dump block.');
  }
  if (!found || pending.size)
    throw new Error(`Missing Sénat dump entry or COPY blocks: ${[...pending].join(', ')}.`);
}
