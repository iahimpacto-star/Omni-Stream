// Supabase Edge Function: external-auth-bridge
// Strictly allowlisted HTTPS bridge for Plex (https://plex.tv/) and Stremio (https://api.strem.io/)
// when web browsers block CORS. NEVER logs request bodies, headers, tokens, or passwords.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

const ALLOWED_HTTPS_HOSTS = new Set(['plex.tv', 'api.strem.io']);
const ALLOWED_METHODS = new Set(['GET', 'POST']);
const TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024; // 5 MB

const ALLOWED_FORWARD_HEADERS = new Set([
  'accept',
  'content-type',
  'x-plex-product',
  'x-plex-version',
  'x-plex-client-identifier',
  'x-plex-platform',
  'x-plex-device',
  'x-plex-device-name',
  'x-plex-token',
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

function validateAllowlistedTarget(rawUrl: string): { ok: true; url: URL } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: 'URL de destino inválida.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Solo se permiten conexiones HTTPS hacia plex.tv y api.strem.io.' };
  }

  if (parsed.username || parsed.password || parsed.port) {
    return { ok: false, error: 'URL de destino no permitida.' };
  }

  if (!ALLOWED_HTTPS_HOSTS.has(parsed.hostname.toLowerCase())) {
    return { ok: false, error: 'Destino fuera de la lista blanca (solo https://plex.tv y https://api.strem.io).' };
  }

  return { ok: true, url: parsed };
}

function sanitizeForwardHeaders(rawHeaders: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!rawHeaders || typeof rawHeaders !== 'object') return out;
  for (const [k, v] of Object.entries(rawHeaders as Record<string, unknown>)) {
    const lower = k.toLowerCase().trim();
    if (!ALLOWED_FORWARD_HEADERS.has(lower)) continue;
    if (typeof v !== 'string') continue;
    // Prevent CRLF header injection
    out[k] = v.replace(/[\r\n]/g, '').slice(0, 512);
  }
  return out;
}

async function readTextLimited(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return '';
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
        throw new Error('RESPONSE_TOO_LARGE');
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
  return new TextDecoder('utf-8', { fatal: false }).decode(merged);
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: buildCorsHeaders(req) });
  }
  if (req.method !== 'POST') {
    return jsonResponse(req, { error: 'Método no permitido.' }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!supabaseUrl || (!supabaseAnonKey && !serviceRoleKey)) {
      return jsonResponse(req, { error: 'Configuración de servidor incompleta.' }, 500);
    }

    // Require valid authenticated Supabase user JWT
    const authHeader = req.headers.get('authorization') || '';
    const jwt = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
    if (!jwt) {
      return jsonResponse(req, { error: 'Inicia sesión en OmniStream para usar el puente de autenticación.' }, 401);
    }

    const authClient = createClient(supabaseUrl, serviceRoleKey || supabaseAnonKey!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: userData, error: userErr } = await authClient.auth.getUser(jwt);
    if (userErr || !userData?.user) {
      return jsonResponse(req, { error: 'Sesión inválida o expirada.' }, 401);
    }

    const payload = await req.json().catch(() => null);
    if (payload?.healthCheck === true) {
      return jsonResponse(req, { ok: true, function: 'external-auth-bridge', status: 'online' }, 200);
    }
    const targetUrl = typeof payload?.targetUrl === 'string' ? payload.targetUrl : '';
    const method = typeof payload?.method === 'string' ? payload.method.toUpperCase() : 'POST';

    if (!ALLOWED_METHODS.has(method)) {
      return jsonResponse(req, { error: 'Método HTTP no permitido.' }, 400);
    }

    const targetCheck = validateAllowlistedTarget(targetUrl);
    if (!targetCheck.ok) {
      return jsonResponse(req, { error: targetCheck.error }, 403);
    }

    const forwardHeaders = sanitizeForwardHeaders(payload?.headers);
    if (!forwardHeaders['Accept'] && !forwardHeaders['accept']) {
      forwardHeaders['Accept'] = 'application/json';
    }

    let forwardBody: string | undefined;
    if (method === 'POST' && payload?.body !== undefined && payload?.body !== null) {
      if (typeof payload.body === 'string') {
        forwardBody = payload.body;
      } else {
        forwardBody = JSON.stringify(payload.body);
        if (!forwardHeaders['Content-Type'] && !forwardHeaders['content-type']) {
          forwardHeaders['Content-Type'] = 'application/json';
        }
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

    try {
      const upstream = await fetch(targetCheck.url.toString(), {
        method,
        headers: forwardHeaders,
        body: forwardBody,
        redirect: 'error',
        signal: controller.signal,
      });

      const responseText = await readTextLimited(upstream, MAX_RESPONSE_BYTES);
      const upstreamCt = upstream.headers.get('content-type') || 'application/json; charset=utf-8';

      return new Response(responseText, {
        status: upstream.status,
        headers: {
          ...buildCorsHeaders(req),
          'Content-Type': upstreamCt.includes('json') ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return jsonResponse(req, { error: 'Tiempo de espera agotado conectando con el servicio externo.' }, 504);
      }
      if (err instanceof Error && err.message === 'RESPONSE_TOO_LARGE') {
        return jsonResponse(req, { error: 'La respuesta del servicio externo supera el límite permitido.' }, 413);
      }
      return jsonResponse(req, { error: 'No se pudo completar la conexión con el servicio externo.' }, 502);
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return jsonResponse(req, { error: 'Error interno en external-auth-bridge.' }, 500);
  }
});
