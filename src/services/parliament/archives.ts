/**
 * @fileoverview Stream ZIP64 entries in directory order and validate their contents against the central directory.
 * @module services/parliament/archives
 */
import { addAbortSignal, Readable } from 'node:stream';
import { crc32 } from 'node:zlib';
import { openPromise } from 'yauzl';

/** Consume an entry before advancing the iterator. Archive names are never resolved as filesystem paths. */
export async function* zipEntries(path: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const zip = await openPromise(path, {
    lazyEntries: true,
    autoClose: false,
    strictFileNames: true,
  });
  try {
    for await (const entry of zip.eachEntry()) {
      signal.throwIfAborted();
      if (entry.fileName.endsWith('/')) continue;
      const raw = addAbortSignal(signal, await zip.openReadStreamPromise(entry));
      let consumed = false;
      async function* checked() {
        let crc = 0;
        for await (const chunk of raw) {
          const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          crc = crc32(data, crc);
          yield data;
        }
        if (crc !== entry.crc32) throw new Error('Archive entry checksum mismatch.');
        consumed = true;
      }
      const stream = Readable.from(checked(), { objectMode: false });
      try {
        yield { name: entry.fileName, stream };
        if (!consumed) {
          for await (const _chunk of stream) {
            /* Verify entries not selected by the source reader. */
          }
        }
      } finally {
        stream.destroy();
        raw.destroy();
      }
    }
  } finally {
    zip.close();
  }
}
