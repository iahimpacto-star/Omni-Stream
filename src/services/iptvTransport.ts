import { Capacitor, CapacitorHttp, type HttpOptions, type HttpResponse } from '@capacitor/core';
import {
  estimateUtf8Bytes,
  MAX_M3U_BYTES,
  MAX_XMLTV_BYTES,
  readResponseTextWithLimit,
} from '../utils/sanitizer';
import { getAndroidRelayConfig } from '../utils/streamCandidates';
import {
  classifyIptvFetchError,
  isDomainParkingHtml,
  isHttpUrl,
  type IptvFetchDiagnostic,
} from './iptvFetcher';
import { getSupabaseClient, getSupabaseConfigStatus } from './supabaseClient';

export const NATIVE_IPTV_USER_AGENTS = [
  'VLC/3.0.20 LibVLC/3.0.20',
  'IPTVSmartersPro',
  'TiviMate/4.7.0 (Linux; Android 13)',
  'Lavf/60.16.100',
] as const;

const NATIVE_UA_RETRY_STATUSES = new Set([
  401, 403, 406, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526,
]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECT_HOPS = 5;

export type IptvTransportMode =
  | 'capacitor-native'
  | 'vite-dev-proxy'
  | 'supabase-edge-proxy'
  | 'web-direct';

export interface IptvTransportResult {
  ok: boolean;
  text: string;
  httpStatus: number;
  usedProxy: boolean;
  transportMode: IptvTransportMode;
  finalUrl: string;
  redirectCount?: number;
  userAgentUsed?: string;
  diagnostic?: IptvFetchDiagnostic;
}

export interface IptvTransportOptions {
  kind?: 'm3u' | 'xmltv' | 'xtream_json';
  userAgent?: string;
  onStatus?: (stage: string, percent: number) => void;
}

export interface IptvConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  httpStatus: number;
  transportMode: IptvTransportMode;
  finalUrl: string;
  estimatedEntries: number;
  byteSize: number;
  summary: string;
  diagnostic?: IptvFetchDiagnostic;
}

export type NativeHttpGetFn = (options: HttpOptions) => Promise<HttpResponse>;

let cachedViteProxyAvailable: boolean | null = null;
let inflightViteProxyCheck: Promise<boolean> | null = null;

/**
 * Strips stray spaces, tabs, and line breaks when users paste M3U URLs from phones/TVs.
 */
export function cleanIptvUrl(raw: string): string {
  return (raw || '').replace(/[\r\n\t]+/g, '').trim();
}

/**
 * Extracts Xtream Codes credentials (`server`, `username`, `password`) from a standard
 * `get.php?username=...&password=...` M3U link so the app can transparently fall back
 * to `player_api.php` (just like TiviMate / IPTV Smarters) when `get.php` fails.
 */
export function parseXtreamCredentialsFromM3uUrl(
  rawUrl: string
): { server: string; username: string; password: string } | null {
  try {
    const parsed = new URL(cleanIptvUrl(rawUrl));
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!/\/get\.php$/i.test(parsed.pathname)) return null;
    const username = (parsed.searchParams.get('username') || '').trim();
    const password = (parsed.searchParams.get('password') || '').trim();
    if (!username || !password) return null;
    return { server: parsed.origin, username, password };
  } catch {
    return null;
  }
}

/**
 * Case-insensitive header lookup for `Location` (Android HttpURLConnection / CapacitorHttp may return
 * `Location`, `location`, or `LOCATION`).
 */
export function findHeaderCaseInsensitive(
  headers: Record<string, string> | undefined,
  headerName: string
): string | null {
  if (!headers) return null;
  const target = headerName.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target && typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return null;
}

/**
 * Resolves a redirect `Location` header relative to `currentUrl` safely.
 */
export function resolveRedirectUrl(
  headers: Record<string, string> | undefined,
  currentUrl: string
): string | null {
  const location = findHeaderCaseInsensitive(headers, 'location');
  if (!location) return null;
  try {
    const resolved = new URL(location, currentUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      return null;
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

/**
 * Extracts a clean 120-character single-line preview of an unexpected response body (HTML/error page).
 */
export function extractResponsePreview(text: string, maxChars = 120): string {
  return (text || '').replace(/\s+/g, ' ').trim().slice(0, maxChars);
}

/**
 * Validates that downloaded M3U text actually contains playlist entries (#EXTM3U or #EXTINF)
 * and detects when a provider returned an HTML page (Cloudflare, error page, expired login).
 */
export function validateM3uTextContent(text: string): {
  valid: boolean;
  isHtmlPage?: boolean;
  preview?: string;
  reason?: string;
} {
  const sample = (text || '').trimStart();
  if (!sample) {
    return {
      valid: false,
      preview: '',
      reason: 'El servidor respondió con una lista vacía (0 bytes).',
    };
  }

  const preview = extractResponsePreview(sample, 120);
  const headLower = sample.slice(0, 800).toLowerCase();
  if (
    headLower.startsWith('<!doctype html') ||
    headLower.startsWith('<html') ||
    headLower.includes('<head>') ||
    headLower.includes('<title>') ||
    headLower.includes('<body') ||
    headLower.includes('cloudflare')
  ) {
    return {
      valid: false,
      isHtmlPage: true,
      preview,
      reason: `El servidor devolvió una página HTML (posible error, Cloudflare o enlace caducado) en lugar de una lista M3U. Inicio de respuesta: «${preview}»`,
    };
  }

  if (!sample.includes('#EXTM3U') && !sample.includes('#EXTINF')) {
    return {
      valid: false,
      preview,
      reason: `El contenido descargado no contiene cabeceras #EXTM3U ni #EXTINF. Inicio de respuesta: «${preview}»`,
    };
  }

  return { valid: true };
}

function isRunningOnHttpsOrigin(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location.protocol === 'https:';
}

/**
 * Returns the cached server proxy status synchronously (`true`, `false`, or `null` if not checked yet).
 */
export function getCachedViteDevProxyHealth(): boolean | null {
  if (Capacitor.isNativePlatform()) return false;
  return cachedViteProxyAvailable;
}

/**
 * Resets cached server proxy health (used in tests).
 */
export function resetViteDevProxyHealthCache(): void {
  cachedViteProxyAvailable = null;
  inflightViteProxyCheck = null;
}

/**
 * Checks whether the integrated backend IPTV proxy (`GET /api/iptv/health`) is active.
 * Accepts both Express full-stack (`mode: 'server-proxy'`) and dev proxy (`mode: 'vite-dev-proxy'`).
 * Never permanently caches `false` across explicit refreshes, and uses a cache-buster query
 * so stale browser/Service Worker caches cannot poison detection. NEVER runs on native Android.
 */
export async function checkViteDevProxyHealth(forceRefresh = false): Promise<boolean> {
  if (Capacitor.isNativePlatform() || typeof window === 'undefined' || typeof fetch !== 'function') {
    cachedViteProxyAvailable = false;
    return false;
  }

  if (!forceRefresh && cachedViteProxyAvailable === true) {
    return true;
  }

  if (!forceRefresh && inflightViteProxyCheck) {
    return inflightViteProxyCheck;
  }

  inflightViteProxyCheck = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4_000);
    try {
      const res = await fetch(`/api/iptv/health?_t=${Date.now()}`, {
        method: 'GET',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) {
        cachedViteProxyAvailable = false;
        return false;
      }
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('json')) {
        cachedViteProxyAvailable = false;
        return false;
      }
      const data = (await res.json().catch(() => null)) as { ok?: boolean; mode?: string } | null;
      const isOk = Boolean(
        data?.ok === true &&
          (data?.mode === 'server-proxy' || data?.mode === 'vite-dev-proxy' || !data?.mode)
      );
      cachedViteProxyAvailable = isOk;
      return isOk;
    } catch {
      cachedViteProxyAvailable = false;
      return false;
    } finally {
      clearTimeout(timer);
      inflightViteProxyCheck = null;
    }
  })();

  return inflightViteProxyCheck;
}

