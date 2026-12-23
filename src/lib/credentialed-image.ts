import { canonicalUploadPath } from '@/lib/upload-path';

const blobByKey = new Map<string, string>();
const inflight = new Map<string, Promise<string | null>>();
const MAX_PARALLEL = 4;
let active = 0;
const waiting: Array<() => void> = [];

function cacheKey(src: string): string {
  const path = canonicalUploadPath(src) || src;
  const q = src.indexOf('?');
  return q >= 0 ? `${path}${src.slice(q)}` : path;
}

function isLocalPreview(src: string): boolean {
  return src.startsWith('blob:') || src.startsWith('data:');
}

function isSignedUpload(src: string): boolean {
  return src.includes('?u=') || src.includes('&u=');
}

async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX_PARALLEL) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  active += 1;
  try {
    return await fn();
  } finally {
    active -= 1;
    waiting.shift()?.();
  }
}

async function tryFetchImage(src: string, cache: RequestCache): Promise<string | null> {
  const res = await fetch(src, { credentials: 'include', cache });
  if (!res.ok) return null;
  const blob = await res.blob();
  const type = (blob.type || '').toLowerCase();
  if (type && !type.startsWith('image/') && type !== 'application/octet-stream') return null;
  return URL.createObjectURL(blob);
}

async function fetchAsObjectUrl(src: string): Promise<string | null> {
  const key = cacheKey(src);
  const hit = blobByKey.get(key);
  if (hit) return hit;
  const pending = inflight.get(key);
  if (pending) return pending;
  const run = (async () => {
    try {
      return await withSlot(async () => {
        // Signed URLs can use the browser cache. Unsigned cookie fetches stay no-store
        // so Safari/WKWebView does not reuse a cached 401 and leave photos blank.
        const firstCache: RequestCache = isSignedUpload(src) ? 'default' : 'no-store';
        let url = await tryFetchImage(src, firstCache);
        if (!url) url = await tryFetchImage(src, 'no-store');
        if (!url) url = await tryFetchImage(src, 'reload');
        if (!url) return null;
        blobByKey.set(key, url);
        return url;
      });
    } catch {
      return null;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, run);
  return run;
}

/** WKWebView often omits cookies on `<img src>` but includes them on fetch(). */
export function loadCredentialedImage(src: string | null | undefined): Promise<string | null> {
  const raw = String(src ?? '').trim();
  if (!raw) return Promise.resolve(null);
  if (isLocalPreview(raw)) return Promise.resolve(raw);
  return fetchAsObjectUrl(raw);
}
