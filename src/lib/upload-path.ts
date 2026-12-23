/** Path-only helpers. Safe in the browser — no Node `crypto`. */

export function canonicalUploadPath(filePath: string): string {
  return String(filePath ?? '').trim().split('#')[0]?.split('?')[0] ?? '';
}

/** Prefer a signed `/api/uploads` URL when the same file appears twice. */
export function preferSignedUploadUrl(existing: string | undefined, next: string): string {
  const incoming = next.trim();
  if (!existing) return incoming;
  if (incoming.includes('?u=') && !existing.includes('?u=')) return incoming;
  return existing;
}

export const UPLOAD_THUMB_WIDTH = 320;
export const UPLOAD_REVIEW_WIDTH = 960;

/** List/review URL. Keeps the signed `u` token and asks the upload route for a smaller JPEG. */
export function uploadThumbUrl(src: string, width = UPLOAD_THUMB_WIDTH): string {
  const raw = String(src ?? '').trim();
  if (!raw || raw.startsWith('blob:') || raw.startsWith('data:')) return raw;
  const q = raw.indexOf('?');
  const path = q >= 0 ? raw.slice(0, q) : raw;
  const params = new URLSearchParams(q >= 0 ? raw.slice(q + 1) : '');
  params.set('w', String(width));
  return `${path}?${params.toString()}`;
}