export function coerceCapacitorDataToText(data: unknown): string {
  if (typeof data === 'string') return data;
  if (data === null || data === undefined) return '';
  try {
    return JSON.stringify(data);
  } catch {
    return String(data);
  }
}

/**
 * A) ANDROID / GOOGLE TV NATIVE TRANSPORT (`CapacitorHttp.get` direct from device IP)
 * - ZERO fallback to `window.fetch()`!
 * - ZERO "Bloqueo CORS" diagnostic!
 * - Explicit `disableRedirects: true` + manual redirect loop (301/302/303/307/308, max 5 hops)
 *   to handle `http:// <-> https://` cross-protocol redirects reliably on Android `HttpURLConnection`
 *   while preserving `User-Agent` and `Accept: *\/\*`.
 * - Rotates `User-Agent` on HTTP 401/403/406 (`VLC/3.0.20 LibVLC/3.0.20`, `IPTVSmartersPro`, `Lavf/60.16.100`).
 * - Accepts optional `httpGetImpl` & `platformLabel` for deterministic unit testing in `node:test`.
 */
function buildNativeM3uUrlCandidates(
  rawUrl: string,
  kind: 'm3u' | 'xmltv' | 'xtream_json'
): string[] {
  const candidates: string[] = [rawUrl];
  if (kind !== 'm3u') return candidates;

  try {
    const parsed = new URL(rawUrl);
    const isXtreamGetPhp = /\/get\.php$/i.test(parsed.pathname);
    if (isXtreamGetPhp) {
      const output = (parsed.searchParams.get('output') || '').toLowerCase();
      if (output === 'ts' || output === 'mpegts') {
        const m3u8Variant = new URL(rawUrl);
        m3u8Variant.searchParams.set('output', 'm3u8');
        candidates.push(m3u8Variant.toString());
      }
      if (parsed.protocol === 'http:' && !parsed.port) {
        const httpsVariant = new URL(rawUrl);
        httpsVariant.protocol = 'https:';
        candidates.push(httpsVariant.toString());
      }
    }
  } catch {
    // Keep original URL only
  }

  return Array.from(new Set(candidates));
}

