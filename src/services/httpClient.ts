import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { readResponseTextWithLimit } from '../utils/sanitizer';
import { base64ToBytes } from './cryptoService';

export interface SmartHttpRequestOptions {
  url: string;
  method?: 'GET' | 'POST' | 'HEAD';
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  maxBytes?: number;
  responseType?: 'text' | 'json' | 'arraybuffer';
}

export interface SmartHttpResponse<T = string> {
  ok: boolean;
  status: number;
  headers: Record<string, string>;
  data: T;
  error?: string;
}

function normalizeHeaders(headers?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  for (const [k, v] of Object.entries(headers)) {
    out[k.toLowerCase()] = String(v);
  }
  return out;
}

/**
 * Unified HTTP client:
 * - In native Android Capacitor APK: explicitly uses `CapacitorHttp.request()` without patching `window.fetch`
 *   so Plex, Stremio, M3U, Xtream and XMLTV requests bypass WebView CORS cleanly.
 * - In web browsers: uses standard `fetch()` with AbortController timeout and incremental byte limits.
 */
export async function smartHttpRequest<T = string>(
  options: SmartHttpRequestOptions
): Promise<SmartHttpResponse<T>> {
  const method = options.method || 'GET';
  const timeoutMs = options.timeoutMs ?? 15_000;
  const responseType = options.responseType || 'text';

  if (Capacitor.isNativePlatform()) {
    try {
      const capRes = await CapacitorHttp.request({
        url: options.url,
        method,
        headers: options.headers,
        data: options.body,
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs,
        responseType: responseType === 'arraybuffer' ? 'arraybuffer' : responseType === 'json' ? 'json' : 'text',
      });

      const ok = capRes.status >= 200 && capRes.status < 300;
      const headers = normalizeHeaders(capRes.headers);

      if (responseType === 'arraybuffer') {
        let buffer: ArrayBuffer;
        if (capRes.data instanceof ArrayBuffer) {
          buffer = capRes.data;
        } else if (typeof capRes.data === 'string') {
          const bytes = base64ToBytes(capRes.data);
          buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        } else {
          buffer = new ArrayBuffer(0);
        }
        return { ok, status: capRes.status, headers, data: buffer as unknown as T };
      }

      if (responseType === 'json') {
        if (typeof capRes.data === 'string') {
          const trimmed = capRes.data.trim();
          if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            try {
              return { ok, status: capRes.status, headers, data: JSON.parse(trimmed) as T };
            } catch {
              return { ok, status: capRes.status, headers, data: trimmed as unknown as T };
            }
          }
          // Preserve raw XML/text body (e.g. Plex XML fallback) without crashing JSON.parse
          return { ok, status: capRes.status, headers, data: (trimmed || null) as unknown as T };
        }
        return { ok, status: capRes.status, headers, data: capRes.data as T };
      }

      const textData = typeof capRes.data === 'string' ? capRes.data : JSON.stringify(capRes.data ?? '');
      if (options.maxBytes) {
        const size = new TextEncoder().encode(textData).byteLength;
        if (size > options.maxBytes) {
          return {
            ok: false,
            status: 413,
            headers,
            data: '' as unknown as T,
            error: `El archivo supera el límite seguro de ${Math.round(options.maxBytes / (1024 * 1024))} MB.`,
          };
        }
      }
      return { ok, status: capRes.status, headers, data: textData as unknown as T };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        headers: {},
        data: (responseType === 'arraybuffer' ? new ArrayBuffer(0) : responseType === 'json' ? null : '') as T,
        error: err instanceof Error ? err.message : 'Error de red nativo (CapacitorHttp).',
      };
    }
  }

  // Web browser fetch with AbortController timeout
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(options.url, {
      method,
      headers: options.headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });

    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        headers,
        data: (responseType === 'arraybuffer' ? new ArrayBuffer(0) : responseType === 'json' ? null : '') as T,
        error: `HTTP ${res.status}`,
      };
    }

    if (responseType === 'arraybuffer') {
      const buf = await res.arrayBuffer();
      return { ok: true, status: res.status, headers, data: buf as unknown as T };
    }

    if (responseType === 'json') {
      const rawText = await res.text();
      const trimmed = rawText.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
          return { ok: true, status: res.status, headers, data: JSON.parse(trimmed) as T };
        } catch {
          return { ok: true, status: res.status, headers, data: trimmed as unknown as T };
        }
      }
      return { ok: true, status: res.status, headers, data: (trimmed || null) as unknown as T };
    }

    if (options.maxBytes) {
      const limited = await readResponseTextWithLimit(res, options.maxBytes);
      if (!limited.ok) {
        return {
          ok: false,
          status: 413,
          headers,
          data: '' as unknown as T,
          error: limited.error,
        };
      }
      return { ok: true, status: res.status, headers, data: limited.text as unknown as T };
    }

    const text = await res.text();
    return { ok: true, status: res.status, headers, data: text as unknown as T };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      status: 0,
      headers: {},
      data: (responseType === 'arraybuffer' ? new ArrayBuffer(0) : responseType === 'json' ? null : '') as T,
      error: isAbort
        ? 'Tiempo de espera agotado en la conexión.'
        : err instanceof Error
        ? err.message
        : 'Error de red o bloqueo CORS.',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function smartFetchText(
  url: string,
  options: Omit<SmartHttpRequestOptions, 'url' | 'responseType'> = {}
): Promise<SmartHttpResponse<string>> {
  return smartHttpRequest<string>({ ...options, url, responseType: 'text' });
}

export async function smartFetchJson<T = unknown>(
  url: string,
  options: Omit<SmartHttpRequestOptions, 'url' | 'responseType'> = {}
): Promise<SmartHttpResponse<T>> {
  return smartHttpRequest<T>({ ...options, url, responseType: 'json' });
}

export async function smartFetchArrayBuffer(
  url: string,
  options: Omit<SmartHttpRequestOptions, 'url' | 'responseType'> = {}
): Promise<SmartHttpResponse<ArrayBuffer>> {
  return smartHttpRequest<ArrayBuffer>({ ...options, url, responseType: 'arraybuffer' });
}
