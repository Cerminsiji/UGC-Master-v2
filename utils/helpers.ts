export function formatDuration(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function generateId(): string {
  return 'scene_' + Math.random().toString(36).substring(2, 9) + '_' + Date.now();
}

export function copyToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(text).then(() => true).catch(() => false);
  } else {
    // Fallback
    const textArea = document.createElement('textarea');
    textArea.value = text;
    textArea.style.position = 'fixed';
    textArea.style.opacity = '0';
    document.body.appendChild(textArea);
    textArea.focus();
    textArea.select();
    try {
      document.execCommand('copy');
      document.body.removeChild(textArea);
      return Promise.resolve(true);
    } catch {
      document.body.removeChild(textArea);
      return Promise.resolve(false);
    }
  }
}

/**
 * Compress & resize an uploaded image File into a lightweight base64 Data URL
 * suitable for multimodal Gemini storyboard generation and Google Flow reference.
 */
export function compressImageFileToDataUrl(
  file: File,
  maxDim = 800,
  quality = 0.82
): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Gagal membaca file gambar'));
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      if (typeof window === 'undefined') {
        resolve(dataUrl);
        return;
      }
      const img = new window.Image();
      img.onerror = () => resolve(dataUrl);
      img.onload = () => {
        try {
          let width = img.width || 512;
          let height = img.height || 512;
          if (width > maxDim || height > maxDim) {
            if (width >= height) {
              height = Math.round((height * maxDim) / width);
              width = maxDim;
            } else {
              width = Math.round((width * maxDim) / height);
              height = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(dataUrl);
            return;
          }
          // Paint crisp white canvas before drawing so RGBA transparent PNG cutouts do NOT flatten to pitch-black
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, width, height);
          ctx.drawImage(img, 0, 0, width, height);
          const compressed = canvas.toDataURL('image/jpeg', quality);
          resolve(compressed || dataUrl);
        } catch {
          resolve(dataUrl);
        }
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Convert multiple File objects (FileList or File[]) into compressed Data URLs
 */
export async function filesToReferenceImages(
  files: FileList | File[],
  maxCount = 8
): Promise<string[]> {
  const arr = Array.from(files).filter((f) => f && f.type.startsWith('image/')).slice(0, maxCount);
  const results: string[] = [];
  for (const file of arr) {
    try {
      const dataUrl = await compressImageFileToDataUrl(file);
      if (dataUrl) results.push(dataUrl);
    } catch {
      // Skip unreadable file
    }
  }
  return results;
}

export function sanitizePayloadForJson<T extends Record<string, any>>(payload: T): T {
  const clone: Record<string, any> = { ...payload };
  let stripped = false;
  if (typeof clone.referenceImage === 'string' && clone.referenceImage.startsWith('data:')) {
    clone.referenceImage = 'Gambar Referensi Produk Terlampir';
    stripped = true;
  }
  if (Array.isArray(clone.referenceImages)) {
    clone.referenceImageCount = clone.referenceImages.length;
    clone.referenceImages = clone.referenceImages.map((img: string, idx: number) => {
      if (typeof img === 'string' && img.startsWith('data:')) {
        stripped = true;
        return `Gambar Referensi #${idx + 1} Terlampir`;
      }
      return img;
    });
  }
  if (stripped) {
    clone._imagesStrippedInTransport = true;
  }
  return clone as T;
}

export function safeJsonParse<T = any>(raw: string | null | undefined): T | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) {
    return null;
  }
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    return null;
  }
}

export async function safeParseJsonResponse<T = any>(res: Response): Promise<T | null> {
  try {
    const text = await res.text();
    return safeJsonParse<T>(text);
  } catch {
    return null;
  }
}

/**
 * Resilient JSON API caller that handles Cloud Run / AI Studio Nginx 302 auth-cache redirects:
 * 1. Sends POST with credentials included (with full base64 referenceImages for multimodal Gemini).
 * 2. If a 302 redirect converted POST -> GET (405) or returned HTML cookie_check, warms /api/health and retries POST.
 * 3. If POST is still intercepted by cross-site iframe rules, falls back to GET ?payload=... with sanitized URL-safe payload.
 */
