// Supabase Edge Function: tv-pair-init
// Initiates an ephemeral 5-minute Google TV pairing session using ECDH P-256 public key JWK.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // Excludes 0, O, 1, I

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

function generatePairingCode(length = 6): string {
  const bytes = new Uint8Array(length * 2);
  crypto.getRandomValues(bytes);
  let code = '';
  for (let i = 0; i < bytes.length && code.length < length; i++) {
    const idx = bytes[i] % CODE_ALPHABET.length;
    code += CODE_ALPHABET[idx];
  }
  return code;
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

function isValidP256PublicJwk(jwk: unknown): jwk is JsonWebKey {
  if (!jwk || typeof jwk !== 'object') return false;
  const obj = jwk as Record<string, unknown>;
  return (
    obj.kty === 'EC' &&
    obj.crv === 'P-256' &&
    typeof obj.x === 'string' &&
    obj.x.length >= 32 &&
    obj.x.length <= 128 &&
    typeof obj.y === 'string' &&
    obj.y.length >= 32 &&
    obj.y.length <= 128 &&
    obj.d === undefined // Must never contain private key component
  );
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

    const payload = await req.json().catch(() => null);
    if (payload?.healthCheck === true) {
      return jsonResponse(req, { ok: true, function: 'tv-pair-init', status: 'online' }, 200);
    }
    const tvPublicKeyJwk = payload?.tv_public_key_jwk;

    if (!isValidP256PublicJwk(tvPublicKeyJwk)) {
      return jsonResponse(req, { error: 'Clave pública ECDH P-256 (JWK) inválida.' }, 400);
    }

    // Verify JWK is genuinely importable by Web Crypto
    try {
      await crypto.subtle.importKey(
        'jwk',
        { kty: 'EC', crv: 'P-256', x: tvPublicKeyJwk.x, y: tvPublicKeyJwk.y },
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        []
      );
    } catch {
      return jsonResponse(req, { error: 'La clave pública ECDH no es válida.' }, 400);
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // Opportunistically mark overdue pending sessions as expired so codes are recycled cleanly
    await supabaseAdmin
      .from('device_pairing_sessions')
      .update({ status: 'expired', encrypted_auth_payload: null, encrypted_sync_payload: null })
      .in('status', ['pending', 'approved'])
      .lt('expires_at', new Date().toISOString());

    const secretBytes = new Uint8Array(32);
    crypto.getRandomValues(secretBytes);
    const sessionSecret = bytesToHex(secretBytes);
    const sessionSecretHash = await sha256Hex(sessionSecret);
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();

    const sanitizedJwk = {
      kty: 'EC',
      crv: 'P-256',
      x: tvPublicKeyJwk.x,
      y: tvPublicKeyJwk.y,
    };

    for (let attempt = 0; attempt < 5; attempt++) {
      const code = generatePairingCode(6);
      const { data, error } = await supabaseAdmin
        .from('device_pairing_sessions')
        .insert({
          code,
          session_secret_hash: sessionSecretHash,
          tv_public_key_jwk: sanitizedJwk,
          status: 'pending',
          attempts: 0,
          expires_at: expiresAt,
        })
        .select('id, code, expires_at')
        .single();

      if (!error && data) {
        return jsonResponse(req, {
          session_id: data.id,
          session_secret: sessionSecret,
          code: data.code,
          expires_at: data.expires_at,
        });
      }

      // Retry only on unique code collision (23505)
      if (error?.code !== '23505') {
        return jsonResponse(req, { error: 'No se pudo iniciar la sesión de emparejamiento.' }, 500);
      }
    }

    return jsonResponse(req, { error: 'No se pudo generar un código único. Reintenta.' }, 503);
  } catch {
    return jsonResponse(req, { error: 'Error interno al crear la sesión de emparejamiento.' }, 500);
  }
});