export async function executeNativeCapacitorGet(
  url: string,
  options: IptvTransportOptions = {},
  httpGetImpl: NativeHttpGetFn = (opts) => CapacitorHttp.get(opts),
  platformLabel: string = Capacitor.getPlatform() || 'android'
): Promise<IptvTransportResult> {
  const kind = options.kind || 'm3u';
  const maxBytes = kind === 'xmltv' ? MAX_XMLTV_BYTES : MAX_M3U_BYTES;
  const userAgents = Array.from(
    new Set([...(options.userAgent ? [options.userAgent] : []), ...NATIVE_IPTV_USER_AGENTS])
  );
  const urlCandidates = buildNativeM3uUrlCandidates(url, kind);

  let lastStatus = 0;
  let lastError = '';
  let lastErrorCode: string | undefined;
  let lastResponsePreview: string | undefined;
  let lastFinalUrl = url;
  let lastRedirectCount = 0;
  let lastUaUsed = userAgents[0];

  outer: for (let urlIdx = 0; urlIdx < urlCandidates.length; urlIdx++) {
    const candidateUrl = urlCandidates[urlIdx];

    for (let uaIdx = 0; uaIdx < userAgents.length; uaIdx++) {
      const ua = userAgents[uaIdx];
      lastUaUsed = ua;
      let currentUrl = candidateUrl;
      let redirectCount = 0;
      let shouldRetryNextUa = false;
      let shouldTryNextUrlCandidate = false;

      options.onStatus?.(
        urlIdx === 0 && uaIdx === 0
          ? 'Descargando directamente desde Android (CapacitorHttp)...'
          : urlIdx > 0
          ? `Probando variante compatible de enlace (${urlIdx + 1}/${urlCandidates.length})...`
          : `Reintentando con perfil de reproductor (${uaIdx + 1}/${userAgents.length})...`,
        Math.min(40, 12 + uaIdx * 6 + urlIdx * 5)
      );

      for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
        lastFinalUrl = currentUrl;
        lastRedirectCount = redirectCount;

        try {
          const res = await httpGetImpl({
            url: currentUrl,
            headers: {
              'User-Agent': ua,
              Accept: '*/*',
            },
            responseType: 'text',
            disableRedirects: true,
            connectTimeout: 25_000,
            readTimeout: 120_000,
          });

          const status = Number(res.status) || 0;
          lastStatus = status;

          // Handle HTTP <-> HTTPS (and relative) redirects manually while preserving User-Agent
          if (REDIRECT_STATUSES.has(status)) {
            const nextUrl = resolveRedirectUrl(res.headers, currentUrl);
            if (!nextUrl) {
              lastError = `El servidor devolvió redirección HTTP ${status} sin cabecera Location válida.`;
              break;
            }
            if (hop === MAX_REDIRECT_HOPS) {
              lastError = `Se superó el máximo de ${MAX_REDIRECT_HOPS} redirecciones (último destino: ${nextUrl}).`;
              break;
            }
            currentUrl = nextUrl;
            redirectCount++;
            lastFinalUrl = currentUrl;
            lastRedirectCount = redirectCount;
            continue;
          }

          if (status >= 200 && status < 300) {
            const text = coerceCapacitorDataToText(res.data);
            const finalUrl = res.url || currentUrl;
            lastFinalUrl = finalUrl;

            const byteSize = estimateUtf8Bytes(text);
            if (byteSize > maxBytes) {
              return {
                ok: false,
                text: '',
                httpStatus: 413,
                usedProxy: false,
                transportMode: 'capacitor-native',
                finalUrl,
                redirectCount,
                userAgentUsed: ua,
                diagnostic: classifyIptvFetchError({
                  url,
                  finalUrl,
                  status: 413,
                  code: 'SIZE_EXCEEDED',
                  rawError: `El archivo recibido (${(byteSize / (1024 * 1024)).toFixed(1)} MB) supera el límite seguro.`,
                  usedProxy: false,
                  isHttpsPage: false,
                  hasSupabaseSession: false,
                  supabaseConfigured: false,
                  isNativePlatform: true,
                  platform: platformLabel,
                  transportUsed: 'CapacitorHttp',
                  redirectCount,
                  userAgentUsed: ua,
                }),
              };
            }

            if (kind === 'm3u') {
              const contentCheck = validateM3uTextContent(text);
              if (!contentCheck.valid) {
                lastErrorCode = contentCheck.isHtmlPage ? 'HTML_RESPONSE' : undefined;
                lastError = contentCheck.reason || 'El contenido no contiene #EXTM3U ni #EXTINF.';
                lastResponsePreview = contentCheck.preview;

                // Domain-for-sale / parking pages come from DNS-level parking: fail fast with clear diagnosis.
                if (contentCheck.isHtmlPage && isDomainParkingHtml(text)) {
                  break outer;
                }

                // Many IPTV panels return an HTML decoy / UA-block page on VLC UA but serve real M3U on TiviMate/Smarters
                // or on output=m3u8. Rotate remaining User-Agents and URL variants before failing!
                if (uaIdx < userAgents.length - 1) {
                  shouldRetryNextUa = true;
                } else if (urlIdx < urlCandidates.length - 1) {
                  shouldTryNextUrlCandidate = true;
                }
                break;
              }
            }

            return {
              ok: true,
              text,
              httpStatus: status,
              usedProxy: false,
              transportMode: 'capacitor-native',
              finalUrl,
              redirectCount,
              userAgentUsed: ua,
            };
          }

          // Non-2xx response
          const errBodyPreview = extractResponsePreview(coerceCapacitorDataToText(res.data), 120);
          lastErrorCode = undefined;
          lastResponsePreview = errBodyPreview || undefined;
          lastError = errBodyPreview
            ? `HTTP ${status} — ${errBodyPreview}`
            : `El servidor respondió HTTP ${status}`;

          if (NATIVE_UA_RETRY_STATUSES.has(status) && uaIdx < userAgents.length - 1) {
            shouldRetryNextUa = true;
          } else if (NATIVE_UA_RETRY_STATUSES.has(status) && urlIdx < urlCandidates.length - 1) {
            shouldTryNextUrlCandidate = true;
          }
          break;
        } catch (err) {
          lastErrorCode = undefined;
          lastResponsePreview = undefined;
          lastError =
            err instanceof Error
              ? err.message
              : typeof err === 'string'
              ? err
              : JSON.stringify(err || 'Error desconocido en CapacitorHttp.get()');
          if (
            /reset|eof|unexpected end|broken pipe|socket closed/i.test(lastError) &&
            uaIdx < userAgents.length - 1
          ) {
            shouldRetryNextUa = true;
          }
          break;
        }
      }

      if (shouldTryNextUrlCandidate) {
        break;
      }
      if (!shouldRetryNextUa) {
        break outer;
      }
    }
  }

  return {
    ok: false,
    text: '',
    httpStatus: lastStatus,
    usedProxy: false,
    transportMode: 'capacitor-native',
    finalUrl: lastFinalUrl,
    redirectCount: lastRedirectCount,
    userAgentUsed: lastUaUsed,
    diagnostic: classifyIptvFetchError({
      url,
      finalUrl: lastFinalUrl,
      status: lastStatus,
      code: lastErrorCode,
      rawError: lastError || `Error nativo en CapacitorHttp (HTTP ${lastStatus})`,
      usedProxy: false,
      isHttpsPage: false,
      hasSupabaseSession: false,
      supabaseConfigured: false,
      isNativePlatform: true,
      platform: platformLabel,
      transportUsed: 'CapacitorHttp',
      redirectCount: lastRedirectCount,
      userAgentUsed: lastUaUsed,
      responsePreview: lastResponsePreview,
    }),
  };
}

/**
 * A0) ANDROID EMBEDDED LOOPBACK RELAY STREAMING TRANSPORT (`http://127.0.0.1:<port>/raw`)
 * Streams 50–200 MB M3U playlists and 15–30 MB Xtream JSON arrays directly inside Android
 * without serializing huge strings through Capacitor's Java-to-JS bridge (preventing OOM and
 * 30s timeouts), while still using the device's own residential IP + TiviMate/VLC UA rotation
 * + transparent GZIP decompression + live MB progress.
 * Returns `null` ONLY if the local loopback relay isn't ready yet so caller falls back to `CapacitorHttp`.
 */
