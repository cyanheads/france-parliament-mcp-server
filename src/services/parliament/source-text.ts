/**
 * @fileoverview Read complete UTF-8 source text within a decoded byte budget.
 * @module services/parliament/source-text
 */

export const MAX_ASSEMBLEE_RECORD_BYTES = 8 * 1024 ** 2;

/** Read complete UTF-8 source text within its decoded byte budget. */
export async function readSourceText(
  stream: AsyncIterable<Uint8Array>,
  maxBytes: number,
  label: string,
): Promise<string> {
  const chunks: Uint8Array[] = [];
  let sizeBytes = 0;
  for await (const chunk of stream) {
    sizeBytes += chunk.byteLength;
    if (sizeBytes > maxBytes) throw new Error(`${label} exceeds ${maxBytes} bytes`);
    chunks.push(chunk);
  }
  return new TextDecoder().decode(Buffer.concat(chunks, sizeBytes));
}
