// Supabase Edge Function: tv-pair-approve
// Handles authenticated mobile/desktop code lookup and approval:
// 1. Verifies caller JWT via Supabase Auth
// 2. Validates pairing code, expiration and attempts (< 5)
// 3. Generates an independent magiclink session for the TV via auth.admin.generateLink
// 4. Encrypts { token_hash, email } using tv_public_key_jwk (ECDH P-256 + HKDF-SHA256 + AES-GCM-256)
// 5. Stores encrypted_auth_payload + optional client-sealed encrypted_sync_payload and marks approved

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

const PAIRING_HKDF_INFO = new TextEncoder().encode('omnistream-tv-pair-v1');
const PAIRING_HKDF_SALT = new TextEncoder().encode('omnistream-ecdh-p256-salt');
const CODE_REGEX = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;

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

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

async function sealPayloadForTvPublicKey(
  payload: Record<string, unknown>,
  tvPublicKeyJwk: JsonWebKey
): Promise<string> {
  const tvPublicKey = await crypto.subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', x: tvPublicKeyJwk.x, y: tvPublicKeyJwk.y },
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const ephemeral = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits']
  );
  const epk = await crypto.subtle.exportKey('jwk', ephemeral.publicKey);
  const sharedBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: tvPublicKey },
    ephemeral.privateKey,
    256
  );

  const hkdfKey = await crypto.subtle.importKey('raw', sharedBits, { name: 'HKDF' }, false, ['deriveKey']);
  const aesKey = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: PAIRING_HKDF_SALT,
      info: PAIRING_HKDF_INFO,
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt']
  );

  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const ctBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, plaintext);

  return JSON.stringify({
    v: 1,
    epk: { kty: epk.kty, crv: epk.crv, x: epk.x, y: epk.y },
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(ctBuf)),
  });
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

    const authHeader = req.headers.get('authorization') || '';
    const jwt = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!jwt) {
      return jsonResponse(req, { error: 'Debes iniciar sesión para vincular una TV.' }, 401);
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: userData, error: userError } = await supabaseAdmin.auth.getUser(jwt);
    if (userError || !userData?.user?.email) {
      return jsonResponse(req, { error: 'Sesión de usuario inválida o expirada.' }, 401);
    }

    const body = await req.json().catch(() => null);
    const rawCode = typeof body?.code === 'string' ? body.code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
    const action = body?.action === 'lookup' ? 'lookup' : 'approve';

    if (!CODE_REGEX.test(rawCode)) {
      return jsonResponse(req, { error: 'El código debe tener 6 caracteres válidos.' }, 400);
    }

    const { data: session, error: findErr } = await supabaseAdmin
      .from('device_pairing_sessions')
      .select('id, code, tv_public_key_jwk, status, attempts, expires_at')
      .eq('code', rawCode)
      .eq('status', 'pending')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (findErr || !session) {
      return jsonResponse(req, { error: 'Código no encontrado, ya utilizado o expirado.' }, 404);
    }

    const now = Date.now();
    if (new Date(session.expires_at).getTime() <= now) {
      await supabaseAdmin
        .from('device_pairing_sessions')
        .update({ status: 'expired', encrypted_auth_payload: null, encrypted_sync_payload: null })
        .eq('id', session.id);
      return jsonResponse(req, { error: 'El código ha expirado. Genera uno nuevo en la TV.' }, 410);
    }

    if (session.attempts >= 5) {
      await supabaseAdmin
        .from('device_pairing_sessions')
        .update({ status: 'expired', encrypted_auth_payload: null, encrypted_sync_payload: null })
        .eq('id', session.id);
      return jsonResponse(req, { error: 'Demasiados intentos en esta sesión. Genera un nuevo código.' }, 429);
    }

    // Step A: Mobile/PC checks code validity and retrieves TV's public JWK to encrypt E2EE key locally
    if (action === 'lookup') {
      return jsonResponse(req, {
        ok: true,
        code: session.code,
        tv_public_key_jwk: session.tv_public_key_jwk,
        expires_at: session.expires_at,
      });
    }

    // Step B: Approve pairing
    let encryptedSyncPayload: string | null = null;
    if (body?.encrypted_sync_payload !== undefined && body?.encrypted_sync_payload !== null) {
      if (typeof body.encrypted_sync_payload !== 'string' || body.encrypted_sync_payload.length > 16_384) {
        return jsonResponse(req, { error: 'Payload cifrado de sincronización inválido.' }, 400);
      }
      // Basic structural validation (must be JSON sealed envelope)
      try {
        const parsedSync = JSON.parse(body.encrypted_sync_payload);
        if (!parsedSync || parsedSync.v !== 1 || !parsedSync.epk || !parsedSync.iv || !parsedSync.ct) {
          return jsonResponse(req, { error: 'Formato del payload cifrado E2EE inválido.' }, 400);
        }
      } catch {
        return jsonResponse(req, { error: 'El payload cifrado E2EE no es JSON válido.' }, 400);
      }
      encryptedSyncPayload = body.encrypted_sync_payload;
    }

    // Generate an independent magiclink session for the TV (does NOT revoke mobile session)
    const { data: linkData, error: linkError } = await supabaseAdmin.auth.admin.generateLink({
      type: 'magiclink',
      email: userData.user.email,
    });

    const tokenHash = linkData?.properties?.hashed_token;
    if (linkError || !tokenHash) {
      return jsonResponse(req, { error: 'No se pudo generar el token de sesión independiente para la TV.' }, 500);
    }

    const encryptedAuthPayload = await sealPayloadForTvPublicKey(
      {
        token_hash: tokenHash,
        email: userData.user.email,
        user_id: userData.user.id,
      },
      session.tv_public_key_jwk as JsonWebKey
    );

    const { data: updated, error: updateErr } = await supabaseAdmin
      .from('device_pairing_sessions')
      .update({
        status: 'approved',
        encrypted_auth_payload: encryptedAuthPayload,
        encrypted_sync_payload: encryptedSyncPayload,
      })
      .eq('id', session.id)
      .eq('status', 'pending')
      .select('id, status')
      .maybeSingle();

    if (updateErr || !updated) {
      return jsonResponse(req, { error: 'La sesión ya fue aprobada o expiró.' }, 409);
    }

    return jsonResponse(req, {
      ok: true,
      status: 'approved',
      shared_sync_key: Boolean(encryptedSyncPayload),
    });
  } catch {
    return jsonResponse(req, { error: 'Error interno al aprobar el emparejamiento.' }, 500);
  }
});
