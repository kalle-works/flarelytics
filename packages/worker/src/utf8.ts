/**
 * Truncate `value` to at most `maxBytes` UTF-8 bytes without splitting a
 * multi-byte character (the result is always valid UTF-8).
 */
export function truncateUtf8(value: string, maxBytes: number): string {
  const bytes = new TextEncoder().encode(value);
  if (bytes.length <= maxBytes) return value;
  let end = maxBytes;
  while (end > 0 && (bytes[end] & 0b1100_0000) === 0b1000_0000) end--;
  return new TextDecoder().decode(bytes.slice(0, end));
}
