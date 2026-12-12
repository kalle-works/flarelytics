/**
 * Request body reading with a size cap, shared by /track and the key-login
 * endpoint so neither buffers an arbitrarily large payload.
 */

/**
 * Read the request body up to `maxBytes`, checking `Content-Length` first (a
 * cheap rejection before reading anything) and then the actual byte stream
 * (so a missing/understated Content-Length can't bypass the cap). Returns
 * `null` when the body exceeds the cap.
 */
export async function readCappedBody(request: Request, maxBytes: number): Promise<string | null> {
  const contentLength = request.headers.get('Content-Length');
  if (contentLength && Number(contentLength) > maxBytes) return null;

  if (!request.body) return request.text();

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* already closing */ }
      return null;
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    buf.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(buf);
}
