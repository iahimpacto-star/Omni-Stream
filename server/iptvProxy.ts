import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import { PassThrough, Readable } from 'node:stream';
import express, { type Request, type Response as ExpressResponse, type Router } from 'express';

const IPTV_TRANSCODE_MAX_CONCURRENT = 4;
let cachedFfmpegAvailable: boolean | null = null;

export function isServerFfmpegAvailable(): boolean {
  if (cachedFfmpegAvailable !== null) return cachedFfmpegAvailable;
  try {
    const res = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 3_000 });
    cachedFfmpegAvailable = res.status === 0;
  } catch {
    cachedFfmpegAvailable = false;
  }
  return cachedFfmpegAvailable;
}

const IPTV_PROXY_MAX_REDIRECTS = 6;
const IPTV_PROXY_PLAYLIST_TIMEOUT_MS = 45_000;
const IPTV_PROXY_ATTEMPT_CONNECT_TIMEOUT_MS = 16_000;
const IPTV_PROXY_STREAM_CONNECT_TIMEOUT_MS = 22_000;
const IPTV_PROXY_PLAYLIST_MAX_BYTES = 50 * 1024 * 1024; // 50 MB
const IPTV_PROXY_MANIFEST_MAX_BYTES = 4 * 1024 * 1024; // 4 MB

/**
 * TiviMate-first player User-Agent rotation list.
 * Real Xtream/IPTV panels frequently accept TiviMate / IPTVSmartersPro / VLC
 * while rejecting or returning 403/502/520 for generic Node/browser UAs (or vice versa).
 */
export const IPTV_ROTATION_USER_AGENTS = [
  'TiviMate/4.7.0 (Linux; Android 13)',
  'IPTVSmartersPro',
  'VLC/3.0.20 LibVLC/3.0.20',
  'Lavf/60.16.100',
  'curl/8.7.1',
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
];

const ROTATION_RETRY_STATUSES = new Set([
  401, 403, 406, 429, 451, 500, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526,
]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export interface ValidatedTarget {
  ok: true;
  url: URL;
  /** Validated public IP address pinned for the TCP connection (prevents DNS rebinding & IPv6 hangs) */
  resolvedIp: string;
  family: 4 | 6;
}

export interface InvalidTarget {
  ok: false;
  status: number;
  reason: string;
  code?: string;
}

/**
 * Checks whether an IPv4 address belongs to loopback, private RFC1918, CGNAT,
 * link-local/cloud metadata, unspecified, multicast, or reserved ranges.
 */
export function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a >= 224) return true; // multicast & reserved
  return false;
}

/**
 * Checks whether an IPv6 address (including IPv4-mapped ::ffff:x.x.x.x / hex forms)
 * belongs to loopback, unspecified, ULA (fc00::/7), link-local (fe80::/10), or multicast.
 */
export function isBlockedIpv6(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (ip === '::' || ip === '::1' || ip === '0:0:0:0:0:0:0:0' || ip === '0:0:0:0:0:0:0:1') {
    return true;
  }
  if (ip.startsWith('::ffff:')) {
    const tail = ip.slice('::ffff:'.length);
    if (net.isIPv4(tail)) {
      return isBlockedIpv4(tail);
    }
    const hexPair = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexPair) {
      const hi = parseInt(hexPair[1], 16);
      const lo = parseInt(hexPair[2], 16);
      const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      return isBlockedIpv4(ipv4);
    }
  }
  const firstGroup = ip.split(':')[0] || '0';
  const firstNum = parseInt(firstGroup, 16);
  if (!Number.isNaN(firstNum)) {
    if ((firstNum & 0xfe00) === 0xfc00) return true; // fc00::/7
    if ((firstNum & 0xffc0) === 0xfe80) return true; // fe80::/10
    if ((firstNum & 0xff00) === 0xff00) return true; // ff00::/8
  }
  return false;
}

export function isBlockedIpLiteral(ip: string): boolean {
  const clean = ip.trim().replace(/^\[|\]$/g, '');
  const version = net.isIP(clean);
  if (version === 4) return isBlockedIpv4(clean);
  if (version === 6) return isBlockedIpv6(clean);
  return false;
}

export function isBlockedHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    host === 'metadata'
  ) {
    return true;
  }
  if (net.isIP(host)) {
    return isBlockedIpLiteral(host);
  }
  return false;
}

/**
 * Full anti-SSRF validator applied to the initial URL and EVERY manual redirect hop.
 * Resolves DNS, validates ALL returned records against private/local/metadata ranges,
 * and returns a validated IPv4-preferred IP address to pin on the TCP socket.
 */
export async function validateProxyTargetUrl(
  rawUrl: string
): Promise<ValidatedTarget | InvalidTarget> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return {
      ok: false,
      status: 400,
      reason: 'URL no válida. Debe comenzar por http:// o https://.',
      code: 'INVALID_URL',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      status: 403,
      reason: `Esquema "${parsed.protocol}" bloqueado. Solo se permite http:// o https://.`,
      code: 'SSRF_BLOCKED',
    };
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  if (isBlockedHostname(hostname)) {
    return {
      ok: false,
      status: 403,
      reason: 'Dirección local, privada o de metadatos bloqueada por seguridad (anti-SSRF).',
      code: 'SSRF_BLOCKED',
    };
  }

  const ipVersion = net.isIP(hostname);
  if (ipVersion === 4 || ipVersion === 6) {
    return {
      ok: true,
      url: parsed,
      resolvedIp: hostname,
      family: ipVersion,
    };
  }

  let records: Array<{ address: string; family: number }> = [];
  try {
    records = await dns.lookup(hostname, { all: true, verbatim: false });
  } catch {
    // Fallback to explicit IPv4 resolution if system resolver failed on AAAA
    try {
      const ipv4List = await dns.resolve4(hostname);
      records = ipv4List.map((address) => ({ address, family: 4 }));
    } catch {
      return {
        ok: false,
        status: 502,
        reason: `No se pudo resolver el dominio del servidor IPTV "${hostname}" (error DNS).`,
        code: 'DNS_FAILED',
      };
    }
  }

  if (!records || records.length === 0) {
    return {
      ok: false,
      status: 502,
      reason: `No se pudo resolver el dominio "${hostname}".`,
      code: 'DNS_FAILED',
    };
  }

  for (const rec of records) {
    if (isBlockedIpLiteral(rec.address)) {
      return {
        ok: false,
        status: 403,
        reason: 'El dominio resuelve a una dirección IP local o privada bloqueada por seguridad.',
        code: 'SSRF_BLOCKED',
      };
    }
  }

  // Prefer IPv4 because many IPTV Xtream/nginx panels drop or time out on IPv6
  const ipv4Record = records.find((r) => r.family === 4 || net.isIPv4(r.address));
  const chosen = ipv4Record || records[0];
  const family: 4 | 6 = chosen.family === 6 || net.isIPv6(chosen.address) ? 6 : 4;

  return {
    ok: true,
    url: parsed,
    resolvedIp: chosen.address,
    family,
  };
}

