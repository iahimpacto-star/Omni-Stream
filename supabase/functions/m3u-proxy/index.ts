// Supabase Edge Function: m3u-proxy
// Authenticated, SSRF-hardened fetcher for IPTV M3U/M3U8 playlists and XMLTV EPG guides.
// Strictly rejects private/reserved/metadata IPs, enforces streaming byte caps (25 MB M3U / 50 MB XMLTV),
// validates every redirect hop manually (max 3), and NEVER acts as a live video relay.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

const MAX_M3U_BYTES = 25 * 1024 * 1024; // 25 MB
const MAX_XMLTV_BYTES = 50 * 1024 * 1024; // 50 MB
const FETCH_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 3;
const DEFAULT_USER_AGENT = 'OmniStream/1.0 (IPTV; +https://omnistream.app) VLC/3.0.20';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
]);

function buildCorsHeaders(req: Request): Record<string, string> {
  const allowedOriginEnv = Deno.env.get('ALLOWED_ORIGIN')?.trim();
  const reqOrigin = req.headers.get('origin')?.trim() || '';

  let allowOrigin = '';
  if (allowedOriginEnv) {
    const allowedList = allowedOriginEnv.split(',').map((s) => s.trim()).filter(Boolean);
    allowOrigin = allowedList.includes(reqOrigin) ? reqOrigin : allowedList[0] || '';
  } else if (reqOrigin) {
    allowOrigin = reqOrigin;
  }

  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
  if (allowOrigin) {
    headers['Access-Control-Allow-Origin'] = allowOrigin;
  }
  return headers;
}

function jsonResponse(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...buildCorsHeaders(req),
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function parseIpv4(host: string): number[] | null {
  const clean = host.replace(/^\[|\]$/g, '');
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(clean)) return null;
  const parts = clean.split('.').map((n) => Number(n));
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return parts;
}

function isPrivateOrReservedIpv4(parts: number[]): boolean {
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT / Alibaba metadata
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function isPrivateOrReservedIpv6(rawHost: string): boolean {
  const h = rawHost.replace(/^\[|\]$/g, '').toLowerCase();
  if (!h.includes(':')) return false;

  if (h === '::1' || h === '::' || h === '0:0:0:0:0:0:0:1' || h === '0:0:0:0:0:0:0:0') {
    return true;
  }

  // IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (h.startsWith('::ffff:')) {
    const tail = h.slice(7);
    const v4 = parseIpv4(tail);
    if (v4) return isPrivateOrReservedIpv4(v4);
    const hexParts = tail.split(':');
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        return isPrivateOrReservedIpv4([(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255]);
      }
    }
    return true;
  }

  const firstHextet = h.split(':')[0] || '';
  const firstVal = parseInt(firstHextet, 16);
  if (!Number.isNaN(firstVal)) {
    // fc00::/7 (Unique Local Address: fc00..fdff)
    if ((firstVal & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (Link-Local: fe80..febf)
    if ((firstVal & 0xffc0) === 0xfe80) return true;
    // ff00::/8 (Multicast)
    if ((firstVal & 0xff00) === 0xff00) return true;
  }

  return false;
}

function isBlockedHostSyntax(hostname: string): string | null {
  const lower = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (!lower) return 'Host vacío no permitido.';

  if (
    BLOCKED_HOSTNAMES.has(lower) ||
    lower.endsWith('.local') ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.home.arpa')
  ) {
    return 'No se permiten direcciones locales o internas.';
  }

  // Reject numeric integer / octal / hex IP obfuscations (e.g., 2130706433, 0x7f000001)
  if (/^(0x[0-9a-f]+|\d+)$/i.test(lower)) {
    return 'Formato de dirección IP ofuscada bloqueado por seguridad.';
  }

  const v4 = parseIpv4(lower);
  if (v4) {
    if (isPrivateOrReservedIpv4(v4)) {
      return 'Las direcciones IP privadas, loopback o de metadatos están bloqueadas.';
    }
    return null;
  }

  if (lower.includes(':')) {
    if (isPrivateOrReservedIpv6(lower)) {
      return 'Las direcciones IPv6 privadas o locales están bloqueadas.';
    }
    return null;
  }

  return null;
}

async function validateTargetUrlSafe(rawUrl: string): Promise<{ ok: true; url: URL } | { ok: false; error: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: 'La URL proporcionada no es válida.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Solo se permiten URLs con esquema http:// o https://.' };
  }

  const syntaxErr = isBlockedHostSyntax(parsed.hostname);
  if (syntaxErr) {
    return { ok: false, error: syntaxErr };
  }

  // Resolve DNS records for domain names to block DNS rebinding / internal aliases
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const isLiteralIp = Boolean(parseIpv4(host)) || host.includes(':');
  if (!isLiteralIp) {
    try {
      const [aRecords, aaaaRecords] = await Promise.all([
        Deno.resolveDns(host, 'A').catch(() => [] as string[]),
        Deno.resolveDns(host, 'AAAA').catch(() => [] as string[]),
      ]);

      for (const ip of aRecords) {
        const v4 = parseIpv4(ip);
        if (!v4 || isPrivateOrReservedIpv4(v4)) {
          return { ok: false, error: 'El dominio resuelve a una dirección IP privada o reservada.' };
        }
      }
      for (const ip6 of aaaaRecords) {
        if (isPrivateOrReservedIpv6(ip6)) {
          return { ok: false, error: 'El dominio resuelve a una dirección IPv6 privada o reservada.' };
        }
      }
    } catch {
      // If DNS inspection itself is unsupported in runtime, syntax guard still applies
    }
  }

  return { ok: true, url: parsed };
}

