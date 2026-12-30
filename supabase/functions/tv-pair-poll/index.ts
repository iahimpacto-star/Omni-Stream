// Supabase Edge Function: tv-pair-poll
// Polled by Google TV every 3 seconds with { session_id, session_secret }.
// Verifies secret hash in constant time, enforces max 5 attempts & 5-min expiration,
// returns encrypted payloads once approved, and immediately marks consumed + wipes payloads.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function buildCorsHeaders(req: Request): Record<string, string> {
  const allowedOrigin = Deno.env.get('ALLOWED_ORIGIN')?.trim();
  const reqOrigin = req.headers.get('origin') || '';
  const origin = allowedOrigin
    ? allowedOrigin.split(',').map((s) => s.trim()).includes(reqOrigin)
      ? reqOrigin
      : allowedOrigin.split(',')[0].trim()
    : reqOrigin || '*';

  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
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

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return bytesToHex(new Uint8Array(digest));
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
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
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse(req, { error: 'Configuración del servidor incompleta.' }, 500);
    }

    const body = await req.json().catch(() => null);
    const sessionId = typeof body?.session_id === 'string' ? body.session_id.trim() : '';
    const sessionSecret = typeof body?.session_secret === 'string' ? body.session_secret.trim() : '';

    if (!UUID_REGEX.test(sessionId) || sessionSecret.length < 32 || sessionSecret.length > 128) {
      return jsonResponse(req, { error: 'Parámetros de sesión inválidos.' }, 400);
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: session, error: findErr } = await supabaseAdmin
      .from('device_pairing_sessions')
      .select(
        'id, status, attempts, session_secret_hash, encrypted_auth_payload, encrypted_sync_payload, expires_at'
      )
      .eq('id', sessionId)
      .maybeSingle();

    if (findErr || !session) {
      return jsonResponse(req, { status: 'expired', error: 'Sesión no encontrada.' }, 404);
    }

    if (session.status === 'consumed' || session.status === 'expired') {
      return jsonResponse(req, { status: session.status });
    }

    if (new Date(session.expires_at).getTime() <= Date.now()) {
      await supabaseAdmin
        .from('device_pairing_sessions')
        .update({
          status: 'expired',
          encrypted_auth_payload: null,
          encrypted_sync_payload: null,
        })
        .eq('id', session.id);
      return jsonResponse(req, { status: 'expired' });
    }

    if (session.attempts >= 5) {
      await supabaseAdmin
        .from('device_pairing_sessions')
        .update({
          status: 'expired',
          encrypted_auth_payload: null,
          encrypted_sync_payload: null,
        })
        .eq('id', session.id);
      return jsonResponse(req, { status: 'expired', error: 'Límite de intentos excedido.' }, 429);
    }

    const candidateHash = await sha256Hex(sessionSecret);
    if (!constantTimeEqualHex(candidateHash, session.session_secret_hash)) {
      const nextAttempts = (session.attempts || 0) + 1;
      await supabaseAdmin
        .from('device_pairing_sessions')
        .update({
          attempts: nextAttempts,
          ...(nextAttempts >= 5
            ? { status: 'expired', encrypted_auth_payload: null, encrypted_sync_payload: null }
            : {}),
        })
        .eq('id', session.id);
      return jsonResponse(req, { error: 'Secreto de sesión inválido.' }, 403);
    }

    if (session.status === 'pending') {
      return jsonResponse(req, {
        status: 'pending',
        expires_at: session.expires_at,
      });
    }

    if (session.status === 'approved' && session.encrypted_auth_payload) {
      const authPayload = session.encrypted_auth_payload;
      const syncPayload = session.encrypted_sync_payload;

      // Consume once and immediately wipe both encrypted payloads from database
      const { data: consumedRow, error: consumeErr } = await supabaseAdmin
        .from('device_pairing_sessions')
        .update({
          status: 'consumed',
          encrypted_auth_payload: null,
          encrypted_sync_payload: null,
        })
        .eq('id', session.id)
        .eq('status', 'approved')
        .select('id')
        .maybeSingle();

      if (consumeErr || !consumedRow) {
        return jsonResponse(req, { status: 'consumed' });
      }

      return jsonResponse(req, {
        status: 'approved',
        encrypted_auth_payload: authPayload,
        encrypted_sync_payload: syncPayload,
      });
    }

    return jsonResponse(req, { status: 'expired' });
  } catch {
    return jsonResponse(req, { error: 'Error interno al consultar emparejamiento.' }, 500);
  }
});