/**
 * Resolves all relative/absolute segment URLs, sub-playlists, and URI="..." attributes
 * inside an HLS `.m3u8` manifest against `baseUrl` and rewrites them through `/api/iptv/stream?url=...`.
 */
export function rewriteHlsManifestForProxy(manifestText: string, baseUrl: string): string {
  const wrapProxyUrl = (rawRef: string): string => {
    const trimmed = rawRef.trim();
    if (!trimmed) return trimmed;
    if (trimmed.startsWith('/api/iptv/stream?')) return trimmed;
    if (/^(data:|blob:|javascript:)/i.test(trimmed)) return trimmed;
    try {
      const resolved = new URL(trimmed, baseUrl).toString();
      if (!/^https?:\/\//i.test(resolved)) return trimmed;
      return `/api/iptv/stream?url=${encodeURIComponent(resolved)}`;
    } catch {
      return trimmed;
    }
  };

  return manifestText
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        return line.replace(/URI="([^"]+)"/gi, (_match, uriVal: string) => {
          return `URI="${wrapProxyUrl(uriVal)}"`;
        });
      }
      return wrapProxyUrl(trimmed);
    })
    .join('\n');
}

function looksLikeHtmlBlockPage(text: string): boolean {
  const head = (text || '').trimStart().slice(0, 800).toLowerCase();
  return (
    head.startsWith('<!doctype html') ||
    head.startsWith('<html') ||
    head.includes('<head>') ||
    head.includes('<title>') ||
    head.includes('cloudflare')
  );
}

/**
 * Builds an alternative Xtream `get.php` URL (`output=m3u8` <-> `output=ts`) when a panel
 * fails on one output format but succeeds on the other.
 */
export function buildXtreamPlaylistVariants(rawUrl: string): string[] {
  const list = [rawUrl];
  try {
    const parsed = new URL(rawUrl);
    const out = parsed.searchParams.get('output');
    if (out && /^ts$/i.test(out)) {
      const alt = new URL(rawUrl);
      alt.searchParams.set('output', 'm3u8');
      list.push(alt.toString());
    }
  } catch {
    // ignore invalid URL
  }
  return list;
}

interface RawHttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  stream: Readable;
  destroy: () => void;
}

/**
 * Native Node.js HTTP/HTTPS request with:
 * - `insecureHTTPParser: true` (handles non-standard Xtream/nginx/Flussonic headers & HTTP/1.0!)
 * - Pinned validated public IP via custom `lookup` (prevents IPv6 stalls AND DNS-rebinding SSRF!)
 * - Automatic TLS SNI (`servername`) for HTTPS with pinned IP
 * - `Connection: close` to prevent stale keep-alive resets on IPTV panels
 * - Clean AbortSignal & timeout support
 */
function performNodeHttpRequest(
  target: ValidatedTarget,
  headers: Record<string, string>,
  signal: AbortSignal,
  connectTimeoutMs: number
): Promise<RawHttpResult> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      const abortErr = new Error('Solicitud cancelada.');
      abortErr.name = 'AbortError';
      reject(abortErr);
      return;
    }

    const isHttps = target.url.protocol === 'https:';
    const port = target.url.port ? Number(target.url.port) : isHttps ? 443 : 80;
    const hostname = target.url.hostname.replace(/^\[|\]$/g, '');
    const hostHeader = target.url.port ? `${target.url.hostname}:${target.url.port}` : target.url.hostname;
    const pathWithQuery = `${target.url.pathname || '/'}${target.url.search || ''}`;

    let settled = false;
    let connectTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanupListeners = () => {
      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
      signal.removeEventListener('abort', onAbort);
    };

    const requestOptions: http.RequestOptions & https.RequestOptions = {
      protocol: target.url.protocol,
      hostname,
      port,
      path: pathWithQuery,
      method: 'GET',
      insecureHTTPParser: true,
      headers: {
        Host: hostHeader,
        Connection: 'close',
        ...headers,
      },
      // Pin the exact validated public IP so there is zero DNS rebinding and zero IPv6 blackhole hang
      lookup: ((
        _h: string,
        optsOrCb: unknown,
        maybeCb?: (err: NodeJS.ErrnoException | null, address: string | Array<{ address: string; family: number }>, family?: number) => void
      ) => {
        const cb = typeof optsOrCb === 'function' ? optsOrCb : maybeCb;
        const wantsAll = typeof optsOrCb === 'object' && optsOrCb !== null && Boolean((optsOrCb as { all?: boolean }).all);
        if (!cb) return;
        if (wantsAll) {
          cb(null, [{ address: target.resolvedIp, family: target.family }]);
        } else {
          cb(null, target.resolvedIp, target.family);
        }
      }) as http.RequestOptions['lookup'],
      ...(isHttps ? { servername: net.isIP(hostname) ? undefined : hostname } : {}),
    };

    const req = (isHttps ? https : http).request(requestOptions, (res) => {
      if (settled) {
        res.destroy();
        return;
      }
      settled = true;
      cleanupListeners();

      // Transparent decompression if upstream sent gzip/deflate/br
      const encoding = String(res.headers['content-encoding'] || '').toLowerCase().trim();
      let decodedStream: Readable = res;
      if (encoding === 'gzip' || encoding === 'x-gzip') {
        const gunzip = zlib.createGunzip();
        res.pipe(gunzip);
        decodedStream = gunzip;
      } else if (encoding === 'deflate') {
        const inflate = zlib.createInflate();
        res.pipe(inflate);
        decodedStream = inflate;
      } else if (encoding === 'br') {
        const brotli = zlib.createBrotliDecompress();
        res.pipe(brotli);
        decodedStream = brotli;
      }

      const destroy = () => {
        try {
          req.destroy();
          res.destroy();
          if (decodedStream !== res) decodedStream.destroy();
        } catch {
          // ignore
        }
      };

      const onPostAbort = () => destroy();
      signal.addEventListener('abort', onPostAbort, { once: true });
      decodedStream.once('close', () => signal.removeEventListener('abort', onPostAbort));
      decodedStream.once('end', () => signal.removeEventListener('abort', onPostAbort));

      resolve({
        status: res.statusCode || 0,
        headers: res.headers,
        stream: decodedStream,
        destroy,
      });
    });

    const onAbort = () => {
      if (!settled) {
        settled = true;
        cleanupListeners();
        req.destroy();
        const abortErr = new Error('Tiempo de espera agotado o conexión cancelada.');
        abortErr.name = 'AbortError';
        reject(abortErr);
      } else {
        req.destroy();
      }
    };

    signal.addEventListener('abort', onAbort, { once: true });

    connectTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanupListeners();
        req.destroy();
        const timeoutErr = new Error(`Tiempo de espera agotado (${Math.round(connectTimeoutMs / 1000)} s) al conectar con ${hostname}.`) as NodeJS.ErrnoException;
        timeoutErr.code = 'ETIMEDOUT';
        reject(timeoutErr);
      }
    }, connectTimeoutMs);

    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        cleanupListeners();
        reject(err);
      }
    });

    req.end();
  });
}