function isDisallowedMediaBinaryContentType(contentType: string, targetUrl: URL): boolean {
  const ct = contentType.toLowerCase();
  const pathLower = targetUrl.pathname.toLowerCase();

  // Explicitly allow M3U, M3U8, XML, GZipped XMLTV, and plain text
  if (
    ct.includes('mpegurl') ||
    ct.includes('text/') ||
    ct.includes('xml') ||
    ct.includes('json') ||
    pathLower.endsWith('.m3u') ||
    pathLower.endsWith('.m3u8') ||
    pathLower.endsWith('.xml') ||
    pathLower.endsWith('.txt')
  ) {
    return false;
  }

  // Block live video/audio stream relaying through the playlist proxy
  if (ct.startsWith('video/') || ct.startsWith('audio/')) {
    return true;
  }
  return false;
}

async function readStreamWithByteLimit(res: Response, maxBytes: number): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const contentLengthHeader = res.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return {
        ok: false,
        error: `El archivo supera el límite máximo permitido de ${Math.round(maxBytes / (1024 * 1024))} MB.`,
      };
    }
  }

  if (!res.body) {
    return { ok: true, text: '' };
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return {
          ok: false,
          error: `La descarga superó el límite de ${Math.round(maxBytes / (1024 * 1024))} MB y se detuvo por seguridad.`,
        };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { ok: true, text: new TextDecoder('utf-8', { fatal: false }).decode(merged) };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: buildCorsHeaders(req) });
  }
  if (req.method !== 'POST') {
    return jsonResponse(req, { error: 'Método no permitido. Usa POST.' }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!supabaseUrl || (!supabaseAnonKey && !serviceRoleKey)) {
      return jsonResponse(req, { error: 'Configuración de Supabase incompleta en el servidor.' }, 500);
    }

    // 1. Mandatory JWT authentication via Supabase Auth
    const authHeader = req.headers.get('authorization') || '';
    const jwt = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
    if (!jwt) {
      return jsonResponse(req, { error: 'Se requiere iniciar sesión para usar el proxy seguro de listas.' }, 401);
    }

    const authClient = createClient(supabaseUrl, serviceRoleKey || supabaseAnonKey!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: userData, error: userErr } = await authClient.auth.getUser(jwt);
    if (userErr || !userData?.user) {
      return jsonResponse(req, { error: 'Sesión inválida o expirada. Vuelve a iniciar sesión.' }, 401);
    }

    // 2. Parse & validate request body
    const body = await req.json().catch(() => null);
    const rawUrl = typeof body?.url === 'string' ? body.url.trim() : '';
    if (body?.healthCheck === true) {
      return jsonResponse(req, { ok: true, function: 'm3u-proxy', status: 'online' }, 200);
    }
    const kind = body?.kind === 'xmltv' ? 'xmltv' : 'm3u';
    const customUa =
      typeof body?.userAgent === 'string' && body.userAgent.trim().length > 0
        ? body.userAgent.trim().slice(0, 180)
        : DEFAULT_USER_AGENT;

    if (!rawUrl || rawUrl.length > 4096) {
      return jsonResponse(req, { error: 'Debes indicar una URL M3U o XMLTV válida.' }, 400);
    }

    const maxBytes = kind === 'xmltv' ? MAX_XMLTV_BYTES : MAX_M3U_BYTES;

    // 3. Follow up to 3 redirects manually with anti-SSRF validation on every single hop
    let currentUrl = rawUrl;
    let finalResponse: Response | null = null;
    let finalParsedUrl: URL | null = null;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    try {
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const validation = await validateTargetUrlSafe(currentUrl);
        if (!validation.ok) {
          return jsonResponse(req, { error: validation.error, code: 'SSRF_BLOCKED' }, 403);
        }
        finalParsedUrl = validation.url;

        const upstream = await fetch(validation.url.toString(), {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            'User-Agent': customUa,
            Accept: 'application/x-mpegURL, application/vnd.apple.mpegurl, application/xml, text/xml, text/plain, */*',
          },
        });

        // Manual redirect handling
        if ([301, 302, 303, 307, 308].includes(upstream.status)) {
          const loc = upstream.headers.get('location');
          await upstream.body?.cancel().catch(() => undefined);
          if (!loc) {
            return jsonResponse(req, { error: 'El proveedor envió una redirección sin destino.', code: 'BAD_REDIRECT' }, 502);
          }
          if (hop === MAX_REDIRECTS) {
            return jsonResponse(req, { error: 'Demasiadas redirecciones al descargar la lista (máx. 3).', code: 'TOO_MANY_REDIRECTS' }, 502);
          }
          try {
            currentUrl = new URL(loc, validation.url).toString();
          } catch {
            return jsonResponse(req, { error: 'URL de redirección inválida.', code: 'BAD_REDIRECT' }, 502);
          }
          continue;
        }

        finalResponse = upstream;
        break;
      }

      if (!finalResponse || !finalParsedUrl) {
        return jsonResponse(req, { error: 'No se recibió respuesta del servidor IPTV.', code: 'NO_RESPONSE' }, 502);
      }

      // Forward real provider HTTP errors (401/403/404/5xx) with diagnostic metadata
      if (!finalResponse.ok) {
        await finalResponse.body?.cancel().catch(() => undefined);
        const status = finalResponse.status;
        const friendly =
          status === 401
            ? 'Credenciales inválidas o suscripción caducada en el proveedor IPTV (HTTP 401).'
            : status === 403
            ? 'El proveedor IPTV rechazó el acceso desde IP de servidor o bloqueo geográfico (HTTP 403).'
            : status === 404
            ? 'Lista no encontrada en el servidor (HTTP 404). Comprueba la URL.'
            : `El servidor IPTV devolvió error HTTP ${status}.`;

        return jsonResponse(
          req,
          {
            error: friendly,
            upstreamStatus: status,
            code: status === 401 ? 'AUTH_INVALID' : status === 403 ? 'CLOUD_IP_BLOCKED' : 'UPSTREAM_ERROR',
          },
          status >= 400 && status < 600 ? status : 502
        );
      }

      const contentType = finalResponse.headers.get('content-type') || '';
      if (isDisallowedMediaBinaryContentType(contentType, finalParsedUrl)) {
        await finalResponse.body?.cancel().catch(() => undefined);
        return jsonResponse(
          req,
          {
            error: 'Este proxy solo descarga listas de texto M3U/M3U8 o guías XMLTV; no retransmite vídeo en directo.',
            code: 'UNSUPPORTED_MEDIA',
          },
          415
        );
      }

      const bodyResult = await readStreamWithByteLimit(finalResponse, maxBytes);
      if (!bodyResult.ok) {
        return jsonResponse(req, { error: bodyResult.error, code: 'SIZE_EXCEEDED' }, 413);
      }

      return new Response(bodyResult.text, {
        status: 200,
        headers: {
          ...buildCorsHeaders(req),
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-OmniStream-Proxy': 'm3u-proxy',
        },
      });
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      if (isAbort) {
        return jsonResponse(
          req,
          {
            error: 'Tiempo de espera agotado (15 s) al conectar con el servidor IPTV.',
            code: 'TIMEOUT',
          },
          504
        );
      }
      return jsonResponse(
        req,
        {
          error: 'El servidor IPTV no respondió o cerró la conexión desde el servidor proxy.',
          code: 'NETWORK_ERROR',
        },
        502
      );
    } finally {
      clearTimeout(timeoutId);
    }
  } catch {
    return jsonResponse(req, { error: 'Error interno al procesar la solicitud en m3u-proxy.' }, 500);
  }
});