export async function postJsonWithRetry<T = any>(
  endpoint: string,
  payload: Record<string, any>
): Promise<T | null> {
  const postBodyStr = JSON.stringify(payload);
  const getSafeBodyStr = JSON.stringify(sanitizePayloadForJson(payload));

  const tryParseJson = safeParseJsonResponse<T>;

  // Attempt 1: Standard POST (includes full multimodal referenceImages)
  try {
    const res1 = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: postBodyStr,
      credentials: 'include',
    });
    const parsed1 = await tryParseJson(res1);
    if (parsed1 && (res1.ok || (parsed1 as any).error)) {
      return parsed1;
    }
  } catch {}

  // Warmup Nginx auth_token_cache with a lightweight GET request
  try {
    await fetch('/api/health', {
      method: 'GET',
      cache: 'no-store',
      credentials: 'include',
    });
  } catch {}

  // Attempt 2: Retry POST now that auth_token_cache is warm
  try {
    const res2 = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: postBodyStr,
      credentials: 'include',
    });
    const parsed2 = await tryParseJson(res2);
    if (parsed2 && (res2.ok || (parsed2 as any).error)) {
      return parsed2;
    }
  } catch {}

  // Attempt 3: Fallback to GET with query parameter (survives 302 redirects with query args intact)
  try {
    const sep = endpoint.includes('?') ? '&' : '?';
    const getUrl = `${endpoint}${sep}payload=${encodeURIComponent(getSafeBodyStr)}`;
    const res3 = await fetch(getUrl, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'include',
    });
    const parsed3 = await tryParseJson(res3);
    if (parsed3 && (res3.ok || (parsed3 as any).error)) {
      return parsed3;
    }
  } catch {}

  return null;
}

const AUTO_DETECT_CACHE_STORAGE_KEY = 'ugc_autodetect_cache_v1';
const AUTO_DETECT_CACHE_TTL_MS = 30 * 60 * 1000;

function fnv1aHash(str: string): string {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function buildAutoDetectCacheKey(input: string, referenceImages?: string[]): string {
  const imgSig = Array.isArray(referenceImages)
    ? referenceImages
        .slice(0, 6)
        .map((img) => `${img.length}:${img.slice(0, 48)}:${img.slice(-24)}`)
        .join('|')
    : '';
  return `ad_${fnv1aHash(`${input.trim().toLowerCase()}::${imgSig}`)}`;
}

export function getCachedAutoDetectResult<T = any>(cacheKey: string): T | null {
  if (typeof window === 'undefined' || !window.sessionStorage) return null;
  try {
    const raw = window.sessionStorage.getItem(AUTO_DETECT_CACHE_STORAGE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, { ts: number; data: T }>;
    const entry = map?.[cacheKey];
    if (!entry || !entry.data) return null;
    if (Date.now() - Number(entry.ts || 0) > AUTO_DETECT_CACHE_TTL_MS) {
      delete map[cacheKey];
      window.sessionStorage.setItem(AUTO_DETECT_CACHE_STORAGE_KEY, JSON.stringify(map));
      return null;
    }
    return entry.data;
  } catch {
    return null;
  }
}

export function setCachedAutoDetectResult<T = any>(cacheKey: string, data: T): void {
  if (typeof window === 'undefined' || !window.sessionStorage || !data) return;
  try {
    const raw = window.sessionStorage.getItem(AUTO_DETECT_CACHE_STORAGE_KEY);
    const map: Record<string, { ts: number; data: T }> = raw ? JSON.parse(raw) : {};
    map[cacheKey] = { ts: Date.now(), data };
    const entries = Object.entries(map).sort((a, b) => (b[1]?.ts || 0) - (a[1]?.ts || 0));
    const trimmed = Object.fromEntries(entries.slice(0, 20));
    window.sessionStorage.setItem(AUTO_DETECT_CACHE_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors
  }
}