async function requestWithManualRedirects(
  initialUrl: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  connectTimeoutMs: number,
  validateFn: typeof validateProxyTargetUrl = validateProxyTargetUrl
): Promise<
  | { ok: true; response: RawHttpResult; finalUrl: string; redirectCount: number }
  | { ok: false; status: number; reason: string; code?: string; finalUrl: string; redirectCount: number; retryable?: boolean }
> {
  let currentUrl = initialUrl;
  let redirectCount = 0;

  for (let hop = 0; hop <= IPTV_PROXY_MAX_REDIRECTS; hop++) {
    const check = await validateFn(currentUrl);
    if (!check.ok) {
      return {
        ok: false,
        status: check.status,
        reason: check.reason,
        code: check.code,
        finalUrl: currentUrl,
        redirectCount,
        retryable: false,
      };
    }

    let rawRes: RawHttpResult;
    try {
      rawRes = await performNodeHttpRequest(check, headers, signal, connectTimeoutMs);
    } catch (err) {
      const nodeErr = err as NodeJS.ErrnoException;
      const isAbort = nodeErr?.name === 'AbortError' && signal.aborted;
      const errCode = nodeErr?.code || '';
      const detail = formatNetworkErrorSpanish(nodeErr);
      return {
        ok: false,
        status: isAbort || errCode === 'ETIMEDOUT' ? 504 : 502,
        reason: detail,
        code: isAbort ? 'TIMEOUT' : errCode || 'NETWORK_ERROR',
        finalUrl: check.url.toString(),
        redirectCount,
        retryable: !isAbort,
      };
    }

    if (REDIRECT_STATUSES.has(rawRes.status)) {
      const rawLoc = rawRes.headers.location;
      const location = Array.isArray(rawLoc) ? rawLoc[0] : rawLoc;
      rawRes.destroy();
      if (!location) {
        return {
          ok: false,
          status: 502,
          reason: `Redirección HTTP ${rawRes.status} sin cabecera Location.`,
          code: 'BAD_REDIRECT',
          finalUrl: check.url.toString(),
          redirectCount,
          retryable: false,
        };
      }
      if (hop === IPTV_PROXY_MAX_REDIRECTS) {
        return {
          ok: false,
          status: 508,
          reason: `Demasiadas redirecciones al conectar con el servidor IPTV (máximo ${IPTV_PROXY_MAX_REDIRECTS}).`,
          code: 'TOO_MANY_REDIRECTS',
          finalUrl: check.url.toString(),
          redirectCount,
          retryable: false,
        };
      }
      try {
        currentUrl = new URL(location.trim(), check.url).toString();
        redirectCount++;
      } catch {
        return {
          ok: false,
          status: 502,
          reason: 'Redirección con URL inválida.',
          code: 'BAD_REDIRECT',
          finalUrl: check.url.toString(),
          redirectCount,
          retryable: false,
        };
      }
      continue;
    }

    return { ok: true, response: rawRes, finalUrl: check.url.toString(), redirectCount };
  }

  return {
    ok: false,
    status: 508,
    reason: 'Límite de redirecciones alcanzado.',
    code: 'TOO_MANY_REDIRECTS',
    finalUrl: currentUrl,
    redirectCount,
    retryable: false,
  };
}