async function fetchViaAndroidLocalRelay(
  url: string,
  options: IptvTransportOptions,
  platformLabel: string
): Promise<IptvTransportResult | null> {
  const relay = getAndroidRelayConfig();
  if (!relay || typeof fetch !== 'function') {
    return null;
  }

  const kind = options.kind || 'm3u';
  const maxBytes = kind === 'xmltv' ? MAX_XMLTV_BYTES : MAX_M3U_BYTES;
  const rawEndpoint = `${relay.baseUrl}/raw?token=${encodeURIComponent(relay.token)}&url=${encodeURIComponent(url)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 125_000);

  options.onStatus?.(
    kind === 'xtream_json'
      ? 'Descargando catálogo Xtream desde Android...'
      : kind === 'xmltv'
      ? 'Descargando guía EPG desde Android...'
      : 'Descargando lista IPTV completa desde Android (la primera vez puede tardar unos segundos)...',
    14
  );

  try {
    const res = await fetch(rawEndpoint, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });

    // If relay is an older build without /raw (404), fall back silently to CapacitorHttp
    if (res.status === 404 || res.status === 403) {
      return null;
    }

    const finalUrl = res.headers.get('X-Final-Url') || url;

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      const preview = extractResponsePreview(errBody, 120);
      return {
        ok: false,
        text: '',
        httpStatus: res.status,
        usedProxy: false,
        transportMode: 'capacitor-native',
        finalUrl,
        diagnostic: classifyIptvFetchError({
          url,
          finalUrl,
          status: res.status,
          rawError: preview ? `HTTP ${res.status} — ${preview}` : `El servidor respondió HTTP ${res.status}`,
          usedProxy: false,
          isHttpsPage: false,
          hasSupabaseSession: false,
          supabaseConfigured: false,
          isNativePlatform: true,
          platform: platformLabel,
          transportUsed: 'CapacitorHttp',
        }),
      };
    }

    const limited = await readResponseTextWithLimit(res, maxBytes, (receivedBytes, totalBytes) => {
      const mb = (receivedBytes / (1024 * 1024)).toFixed(1);
      const pct = totalBytes && totalBytes > 0
        ? Math.min(38, Math.max(15, Math.round(15 + (receivedBytes / totalBytes) * 23)))
        : Math.min(36, 15 + Math.floor(receivedBytes / (2 * 1024 * 1024)));
      options.onStatus?.(
        kind === 'xtream_json'
          ? `Descargando catálogo Xtream (${mb} MB)...`
          : kind === 'xmltv'
          ? `Descargando guía EPG (${mb} MB)...`
          : `Descargando lista IPTV (${mb} MB)...`,
        pct
      );
    });

    if (!limited.ok) {
      return {
        ok: false,
        text: '',
        httpStatus: 413,
        usedProxy: false,
        transportMode: 'capacitor-native',
        finalUrl,
        diagnostic: classifyIptvFetchError({
          url,
          finalUrl,
          status: 413,
          code: 'SIZE_EXCEEDED',
          rawError: limited.error,
          usedProxy: false,
          isHttpsPage: false,
          hasSupabaseSession: false,
          supabaseConfigured: false,
          isNativePlatform: true,
          platform: platformLabel,
          transportUsed: 'CapacitorHttp',
        }),
      };
    }

    if (kind === 'm3u') {
      const contentCheck = validateM3uTextContent(limited.text);
      if (!contentCheck.valid) {
        // If relay got a non-parking HTML decoy (e.g. UA/output filter), fall back to CapacitorHttp
        // so it can rotate User-Agents and output=m3u8 / https variants before failing.
        if (contentCheck.isHtmlPage && !isDomainParkingHtml(limited.text)) {
          return null;
        }
        return {
          ok: false,
          text: '',
          httpStatus: res.status,
          usedProxy: false,
          transportMode: 'capacitor-native',
          finalUrl,
          diagnostic: classifyIptvFetchError({
            url,
            finalUrl,
            status: res.status,
            code: contentCheck.isHtmlPage ? 'HTML_RESPONSE' : undefined,
            rawError: contentCheck.reason || 'El contenido no contiene #EXTM3U ni #EXTINF.',
            usedProxy: false,
            isHttpsPage: false,
            hasSupabaseSession: false,
            supabaseConfigured: false,
            isNativePlatform: true,
            platform: platformLabel,
            transportUsed: 'CapacitorHttp',
            responsePreview: contentCheck.preview,
          }),
        };
      }
    }

    return {
      ok: true,
      text: limited.text,
      httpStatus: res.status,
      usedProxy: false,
      transportMode: 'capacitor-native',
      finalUrl,
    };
  } catch (err) {
    // If local loopback 127.0.0.1 wasn't reachable yet (e.g. cold boot), fall back to CapacitorHttp
    if (err instanceof Error && err.name === 'AbortError') {
      return {
        ok: false,
        text: '',
        httpStatus: 504,
        usedProxy: false,
        transportMode: 'capacitor-native',
        finalUrl: url,
        diagnostic: classifyIptvFetchError({
          url,
          finalUrl: url,
          status: 504,
          code: 'TIMEOUT',
          rawError: 'Tiempo de espera agotado (120s) descargando desde Android.',
          usedProxy: false,
          isHttpsPage: false,
          hasSupabaseSession: false,
          supabaseConfigured: false,
          isNativePlatform: true,
          platform: platformLabel,
          transportUsed: 'CapacitorHttp',
        }),
      };
    }
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * B1) INTEGRATED SERVER PROXY TRANSPORT (`POST /api/iptv/fetch-playlist`, active on Web Dev & Production)
 * Returns `null` ONLY if the endpoint itself does not exist (e.g. purely static hosting without `server.ts`).
 */
async function fetchViaViteDevProxy(
  url: string,
  options: IptvTransportOptions
): Promise<IptvTransportResult | null> {
  const kind = options.kind || 'm3u';
  options.onStatus?.('Descargando lista mediante el servidor integrado...', 18);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 48_000);

  try {
    const res = await fetch('/api/iptv/fetch-playlist', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url,
        ...(options.userAgent ? { userAgent: options.userAgent } : {}),
      }),
      signal: controller.signal,
    });

    const contentType = (res.headers.get('content-type') || '').toLowerCase();

    // If hosted purely statically without server.ts, POST /api/iptv/fetch-playlist returns 404/405 or SPA HTML
    if (
      res.status === 405 ||
      (res.status === 404 && !contentType.includes('json')) ||
      (res.ok && contentType.includes('text/html') && !res.headers.get('X-Final-Url'))
    ) {
      cachedViteProxyAvailable = false;
      return null;
    }

    cachedViteProxyAvailable = true;
    const finalUrl = res.headers.get('X-Final-Url') || url;
    const uaUsed = res.headers.get('X-User-Agent-Used') || options.userAgent || NATIVE_IPTV_USER_AGENTS[0];
    const headerRedirects = Number(res.headers.get('X-Redirect-Count'));

    if (!res.ok) {
      let errBody: {
        error?: string;
        status?: number;
        reason?: string;
        code?: string;
        finalUrl?: string;
        redirectCount?: number;
      } = {};
      try {
        errBody = (await res.json()) as typeof errBody;
      } catch {
        // Non-JSON error body
      }
      const status = errBody.status || res.status;
      const reason = errBody.reason || errBody.error || `HTTP ${status}`;
      const resolvedFinalUrl = errBody.finalUrl || finalUrl;
      const redirectCount =
        typeof errBody.redirectCount === 'number'
          ? errBody.redirectCount
          : Number.isFinite(headerRedirects)
          ? headerRedirects
          : undefined;
      const isSsrf = errBody.code === 'SSRF_BLOCKED' || /ssrf|privada|local|metadatos/i.test(reason);
      return {
        ok: false,
        text: '',
        httpStatus: status,
        usedProxy: true,
        transportMode: 'vite-dev-proxy',
        finalUrl: resolvedFinalUrl,
        redirectCount,
        userAgentUsed: uaUsed,
        diagnostic: classifyIptvFetchError({
          url,
          finalUrl: resolvedFinalUrl,
          status,
          code: isSsrf
            ? 'SSRF_BLOCKED'
            : errBody.code === 'CLOUD_DATACENTER_BLOCKED'
            ? 'CLOUD_DATACENTER_BLOCKED'
            : status === 413
            ? 'SIZE_EXCEEDED'
            : status === 504
            ? 'TIMEOUT'
            : status === 403
            ? 'CLOUD_IP_BLOCKED'
            : status === 401
            ? 'AUTH_INVALID'
            : undefined,
          rawError: reason,
          usedProxy: true,
          isHttpsPage: isRunningOnHttpsOrigin(),
          hasSupabaseSession: false,
          supabaseConfigured: getSupabaseConfigStatus().configured,
          isNativePlatform: false,
          platform: 'web',
          transportUsed: 'Proxy',
          redirectCount,
          userAgentUsed: uaUsed,
        }),
      };
    }

    const maxBytes = kind === 'xmltv' ? MAX_XMLTV_BYTES : MAX_M3U_BYTES;
    const limited = await readResponseTextWithLimit(res, maxBytes, (receivedBytes, totalBytes) => {
      const mb = (receivedBytes / (1024 * 1024)).toFixed(1);
      const pct =
        totalBytes && totalBytes > 0
          ? Math.min(38, Math.max(19, Math.round(19 + (receivedBytes / totalBytes) * 19)))
          : Math.min(36, 19 + Math.floor(receivedBytes / (2 * 1024 * 1024)));
      options.onStatus?.(
        kind === 'xtream_json'
          ? `Descargando catálogo Xtream (${mb} MB)...`
          : kind === 'xmltv'
          ? `Descargando guía EPG (${mb} MB)...`
          : `Descargando lista IPTV (${mb} MB)...`,
        pct
      );
    });
    if (!limited.ok) {
      return {
        ok: false,
        text: '',
        httpStatus: 413,
        usedProxy: true,
        transportMode: 'vite-dev-proxy',
        finalUrl,
        userAgentUsed: uaUsed,
        diagnostic: classifyIptvFetchError({
          url,
          finalUrl,
          status: 413,
          code: 'SIZE_EXCEEDED',
          rawError: limited.error,
          usedProxy: true,
          isHttpsPage: isRunningOnHttpsOrigin(),
          hasSupabaseSession: false,
          supabaseConfigured: getSupabaseConfigStatus().configured,
          isNativePlatform: false,
          platform: 'web',
          transportUsed: 'Proxy',
          userAgentUsed: uaUsed,
        }),
      };
    }

    if (kind === 'm3u') {
      const contentCheck = validateM3uTextContent(limited.text);
      if (!contentCheck.valid) {
        return {
          ok: false,
          text: '',
          httpStatus: res.status,
          usedProxy: true,
          transportMode: 'vite-dev-proxy',
          finalUrl,
          userAgentUsed: uaUsed,
          diagnostic: classifyIptvFetchError({
            url,
            finalUrl,
            status: res.status,
            code: contentCheck.isHtmlPage ? 'HTML_RESPONSE' : undefined,
            rawError: contentCheck.reason || 'El contenido no contiene cabeceras #EXTM3U ni #EXTINF.',
            usedProxy: true,
            isHttpsPage: isRunningOnHttpsOrigin(),
            hasSupabaseSession: false,
            supabaseConfigured: getSupabaseConfigStatus().configured,
            isNativePlatform: false,
            platform: 'web',
            transportUsed: 'Proxy',
            userAgentUsed: uaUsed,
            responsePreview: contentCheck.preview,
          }),
        };
      }
    }

    return {
      ok: true,
      text: limited.text,
      httpStatus: 200,
      usedProxy: true,
      transportMode: 'vite-dev-proxy',
      finalUrl,
      redirectCount: Number.isFinite(headerRedirects) ? headerRedirects : undefined,
      userAgentUsed: uaUsed,
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    const errMsg = err instanceof Error ? err.message : 'Error de red en el servidor proxy';
    return {
      ok: false,
      text: '',
      httpStatus: isAbort ? 504 : 0,
      usedProxy: true,
      transportMode: 'vite-dev-proxy',
      finalUrl: url,
      diagnostic: classifyIptvFetchError({
        url,
        finalUrl: url,
        status: isAbort ? 504 : 0,
        code: isAbort ? 'TIMEOUT' : undefined,
        rawError: errMsg,
        usedProxy: true,
        isHttpsPage: isRunningOnHttpsOrigin(),
        hasSupabaseSession: false,
        supabaseConfigured: getSupabaseConfigStatus().configured,
        isNativePlatform: false,
        platform: 'web',
        transportUsed: 'Proxy',
      }),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * B2) SUPABASE EDGE FUNCTION PROXY (`m3u-proxy`, for static web production deployments ONLY)
 */
async function fetchViaSupabaseEdgeProxy(
  url: string,
  options: IptvTransportOptions
): Promise<IptvTransportResult | null> {
  const kind = options.kind || 'm3u';
  const config = getSupabaseConfigStatus();
  const supabase = getSupabaseClient();
  if (!config.configured || !supabase || !config.url) {
    return null;
  }

  const { data: sessionData } = await supabase.auth.getSession();
  const jwt = sessionData?.session?.access_token;
  if (!jwt) {
    return null;
  }

  options.onStatus?.('Usando proxy seguro en la nube...', 24);
  const endpoint = `${config.url.replace(/\/+$/, '')}/functions/v1/m3u-proxy`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 18_000);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${jwt}`,
        ...(config.anonKey ? { apikey: config.anonKey } : {}),
      },
      body: JSON.stringify({
        url,
        kind: kind === 'xmltv' ? 'xmltv' : 'm3u',
        userAgent: options.userAgent || NATIVE_IPTV_USER_AGENTS[0],
      }),
    });

    if (!res.ok) {
      let errBody: { error?: string; code?: string; upstreamStatus?: number } = {};
      try {
        errBody = (await res.json()) as typeof errBody;
      } catch {
        // ignore
      }
      const status = errBody.upstreamStatus || res.status;
      return {
        ok: false,
        text: '',
        httpStatus: status,
        usedProxy: true,
        transportMode: 'supabase-edge-proxy',
        finalUrl: url,
        diagnostic: classifyIptvFetchError({
          url,
          finalUrl: url,
          status,
          code: errBody.code,
          rawError: errBody.error || `HTTP ${status}`,
          usedProxy: true,
          isHttpsPage: isRunningOnHttpsOrigin(),
          hasSupabaseSession: true,
          supabaseConfigured: true,
          isNativePlatform: false,
          platform: 'web',
          transportUsed: 'Proxy',
        }),
      };
    }

    const maxBytes = kind === 'xmltv' ? MAX_XMLTV_BYTES : MAX_M3U_BYTES;
    const limited = await readResponseTextWithLimit(res, maxBytes);
    if (!limited.ok) {
      return {
        ok: false,
        text: '',
        httpStatus: 413,
        usedProxy: true,
        transportMode: 'supabase-edge-proxy',
        finalUrl: url,
        diagnostic: classifyIptvFetchError({
          url,
          finalUrl: url,
          status: 413,
          code: 'SIZE_EXCEEDED',
          rawError: limited.error,
          usedProxy: true,
          isHttpsPage: isRunningOnHttpsOrigin(),
          hasSupabaseSession: true,
          supabaseConfigured: true,
          isNativePlatform: false,
          platform: 'web',
          transportUsed: 'Proxy',
        }),
      };
    }

    if (kind === 'm3u') {
      const contentCheck = validateM3uTextContent(limited.text);
      if (!contentCheck.valid) {
        return {
          ok: false,
          text: '',
          httpStatus: 200,
          usedProxy: true,
          transportMode: 'supabase-edge-proxy',
          finalUrl: url,
          diagnostic: classifyIptvFetchError({
            url,
            finalUrl: url,
            status: 200,
            code: contentCheck.isHtmlPage ? 'HTML_RESPONSE' : undefined,
            rawError: contentCheck.reason || 'Contenido M3U inválido.',
            usedProxy: true,
            isHttpsPage: isRunningOnHttpsOrigin(),
            hasSupabaseSession: true,
            supabaseConfigured: true,
            isNativePlatform: false,
            platform: 'web',
            transportUsed: 'Proxy',
            responsePreview: contentCheck.preview,
          }),
        };
      }
    }

    return {
      ok: true,
      text: limited.text,
      httpStatus: 200,
      usedProxy: true,
      transportMode: 'supabase-edge-proxy',
      finalUrl: url,
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      text: '',
      httpStatus: isAbort ? 504 : 0,
      usedProxy: true,
      transportMode: 'supabase-edge-proxy',
      finalUrl: url,
      diagnostic: classifyIptvFetchError({
        url,
        finalUrl: url,
        status: isAbort ? 504 : 0,
        code: isAbort ? 'TIMEOUT' : undefined,
        rawError: err instanceof Error ? err.message : undefined,
        usedProxy: true,
        isHttpsPage: isRunningOnHttpsOrigin(),
        hasSupabaseSession: true,
        supabaseConfigured: true,
        isNativePlatform: false,
        platform: 'web',
        transportUsed: 'Proxy',
      }),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * SINGLE CENTRALIZED ENTRY POINT for ALL IPTV text downloads across the entire app:
 * - M3U / M3U8 playlists (`kind: 'm3u'`)
 * - Xtream Codes API (`player_api.php` / `get.php`, `kind: 'xtream_json'`)
 * - XMLTV EPG guides (`kind: 'xmltv'`)
 *
 * CRITICAL ANDROID CONTRACT:
 * When `Capacitor.isNativePlatform()` is `true`, this function uses EXCLUSIVELY `CapacitorHttp.get()`
 * with `disableRedirects: true` and manual redirect handling. It NEVER falls back to `window.fetch()`
 * and NEVER returns a "Bloqueo CORS" diagnostic on Android.
 */
export async function fetchIptvText(
  rawUrl: string,
  options: IptvTransportOptions = {}
): Promise<IptvTransportResult> {
  const kind = options.kind || 'm3u';
  const url = cleanIptvUrl(rawUrl);
  const isNative = Capacitor.isNativePlatform();
  const platformName = Capacitor.getPlatform() || (isNative ? 'android' : 'web');

  if (!/^https?:\/\//i.test(url)) {
    return {
      ok: false,
      text: '',
      httpStatus: 0,
      usedProxy: false,
      transportMode: isNative ? 'capacitor-native' : 'web-direct',
      finalUrl: url,
      diagnostic: {
        cause: 'network_error',
        title: 'URL no válida',
        detail: 'La dirección debe comenzar por http:// o https://.',
        suggestLocalFileUpload: true,
        usedProxy: false,
        technical: {
          platform: platformName,
          isNativePlatform: isNative,
          transportUsed: isNative ? 'CapacitorHttp' : 'Directo',
          initialUrl: rawUrl,
          finalUrl: url,
          httpStatus: 0,
          errorMessage: 'Protocolo inválido: se requiere http:// o https://',
        },
      },
    };
  }

  // =========================================================================
  // A) NATIVE ANDROID / GOOGLE TV APK -> Local loopback /raw relay (zero OOM, 120s, gzip)
  //    with seamless CapacitorHttp.get() fallback. NO external window.fetch(), NO CORS errors!
  // =========================================================================
  if (isNative) {
    const relayAttempt = await fetchViaAndroidLocalRelay(url, { ...options, kind }, platformName);
    if (relayAttempt !== null) {
      return relayAttempt;
    }
    return executeNativeCapacitorGet(url, { ...options, kind });
  }

  // =========================================================================
  // B) WEB BROWSER (DEV PREVIEW & FULL-STACK PRODUCTION)
  // =========================================================================
  const targetIsHttp = isHttpUrl(url);
  const serverProxyActive = await checkViteDevProxyHealth(true);

  // Always try the integrated /api/iptv/fetch-playlist proxy when available OR when an http:// URL
  // is requested from an HTTPS page (prevents false-negative health probes from triggering Mixed Content).
  if (serverProxyActive || (targetIsHttp && isRunningOnHttpsOrigin())) {
    const serverAttempt = await fetchViaViteDevProxy(url, { ...options, kind });
    if (serverAttempt !== null) {
      if (serverAttempt.ok) {
        return serverAttempt;
      }

      // If the cloud proxy was rejected (403/502/503/504/520-526) on an http:// URL, try a quick
      // direct HTTPS upgrade from the user's own device IP (bypasses datacenter IP blocks when supported).
      const isCloudRejectStatus =
        serverAttempt.httpStatus === 403 ||
        (serverAttempt.httpStatus >= 502 && serverAttempt.httpStatus <= 526);
      if (targetIsHttp && isCloudRejectStatus) {
        const httpsVariant = url.replace(/^http:\/\//i, 'https://');
        options.onStatus?.('Probando conexión directa segura desde tu IP...', 28);
        const directController = new AbortController();
        const directTimer = setTimeout(() => directController.abort(), 5_500);
        try {
          const directRes = await fetch(httpsVariant, {
            method: 'GET',
            signal: directController.signal,
          });
          if (directRes.ok) {
            const maxBytes = kind === 'xmltv' ? MAX_XMLTV_BYTES : MAX_M3U_BYTES;
            const limited = await readResponseTextWithLimit(directRes, maxBytes);
            if (limited.ok) {
              const validM3u = kind !== 'm3u' || validateM3uTextContent(limited.text).valid;
              if (validM3u) {
                return {
                  ok: true,
                  text: limited.text,
                  httpStatus: directRes.status,
                  usedProxy: false,
                  transportMode: 'web-direct',
                  finalUrl: directRes.url || httpsVariant,
                };
              }
            }
          }
        } catch {
          // Expected when provider has no HTTPS or blocks browser CORS — keep honest server proxy diagnostic
        } finally {
          clearTimeout(directTimer);
        }
      }

      return serverAttempt;
    }
  }

  const edgeAttempt = await fetchViaSupabaseEdgeProxy(url, { ...options, kind });
  if (edgeAttempt && edgeAttempt.ok) {
    return edgeAttempt;
  }

  if (!targetIsHttp || !isRunningOnHttpsOrigin()) {
    options.onStatus?.('Descargando directamente...', 20);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const res = await fetch(url, { method: 'GET', signal: controller.signal });
      const finalUrl = res.url || url;

      if (res.ok) {
        const maxBytes = kind === 'xmltv' ? MAX_XMLTV_BYTES : MAX_M3U_BYTES;
        const limited = await readResponseTextWithLimit(res, maxBytes);
        if (!limited.ok) {
          return {
            ok: false,
            text: '',
            httpStatus: 413,
            usedProxy: false,
            transportMode: 'web-direct',
            finalUrl,
            diagnostic: classifyIptvFetchError({
              url,
              finalUrl,
              status: 413,
              code: 'SIZE_EXCEEDED',
              rawError: limited.error,
              usedProxy: false,
              isHttpsPage: isRunningOnHttpsOrigin(),
              hasSupabaseSession: false,
              supabaseConfigured: getSupabaseConfigStatus().configured,
              isNativePlatform: false,
              platform: platformName,
              transportUsed: 'Directo',
            }),
          };
        }
        if (kind === 'm3u') {
          const contentCheck = validateM3uTextContent(limited.text);
          if (!contentCheck.valid) {
            return {
              ok: false,
              text: '',
              httpStatus: res.status,
              usedProxy: false,
              transportMode: 'web-direct',
              finalUrl,
              diagnostic: classifyIptvFetchError({
                url,
                finalUrl,
                status: res.status,
                code: contentCheck.isHtmlPage ? 'HTML_RESPONSE' : undefined,
                rawError: contentCheck.reason || 'Contenido M3U no válido.',
                usedProxy: false,
                isHttpsPage: isRunningOnHttpsOrigin(),
                hasSupabaseSession: false,
                supabaseConfigured: getSupabaseConfigStatus().configured,
                isNativePlatform: false,
                platform: platformName,
                transportUsed: 'Directo',
                responsePreview: contentCheck.preview,
              }),
            };
          }
        }
        return {
          ok: true,
          text: limited.text,
          httpStatus: res.status,
          usedProxy: false,
          transportMode: 'web-direct',
          finalUrl,
        };
      }

      return {
        ok: false,
        text: '',
        httpStatus: res.status,
        usedProxy: false,
        transportMode: 'web-direct',
        finalUrl,
        diagnostic: classifyIptvFetchError({
          url,
          finalUrl,
          status: res.status,
          usedProxy: false,
          isHttpsPage: isRunningOnHttpsOrigin(),
          hasSupabaseSession: false,
          supabaseConfigured: getSupabaseConfigStatus().configured,
          isNativePlatform: false,
          platform: platformName,
          transportUsed: 'Directo',
        }),
      };
    } catch (err) {
      if (edgeAttempt) return edgeAttempt;
      return {
        ok: false,
        text: '',
        httpStatus: 0,
        usedProxy: false,
        transportMode: 'web-direct',
        finalUrl: url,
        diagnostic: classifyIptvFetchError({
          url,
          finalUrl: url,
          rawError: err instanceof Error ? err.message : undefined,
          usedProxy: false,
          isHttpsPage: isRunningOnHttpsOrigin(),
          hasSupabaseSession: false,
          supabaseConfigured: getSupabaseConfigStatus().configured,
          isNativePlatform: false,
          platform: platformName,
          transportUsed: 'Directo',
        }),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  if (edgeAttempt) {
    return edgeAttempt;
  }

  return {
    ok: false,
    text: '',
    httpStatus: 0,
    usedProxy: false,
    transportMode: 'web-direct',
    finalUrl: url,
    diagnostic: classifyIptvFetchError({
      url,
      finalUrl: url,
      usedProxy: false,
      isHttpsPage: isRunningOnHttpsOrigin(),
      hasSupabaseSession: false,
      supabaseConfigured: getSupabaseConfigStatus().configured,
      isNativePlatform: false,
      platform: platformName,
      transportUsed: 'Directo',
    }),
  };
}

/**
 * Alias kept for backwards compatibility with internal callers.
 */
export const fetchIptvResource = fetchIptvText;

/**
 * Convenience helper for Xtream Codes JSON endpoints (`player_api.php`) routed 100% through `fetchIptvText`.
 */
export async function fetchXtreamJsonViaTransport<T = unknown>(
  rawUrl: string,
  onStatus?: (stage: string, percent: number) => void
): Promise<{
  ok: boolean;
  data: T | null;
  status: number;
  finalUrl?: string;
  error?: string;
  diagnostic?: IptvFetchDiagnostic;
}> {
  const res = await fetchIptvText(rawUrl, { kind: 'xtream_json', onStatus });
  if (!res.ok) {
    return {
      ok: false,
      data: null,
      status: res.httpStatus,
      finalUrl: res.finalUrl,
      error: res.diagnostic
        ? `${res.diagnostic.title}. ${res.diagnostic.detail}`
        : 'Error conectando con Xtream Codes.',
      diagnostic: res.diagnostic,
    };
  }
  try {
    const parsed = JSON.parse(res.text) as T;
    return { ok: true, data: parsed, status: res.httpStatus, finalUrl: res.finalUrl };
  } catch {
    const preview = extractResponsePreview(res.text, 120);
    return {
      ok: false,
      data: null,
      status: res.httpStatus,
      finalUrl: res.finalUrl,
      error: `El servidor Xtream no devolvió JSON válido. Inicio de respuesta: «${preview}»`,
      diagnostic: {
        cause: 'http_error',
        title: 'Respuesta Xtream Codes no válida',
        detail: `Se esperaba JSON de player_api.php pero el servidor devolvió: «${preview}»`,
        httpStatus: res.httpStatus,
        suggestLocalFileUpload: true,
        usedProxy: res.usedProxy,
        technical: {
          platform: Capacitor.getPlatform() || (Capacitor.isNativePlatform() ? 'android' : 'web'),
          isNativePlatform: Capacitor.isNativePlatform(),
          transportUsed:
            res.transportMode === 'capacitor-native'
              ? 'CapacitorHttp'
              : res.usedProxy
              ? 'Proxy'
              : 'Directo',
          initialUrl: rawUrl,
          finalUrl: res.finalUrl,
          redirectCount: res.redirectCount,
          httpStatus: res.httpStatus,
          errorMessage: 'JSON inválido desde player_api.php',
          responsePreview: preview,
        },
      },
    };
  }
}

/**
 * Fast connection test for the "Probar conexión" button inside AddIptvModal.
 */
export async function testIptvConnection(rawUrl: string): Promise<IptvConnectionTestResult> {
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const res = await fetchIptvText(rawUrl, { kind: 'm3u' });
  const latencyMs = Math.max(
    1,
    Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started)
  );

  if (!res.ok) {
    return {
      ok: false,
      latencyMs,
      httpStatus: res.httpStatus,
      transportMode: res.transportMode,
      finalUrl: res.finalUrl,
      estimatedEntries: 0,
      byteSize: 0,
      summary: res.diagnostic?.title || 'No se pudo conectar con la lista IPTV.',
      diagnostic: res.diagnostic,
    };
  }

  const byteSize = estimateUtf8Bytes(res.text);
  const matches = res.text.match(/^#EXTINF:/gm);
  const estimatedEntries = matches ? matches.length : 0;
  const modeLabel =
    res.transportMode === 'capacitor-native'
      ? 'Android nativo (CapacitorHttp)'
      : res.transportMode === 'vite-dev-proxy'
      ? 'Proxy servidor'
      : res.transportMode === 'supabase-edge-proxy'
      ? 'Proxy seguro nube'
      : 'Web directo';

  const mb = (byteSize / (1024 * 1024)).toFixed(2);
  return {
    ok: true,
    latencyMs,
    httpStatus: res.httpStatus,
    transportMode: res.transportMode,
    finalUrl: res.finalUrl,
    estimatedEntries,
    byteSize,
    summary: `Conexión OK (${latencyMs} ms · ${modeLabel}) · ~${estimatedEntries.toLocaleString('es-ES')} entradas (${mb} MB).`,
  };
}