function readStreamUtf8WithCap(
  stream: Readable,
  declaredLengthHeader: string | string[] | undefined,
  maxBytes: number,
  onDestroy: () => void
): Promise<{ ok: true; text: string } | { ok: false; status: number; reason: string; code?: string }> {
  return new Promise((resolve) => {
    const declaredStr = Array.isArray(declaredLengthHeader) ? declaredLengthHeader[0] : declaredLengthHeader;
    const declaredLen = Number(declaredStr || 0);
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
      onDestroy();
      resolve({
        ok: false,
        status: 413,
        reason: `La lista supera el límite seguro de ${Math.round(maxBytes / (1024 * 1024))} MB.`,
        code: 'SIZE_EXCEEDED',
      });
      return;
    }

    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;

    const finish = (result: { ok: true; text: string } | { ok: false; status: number; reason: string; code?: string }) => {
      if (done) return;
      done = true;
      resolve(result);
    };

    stream.on('data', (chunk: Buffer | string) => {
      if (done) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.byteLength;
      if (total > maxBytes) {
        onDestroy();
        finish({
          ok: false,
          status: 413,
          reason: `La lista IPTV supera el tamaño máximo permitido (${Math.round(maxBytes / (1024 * 1024))} MB).`,
          code: 'SIZE_EXCEEDED',
        });
        return;
      }
      chunks.push(buf);
    });

    stream.on('end', () => {
      finish({ ok: true, text: Buffer.concat(chunks, total).toString('utf-8') });
    });

    stream.on('error', (err) => {
      // Some IPTV panels drop the socket cleanly right after sending the full M3U payload
      if (total > 64) {
        const partial = Buffer.concat(chunks, total).toString('utf-8');
        if (partial.includes('#EXTM3U') && partial.includes('#EXTINF')) {
          finish({ ok: true, text: partial });
          return;
        }
      }
      const nodeErr = err as NodeJS.ErrnoException;
      finish({
        ok: false,
        status: 502,
        reason: formatNetworkErrorSpanish(nodeErr),
        code: nodeErr?.code || 'STREAM_READ_ERROR',
      });
    });
  });
}

function formatNetworkErrorSpanish(err: NodeJS.ErrnoException | undefined): string {
  const code = err?.code || '';
  if (code === 'ECONNRESET' || code === 'EPIPE') {
    return 'El servidor IPTV cerró la conexión bruscamente (ECONNRESET). Suele ocurrir cuando el proveedor bloquea IPs de servidores en la nube.';
  }
  if (code === 'ECONNREFUSED') {
    return 'El servidor IPTV rechazó la conexión en ese puerto (ECONNREFUSED).';
  }
  if (code === 'ETIMEDOUT' || err?.name === 'AbortError') {
    return 'El servidor IPTV no respondió a tiempo (timeout). Es habitual si el proveedor filtra IPs de nube o está saturado.';
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return 'No se pudo resolver el dominio del servidor IPTV (error DNS).';
  }
  if (code === 'CERT_HAS_EXPIRED' || code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' || code === 'DEPTH_ZERO_SELF_SIGNED_CERT') {
    return `Certificado SSL/TLS no válido en el servidor IPTV (${code}).`;
  }
  if (err?.message) {
    return `Error de conexión con el servidor IPTV (${code || 'RED'}): ${err.message}`;
  }
  return 'No se pudo establecer conexión con el servidor IPTV (servidor caído o bloqueo de IP de nube).';
}

function isProxyUpstreamReset(status: number, snippet: string): boolean {
  if (status !== 502) return false;
  const lower = (snippet || '').toLowerCase();
  return (
    lower.includes('upstream request failed') ||
    lower.includes('econnreset') ||
    lower.includes('connection reset')
  );
}

async function probeOriginRootAlive(
  rawUrl: string,
  signal: AbortSignal,
  validateFn: typeof validateProxyTargetUrl
): Promise<boolean> {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.pathname === '/' && !parsed.search) return false;
    const rootUrl = `${parsed.origin}/`;
    const check = await validateFn(rootUrl);
    if (!check.ok) return false;
    const res = await performNodeHttpRequest(
      check,
      {
        'User-Agent': IPTV_ROTATION_USER_AGENTS[0],
        Accept: '*/*',
      },
      signal,
      3_000
    );
    const alive = res.status >= 200 && res.status < 500;
    res.destroy();
    return alive;
  } catch {
    return false;
  }
}

function mapSpanishHttpReason(status: number, bodyPreview = ''): string {
  const snippet = bodyPreview ? ` Respuesta: «${bodyPreview}»` : '';
  if (status === 401) return `Credenciales IPTV inválidas o suscripción caducada (HTTP 401).${snippet}`;
  if (status === 403) return `El proveedor IPTV bloqueó el acceso desde la IP del servidor web o User-Agent (HTTP 403).${snippet}`;
  if (status === 404) return `Lista o canal no encontrado en el servidor IPTV (HTTP 404).${snippet}`;
  if (status === 406) return `El servidor IPTV rechazó las cabeceras de solicitud (HTTP 406).${snippet}`;
  if (status === 429) return `Demasiadas solicitudes al servidor IPTV (HTTP 429). Espera unos segundos y reintenta.${snippet}`;
  if (status === 451) return `Contenido bloqueado por restricciones geográficas o del proveedor (HTTP 451).${snippet}`;
  if (status === 502 || status === 520 || status === 521 || status === 522 || status === 524 || status === 525) {
    return `El servidor IPTV devolvió HTTP ${status} (bloqueo de IP de nube o panel inaccesible desde el proxy).${snippet}`;
  }
  if (status >= 500) return `Error temporal interno del servidor IPTV (HTTP ${status}).${snippet}`;
  return `El servidor IPTV respondió con HTTP ${status}.${snippet}`;
}

function sendProxyJson(res: ExpressResponse, status: number, body: Record<string, unknown>) {
  if (res.writableEnded) return;
  res.status(status);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.end(JSON.stringify(body));
}

export interface CreateIptvProxyOptions {
  /** Test-only hook to override DNS/SSRF validation for localhost mock upstream servers */
  validateTargetFn?: typeof validateProxyTargetUrl;
}

export function createIptvProxyRouter(options: CreateIptvProxyOptions = {}): Router {
  const validateTarget = options.validateTargetFn || validateProxyTargetUrl;
  const router = express.Router();

  router.use((req: Request, res: ExpressResponse, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Track active ffmpeg transcode processes to prevent orphan child processes or provider slot leaks
  const activeTranscodeProcs = new Set<ChildProcess>();

  // 1. GET /api/iptv/health
  router.get('/health', (_req: Request, res: ExpressResponse) => {
    const ffmpegAvailable = isServerFfmpegAvailable();
    sendProxyJson(res, 200, {
      ok: true,
      mode: 'server-proxy',
      ffmpeg: ffmpegAvailable,
      universalTranscode: ffmpegAvailable,
      supportedCodecs: ffmpegAvailable
        ? ['h264', 'hevc', 'vp9', 'av1', 'mpeg2', 'mpeg4', 'ac3', 'eac3', 'dts', 'mp2', 'mp3', 'aac', 'opus', 'flac']
        : ['h264', 'vp9', 'aac', 'mp3', 'opus'],
    });
  });

  // 2. POST /api/iptv/fetch-playlist
  router.post(
    '/fetch-playlist',
    express.json({ limit: '32kb' }),
    async (req: Request, res: ExpressResponse) => {
      const payload = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const rawUrl = typeof payload.url === 'string' ? payload.url.replace(/[\r\n\t]+/g, '').trim() : '';
      const customUa = typeof payload.userAgent === 'string' ? payload.userAgent.trim() : '';

      if (!rawUrl) {
        sendProxyJson(res, 400, {
          error: 'Falta la URL de la lista IPTV.',
          status: 400,
          reason: 'Introduce una URL http:// o https:// válida.',
          code: 'INVALID_URL',
        });
        return;
      }

      const uaList = Array.from(
        new Set([...(customUa ? [customUa] : []), ...IPTV_ROTATION_USER_AGENTS])
      );
      const urlVariants = buildXtreamPlaylistVariants(rawUrl);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), IPTV_PROXY_PLAYLIST_TIMEOUT_MS);
      const onClientClose = () => {
        if (!res.writableEnded) controller.abort();
      };
      req.on('aborted', onClientClose);

      try {
        let lastStatus = 502;
        let lastReason = 'No se pudo conectar con el servidor IPTV.';
        let lastCode = 'UPSTREAM_ERROR';
        let lastFinalUrl = rawUrl;
        let lastRedirectCount = 0;
        let fallbackHtmlCandidate: {
          text: string;
          finalUrl: string;
          ua: string;
          redirectCount: number;
        } | null = null;

        let consecutiveResetCount = 0;

        outerLoop: for (let vIdx = 0; vIdx < urlVariants.length; vIdx++) {
          const targetUrl = urlVariants[vIdx];
          // On fallback variant (`output=m3u8`), test top 2 player UAs quickly
          const maxUasForVariant = vIdx === 0 ? uaList.length : Math.min(2, uaList.length);

          for (let i = 0; i < maxUasForVariant; i++) {
            if (controller.signal.aborted) break outerLoop;
            const ua = uaList[i];
            const attempt = await requestWithManualRedirects(
              targetUrl,
              {
                'User-Agent': ua,
                Accept: '*/*',
                'Accept-Encoding': 'gzip, deflate',
                'Accept-Language': 'es-ES,es;q=0.9,en;q=0.5',
              },
              controller.signal,
              IPTV_PROXY_ATTEMPT_CONNECT_TIMEOUT_MS,
              validateTarget
            );

            if (!attempt.ok) {
              // Hard security or invalid URL errors stop immediately
              if (attempt.retryable === false) {
                sendProxyJson(res, attempt.status, {
                  error: attempt.reason,
                  status: attempt.status,
                  reason: attempt.reason,
                  code: attempt.code,
                  finalUrl: attempt.finalUrl,
                  redirectCount: attempt.redirectCount,
                });
                return;
              }
              lastStatus = attempt.status;
              lastReason = attempt.reason;
              lastCode = attempt.code || 'NETWORK_ERROR';
              lastFinalUrl = attempt.finalUrl;
              lastRedirectCount = attempt.redirectCount;

              if (attempt.code === 'ECONNRESET' || attempt.code === 'EPIPE') {
                consecutiveResetCount++;
                if (consecutiveResetCount >= 2) {
                  const hostAlive = await probeOriginRootAlive(targetUrl, controller.signal, validateTarget);
                  if (hostAlive) {
                    const hostLabel = new URL(targetUrl).hostname;
                    lastStatus = 502;
                    lastCode = 'CLOUD_DATACENTER_BLOCKED';
                    lastReason = `El servidor IPTV (${hostLabel}) está activo, pero corta las conexiones desde servidores en la nube (bloqueo anti-datacenter). En TiviMate funciona porque se conecta con la IP de tu móvil.`;
                    break outerLoop;
                  }
                }
              }
              // Rotate to the next player UA in case the server dropped TCP for this UA
              continue;
            }

            lastFinalUrl = attempt.finalUrl;
            lastRedirectCount = attempt.redirectCount;
            const upstream = attempt.response;

            if (upstream.status >= 200 && upstream.status < 300) {
              const bodyRes = await readStreamUtf8WithCap(
                upstream.stream,
                upstream.headers['content-length'],
                IPTV_PROXY_PLAYLIST_MAX_BYTES,
                upstream.destroy
              );
              if (!bodyRes.ok) {
                if (bodyRes.status === 413) {
                  sendProxyJson(res, bodyRes.status, {
                    error: bodyRes.reason,
                    status: bodyRes.status,
                    reason: bodyRes.reason,
                    code: bodyRes.code,
                    finalUrl: attempt.finalUrl,
                    redirectCount: attempt.redirectCount,
                  });
                  return;
                }
                lastStatus = bodyRes.status;
                lastReason = bodyRes.reason;
                lastCode = bodyRes.code || 'STREAM_READ_ERROR';
                continue;
              }

              // If provider returned an HTML block/Cloudflare page for this UA, try remaining UAs before returning it
              if (looksLikeHtmlBlockPage(bodyRes.text)) {
                fallbackHtmlCandidate = {
                  text: bodyRes.text,
                  finalUrl: attempt.finalUrl,
                  ua,
                  redirectCount: attempt.redirectCount,
                };
                if (i < maxUasForVariant - 1) {
                  continue;
                }
              }

              if (!res.writableEnded) {
                res.status(200);
                res.setHeader('Content-Type', 'text/plain; charset=utf-8');
                res.setHeader('Cache-Control', 'no-store');
                res.setHeader('Access-Control-Allow-Origin', '*');
                res.setHeader(
                  'Access-Control-Expose-Headers',
                  'X-Final-Url, X-User-Agent-Used, X-Redirect-Count'
                );
                res.setHeader('X-Final-Url', attempt.finalUrl);
                res.setHeader('X-User-Agent-Used', ua);
                res.setHeader('X-Redirect-Count', String(attempt.redirectCount));
                res.end(bodyRes.text);
              }
              return;
            }

            // Capture a tiny snippet of non-2xx body (never large) for accurate diagnostics
            let snippet = '';
            try {
              const errBody = await readStreamUtf8WithCap(
                upstream.stream,
                upstream.headers['content-length'],
                4096,
                upstream.destroy
              );
              if (errBody.ok) {
                snippet = errBody.text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
              }
            } catch {
              upstream.destroy();
            }

            lastStatus = upstream.status;
            lastReason = mapSpanishHttpReason(upstream.status, snippet);
            lastCode =
              upstream.status === 403 || upstream.status === 502 || upstream.status === 520 || upstream.status === 522
                ? 'CLOUD_IP_OR_UPSTREAM_REJECT'
                : upstream.status === 401
                ? 'AUTH_INVALID'
                : 'UPSTREAM_HTTP_ERROR';

            // Detect instant nginx `return 444` / ECONNRESET converted to 502 by cloud egress proxy
            if (isProxyUpstreamReset(upstream.status, snippet)) {
              consecutiveResetCount++;
              if (consecutiveResetCount >= 2) {
                const hostAlive = await probeOriginRootAlive(targetUrl, controller.signal, validateTarget);
                if (hostAlive) {
                  const hostLabel = new URL(targetUrl).hostname;
                  lastStatus = 502;
                  lastCode = 'CLOUD_DATACENTER_BLOCKED';
                  lastReason = `El servidor IPTV (${hostLabel}) está activo, pero corta las conexiones desde servidores en la nube (bloqueo anti-datacenter). En TiviMate funciona porque se conecta con la IP de tu móvil.`;
                  break outerLoop;
                }
              }
            } else {
              consecutiveResetCount = 0;
            }

            if (!ROTATION_RETRY_STATUSES.has(upstream.status)) {
              break;
            }
          }
        }

        if (fallbackHtmlCandidate && !res.writableEnded) {
          res.status(200);
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader(
            'Access-Control-Expose-Headers',
            'X-Final-Url, X-User-Agent-Used, X-Redirect-Count'
          );
          res.setHeader('X-Final-Url', fallbackHtmlCandidate.finalUrl);
          res.setHeader('X-User-Agent-Used', fallbackHtmlCandidate.ua);
          res.setHeader('X-Redirect-Count', String(fallbackHtmlCandidate.redirectCount));
          res.end(fallbackHtmlCandidate.text);
          return;
        }

        sendProxyJson(res, lastStatus, {
          error: lastReason,
          status: lastStatus,
          reason: lastReason,
          code: lastCode,
          finalUrl: lastFinalUrl,
          redirectCount: lastRedirectCount,
        });
      } catch (err) {
        const nodeErr = err as NodeJS.ErrnoException;
        const isAbort = nodeErr?.name === 'AbortError';
        const status = isAbort ? 504 : 502;
        const reason = isAbort
          ? 'Tiempo de espera agotado (45 s) al descargar desde el servidor IPTV.'
          : formatNetworkErrorSpanish(nodeErr);
        sendProxyJson(res, status, {
          error: reason,
          status,
          reason,
          code: isAbort ? 'TIMEOUT' : nodeErr?.code || 'NETWORK_ERROR',
          finalUrl: rawUrl,
        });
      } finally {
        clearTimeout(timer);
        req.off('aborted', onClientClose);
      }
    }
  );

  // 3. GET /api/iptv/stream?url=<encodedUrl>
  router.get('/stream', async (req: Request, res: ExpressResponse) => {
    const rawParam = typeof req.query.url === 'string' ? req.query.url : '';
    const targetUrl = rawParam.replace(/[\r\n\t]+/g, '').trim();
    if (!targetUrl) {
      sendProxyJson(res, 400, {
        error: 'Falta el parámetro url.',
        status: 400,
        reason: 'Debes indicar ?url=<encodedUrl>.',
      });
      return;
    }

    const controller = new AbortController();
    const connectTimer = setTimeout(() => {
      if (!res.headersSent) controller.abort();
    }, IPTV_PROXY_STREAM_CONNECT_TIMEOUT_MS);

    const abortUpstream = () => {
      clearTimeout(connectTimer);
      if (!controller.signal.aborted) {
        controller.abort();
      }
    };
    req.on('close', abortUpstream);
    res.on('close', abortUpstream);

    const baseHeaders: Record<string, string> = {
      Accept: '*/*',
    };
    if (typeof req.headers.range === 'string' && req.headers.range.trim()) {
      baseHeaders.Range = req.headers.range.trim();
    }

    try {
      let attempt:
        | { ok: true; response: RawHttpResult; finalUrl: string; redirectCount: number }
        | { ok: false; status: number; reason: string; code?: string; finalUrl: string; redirectCount: number; retryable?: boolean }
        | null = null;

      for (let i = 0; i < 4; i++) {
        const ua = IPTV_ROTATION_USER_AGENTS[i];
        attempt = await requestWithManualRedirects(
          targetUrl,
          { ...baseHeaders, 'User-Agent': ua },
          controller.signal,
          IPTV_PROXY_STREAM_CONNECT_TIMEOUT_MS,
          validateTarget
        );
        if (!attempt.ok) {
          if (attempt.retryable === false || i === 3) {
            clearTimeout(connectTimer);
            sendProxyJson(res, attempt.status, {
              error: attempt.reason,
              status: attempt.status,
              reason: attempt.reason,
              code: attempt.code,
              finalUrl: attempt.finalUrl,
            });
            return;
          }
          continue;
        }
        if ((attempt.response.status >= 200 && attempt.response.status < 300) || attempt.response.status === 206) {
          break;
        }
        if (!ROTATION_RETRY_STATUSES.has(attempt.response.status) || i === 3) {
          break;
        }
        attempt.response.destroy();
      }

      clearTimeout(connectTimer);
      if (!attempt || !attempt.ok) {
        sendProxyJson(res, 502, {
          error: 'No se pudo conectar con el flujo de vídeo IPTV.',
          status: 502,
          reason: 'No se pudo conectar con el flujo de vídeo IPTV.',
        });
        return;
      }

      const upstream = attempt.response;
      if (upstream.status < 200 || (upstream.status >= 300 && upstream.status !== 206)) {
        upstream.destroy();
        const reason = mapSpanishHttpReason(upstream.status);
        sendProxyJson(res, upstream.status, {
          error: reason,
          status: upstream.status,
          reason,
          finalUrl: attempt.finalUrl,
        });
        return;
      }

      const rawContentType = upstream.headers['content-type'];
      const contentType = (Array.isArray(rawContentType) ? rawContentType[0] : rawContentType || '').toLowerCase();
      const finalPath = new URL(attempt.finalUrl).pathname.toLowerCase();
      const looksLikeHlsByMeta =
        finalPath.endsWith('.m3u8') ||
        finalPath.endsWith('.m3u') ||
        contentType.includes('mpegurl') ||
        contentType.includes('x-mpegurl');

      if (looksLikeHlsByMeta) {
        const textRes = await readStreamUtf8WithCap(
          upstream.stream,
          upstream.headers['content-length'],
          IPTV_PROXY_MANIFEST_MAX_BYTES,
          upstream.destroy
        );
        if (!textRes.ok) {
          sendProxyJson(res, textRes.status, {
            error: textRes.reason,
            status: textRes.status,
            reason: textRes.reason,
          });
          return;
        }
        const rewritten = rewriteHlsManifestForProxy(textRes.text, attempt.finalUrl);
        if (!res.writableEnded) {
          res.status(200);
          res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('X-Final-Url', attempt.finalUrl);
          res.end(rewritten);
        }
        return;
      }

      const isAmbiguousType =
        !contentType || contentType.includes('text/plain') || contentType.includes('octet-stream');

      if (isAmbiguousType) {
        // Peek first chunk to check if an extensionless Xtream endpoint returned an HLS `#EXTM3U` manifest
        const firstChunk = await new Promise<Buffer | null>((resolve, reject) => {
          const onData = (chunk: Buffer | string) => {
            upstream.stream.pause();
            upstream.stream.off('end', onEnd);
            upstream.stream.off('error', onErr);
            resolve(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          };
          const onEnd = () => {
            upstream.stream.off('data', onData);
            upstream.stream.off('error', onErr);
            resolve(null);
          };
          const onErr = (err: Error) => {
            upstream.stream.off('data', onData);
            upstream.stream.off('end', onEnd);
            reject(err);
          };
          upstream.stream.once('data', onData);
          upstream.stream.once('end', onEnd);
          upstream.stream.once('error', onErr);
        });

        if (!firstChunk) {
          res.status(upstream.status);
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.end();
          return;
        }

        const headSample = firstChunk.subarray(0, 64).toString('utf-8').trimStart();
        if (headSample.startsWith('#EXTM3U')) {
          const passthrough = new PassThrough();
          passthrough.write(firstChunk);
          upstream.stream.pipe(passthrough);
          upstream.stream.resume();

          const restRes = await readStreamUtf8WithCap(
            passthrough,
            upstream.headers['content-length'],
            IPTV_PROXY_MANIFEST_MAX_BYTES,
            upstream.destroy
          );
          if (!restRes.ok) {
            sendProxyJson(res, restRes.status, {
              error: restRes.reason,
              status: restRes.status,
              reason: restRes.reason,
            });
            return;
          }
          const rewritten = rewriteHlsManifestForProxy(restRes.text, attempt.finalUrl);
          if (!res.writableEnded) {
            res.status(200);
            res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('Access-Control-Allow-Origin', '*');
            res.setHeader('X-Final-Url', attempt.finalUrl);
            res.end(rewritten);
          }
          return;
        }

        // Binary live stream (MPEG-TS / MP4): forward first chunk + zero-buffer pipe
        res.status(upstream.status);
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Type', contentType || 'video/mp2t');
        copyHeaderIfPresent(upstream.headers, res, 'content-length');
        copyHeaderIfPresent(upstream.headers, res, 'content-range');
        copyHeaderIfPresent(upstream.headers, res, 'accept-ranges');

        res.write(firstChunk);
        upstream.stream.on('error', () => {
          if (!res.writableEnded) res.end();
        });
        res.on('close', () => upstream.destroy());
        upstream.stream.pipe(res);
        upstream.stream.resume();
        return;
      }

      // Direct binary pipe for known video/audio content-types
      res.status(upstream.status);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', contentType || 'video/mp2t');
      copyHeaderIfPresent(upstream.headers, res, 'content-length');
      copyHeaderIfPresent(upstream.headers, res, 'content-range');
      copyHeaderIfPresent(upstream.headers, res, 'accept-ranges');

      upstream.stream.on('error', () => {
        if (!res.writableEnded) res.end();
      });
      res.on('close', () => upstream.destroy());
      upstream.stream.pipe(res);
    } catch (err) {
      clearTimeout(connectTimer);
      if (controller.signal.aborted && res.writableEnded) {
        return;
      }
      const nodeErr = err as NodeJS.ErrnoException;
      const reason =
        nodeErr?.name === 'AbortError'
          ? 'Conexión cancelada o tiempo agotado con el stream IPTV.'
          : formatNetworkErrorSpanish(nodeErr);
      sendProxyJson(res, 502, { error: reason, status: 502, reason });
    } finally {
      clearTimeout(connectTimer);
      req.off('close', abortUpstream);
      res.off('close', abortUpstream);
    }
  });

  // 4. GET /api/iptv/transcode — Universal in-app codec engine (FFmpeg)
  // Converts AC3/E-AC3/DTS/MP2/HEVC/H.265/MPEG-2/MKV/AVI/TS streams into browser-universal H.264 + Stereo AAC
  // so every IPTV channel plays inside OmniStream without ever leaving the app.
  router.get('/transcode', async (req: Request, res: ExpressResponse) => {
    const rawUrl =
      typeof req.query.url === 'string' ? req.query.url.replace(/[\r\n\t]+/g, '').trim() : '';
    const rawMode = typeof req.query.mode === 'string' ? req.query.mode.trim().toLowerCase() : 'full';
    const rawContainer =
      typeof req.query.container === 'string' ? req.query.container.trim().toLowerCase() : 'mp4';
    const mode: 'audio' | 'full' = rawMode === 'audio' ? 'audio' : 'full';
    const container: 'mp4' | 'ts' = rawContainer === 'ts' ? 'ts' : 'mp4';

    if (!rawUrl) {
      sendProxyJson(res, 400, { error: 'Falta parámetro url para transcodificación IPTV.' });
      return;
    }

    if (!isServerFfmpegAvailable()) {
      sendProxyJson(res, 503, {
        error: 'Motor universal FFmpeg no disponible en este servidor.',
        code: 'FFMPEG_UNAVAILABLE',
      });
      return;
    }

    const validated = await validateTarget(rawUrl);
    if (!validated.ok) {
      sendProxyJson(res, validated.status, {
        error: validated.reason,
        status: validated.status,
        reason: validated.reason,
        code: validated.code,
      });
      return;
    }

    // Enforce bounded concurrency: release oldest active transcode if limit reached
    if (activeTranscodeProcs.size >= IPTV_TRANSCODE_MAX_CONCURRENT) {
      const oldest = activeTranscodeProcs.values().next().value as ChildProcess | undefined;
      if (oldest) {
        activeTranscodeProcs.delete(oldest);
        try {
          oldest.kill('SIGKILL');
        } catch {
          // ignore cleanup failure
        }
      }
    }

    const ffmpegArgs: string[] = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-user_agent',
      IPTV_ROTATION_USER_AGENTS[0],
      '-reconnect',
      '1',
      '-reconnect_streamed',
      '1',
      '-reconnect_delay_max',
      '3',
      '-rw_timeout',
      '15000000',
      '-fflags',
      '+genpts+discardcorrupt',
      '-analyzeduration',
      '3000000',
      '-probesize',
      '3000000',
      '-i',
      validated.url.toString(),
      '-map',
      '0:v:0?',
      '-map',
      '0:a:0?',
      '-sn',
      '-dn',
    ];

    if (mode === 'audio') {
      ffmpegArgs.push('-c:v', 'copy');
    } else {
      ffmpegArgs.push(
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-tune',
        'zerolatency',
        '-pix_fmt',
        'yuv420p',
        '-profile:v',
        'main',
        '-g',
        '50',
        '-keyint_min',
        '25',
        '-sc_threshold',
        '0',
        '-maxrate',
        '4500k',
        '-bufsize',
        '9000k'
      );
    }

    ffmpegArgs.push(
      '-c:a',
      'aac',
      '-ac',
      '2',
      '-ar',
      '48000',
      '-b:a',
      '160k',
      '-af',
      'aresample=async=1:first_pts=0'
    );

    if (container === 'ts') {
      ffmpegArgs.push('-f', 'mpegts', 'pipe:1');
    } else {
      ffmpegArgs.push(
        '-f',
        'mp4',
        '-movflags',
        'frag_keyframe+empty_moov+default_base_moof+faststart',
        'pipe:1'
      );
    }

    let proc: ChildProcess;
    try {
      proc = spawn('ffmpeg', ffmpegArgs, {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      sendProxyJson(res, 500, { error: 'No se pudo iniciar el motor universal de códecs.' });
      return;
    }

    activeTranscodeProcs.add(proc);
    let headersSent = false;
    let cleanedUp = false;
    let stderrTail = '';

    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      activeTranscodeProcs.delete(proc);
      try {
        if (!proc.killed) {
          proc.kill('SIGKILL');
        }
      } catch {
        // ignore cleanup failure
      }
    };

    const startupTimer = setTimeout(() => {
      if (!headersSent && !res.writableEnded) {
        cleanup();
        sendProxyJson(res, 504, {
          error: 'Tiempo de espera agotado al preparar los códecs del canal.',
        });
      }
    }, 18_000);

    proc.stderr?.on('data', (chunk: Buffer) => {
      if (stderrTail.length < 400) {
        stderrTail += chunk.toString('utf8');
      }
    });

    proc.stdout?.on('data', (chunk: Buffer) => {
      if (!headersSent) {
        headersSent = true;
        clearTimeout(startupTimer);
        if (!res.writableEnded) {
          res.status(200);
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader('Content-Type', container === 'ts' ? 'video/mp2t' : 'video/mp4');
          res.setHeader('X-OmniStream-Codec-Engine', `ffmpeg-${mode}-${container}`);
        }
      }
      if (!res.writableEnded) {
        const ok = res.write(chunk);
        if (!ok && proc.stdout) {
          proc.stdout.pause();
          res.once('drain', () => {
            if (!cleanedUp) proc.stdout?.resume();
          });
        }
      }
    });

    proc.on('error', () => {
      clearTimeout(startupTimer);
      cleanup();
      if (!headersSent && !res.writableEnded) {
        sendProxyJson(res, 502, { error: 'Error interno al ejecutar el motor de códecs.' });
      } else if (!res.writableEnded) {
        res.end();
      }
    });

    proc.on('close', (code) => {
      clearTimeout(startupTimer);
      cleanup();
      if (!headersSent && !res.writableEnded) {
        const detail = stderrTail.trim() ? ' (stream inaccesible o formato dañado)' : '';
        sendProxyJson(res, 502, {
          error: `No se pudo decodificar este canal${detail}.`,
          exitCode: code,
        });
      } else if (!res.writableEnded) {
        res.end();
      }
    });

    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  });

  return router;
}

function copyHeaderIfPresent(
  source: http.IncomingHttpHeaders,
  res: ExpressResponse,
  headerName: string
): void {
  const val = source[headerName];
  if (typeof val === 'string' && val.trim()) {
    res.setHeader(headerName, val);
  } else if (Array.isArray(val) && val[0]) {
    res.setHeader(headerName, val[0]);
  }
}
