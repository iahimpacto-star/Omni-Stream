import {
  deriveRawSyncKeyForTvTransfer,
  generateTvPairingKeyPair,
  importReceivedSyncKeyNonExtractable,
  openSealedPayloadWithTvPrivateKey,
  sealPayloadForTvPublicKey,
  type TvPairingKeyPair,
} from './cryptoService';
import { getSupabaseAnonKey, getSupabaseFunctionsUrl } from './supabaseClient';

export interface TvPairingSessionInit {
  sessionId: string;
  sessionSecret: string;
  code: string;
  expiresAt: string;
  keyPair: TvPairingKeyPair;
  linkUrl: string;
}

export interface TvPairingLookupResult {
  ok: boolean;
  code?: string;
  tvPublicKeyJwk?: JsonWebKey;
  expiresAt?: string;
  error?: string;
}

export interface TvPairingPollResult {
  status: 'pending' | 'approved' | 'consumed' | 'expired' | 'error';
  tokenHash?: string;
  email?: string;
  syncKeyImported?: boolean;
  error?: string;
}

function getPublicBaseAppUrl(): string {
  const configured = (import.meta.env?.VITE_PUBLIC_APP_URL as string | undefined)?.trim();
  if (configured && configured.startsWith('https://')) {
    return configured.replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined' && window.location.origin.startsWith('http')) {
    return window.location.origin.replace(/\/+$/, '');
  }
  return 'https://omnistream.app';
}

async function callEdgeFunction<T>(
  fnName: string,
  body: Record<string, unknown>,
  accessToken?: string
): Promise<{ ok: boolean; status: number; data?: T; error?: string }> {
  const url = getSupabaseFunctionsUrl(fnName);
  if (!url) {
    return { ok: false, status: 0, error: 'Supabase no está configurado.' };
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    apikey: getSupabaseAnonKey(),
  };
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }

  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 12_000);
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    window.clearTimeout(timer);
    const json = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: json?.error || `Error del servidor (HTTP ${res.status}).`,
      };
    }
    return { ok: true, status: res.status, data: json };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : 'Error de red contactando con Supabase Edge Functions.',
    };
  }
}

/**
 * Step 1 (Google TV): Generate ephemeral ECDH P-256 keypair in RAM and initialize a 5-minute pairing session.
 */
export async function initTvPairingSession(): Promise<{ ok: boolean; session?: TvPairingSessionInit; error?: string }> {
  const keyPair = await generateTvPairingKeyPair();
  const res = await callEdgeFunction<{
    session_id: string;
    session_secret: string;
    code: string;
    expires_at: string;
  }>('tv-pair-init', {
    tv_public_key_jwk: keyPair.publicKeyJwk,
  });

  if (!res.ok || !res.data) {
    return { ok: false, error: res.error || 'No se pudo generar el código QR.' };
  }

  const linkUrl = `${getPublicBaseAppUrl()}/link?code=${encodeURIComponent(res.data.code)}`;
  return {
    ok: true,
    session: {
      sessionId: res.data.session_id,
      sessionSecret: res.data.session_secret,
      code: res.data.code,
      expiresAt: res.data.expires_at,
      keyPair,
      linkUrl,
    },
  };
}

/**
 * Step 2 (Google TV): Poll tv-pair-poll every 3s. When approved, decrypt both auth & optional E2EE sync payloads
 * with the ephemeral private key in memory and import any received sync key as non-extractable in IndexedDB.
 */
export async function pollTvPairingSession(session: TvPairingSessionInit): Promise<TvPairingPollResult> {
  const res = await callEdgeFunction<{
    status: 'pending' | 'approved' | 'consumed' | 'expired';
    encrypted_auth_payload?: string | null;
    encrypted_sync_payload?: string | null;
  }>('tv-pair-poll', {
    session_id: session.sessionId,
    session_secret: session.sessionSecret,
  });

  if (!res.ok || !res.data) {
    if (res.status === 404 || res.status === 410 || res.status === 429) {
      return { status: 'expired', error: res.error };
    }
    return { status: 'error', error: res.error };
  }

  if (res.data.status !== 'approved' || !res.data.encrypted_auth_payload) {
    return { status: res.data.status };
  }

  try {
    const authData = await openSealedPayloadWithTvPrivateKey<{
      token_hash: string;
      email: string;
      user_id?: string;
    }>(res.data.encrypted_auth_payload, session.keyPair.privateKey);

    let syncKeyImported = false;
    if (res.data.encrypted_sync_payload) {
      try {
        const syncData = await openSealedPayloadWithTvPrivateKey<{
          rawKeyB64: string;
          saltB64: string;
        }>(res.data.encrypted_sync_payload, session.keyPair.privateKey);
        if (syncData?.rawKeyB64 && syncData?.saltB64) {
          await importReceivedSyncKeyNonExtractable(syncData.rawKeyB64, syncData.saltB64, authData.user_id);
          syncKeyImported = true;
        }
      } catch {
        // Auth still proceeds even if optional sync payload could not be decrypted
      }
    }

    return {
      status: 'approved',
      tokenHash: authData.token_hash,
      email: authData.email,
      syncKeyImported,
    };
  } catch {
    return { status: 'error', error: 'No se pudo descifrar la respuesta de emparejamiento en la TV.' };
  }
}

/**
 * Step 3 (Mobile / Desktop authenticated): Lookup code validity and retrieve TV's ECDH public JWK.
 */
export async function lookupTvPairingCode(
  code: string,
  accessToken: string
): Promise<TvPairingLookupResult> {
  const cleanCode = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleanCode.length !== 6) {
    return { ok: false, error: 'El código debe tener exactamente 6 caracteres.' };
  }

  const res = await callEdgeFunction<{
    ok: boolean;
    code: string;
    tv_public_key_jwk: JsonWebKey;
    expires_at: string;
  }>('tv-pair-approve', { action: 'lookup', code: cleanCode }, accessToken);

  if (!res.ok || !res.data?.tv_public_key_jwk) {
    return { ok: false, error: res.error || 'Código inválido o expirado.' };
  }

  return {
    ok: true,
    code: res.data.code,
    tvPublicKeyJwk: res.data.tv_public_key_jwk,
    expiresAt: res.data.expires_at,
  };
}

/**
 * Step 4 (Mobile / Desktop authenticated): Approve pairing, optionally sealing the E2EE sync key
 * locally with the TV's ECDH public JWK before sending to tv-pair-approve.
 */
export async function approveTvPairingCode(params: {
  code: string;
  accessToken: string;
  tvPublicKeyJwk: JsonWebKey;
  shareSyncKey: boolean;
  masterPassphrase?: string;
  syncSaltB64?: string;
}): Promise<{ ok: boolean; sharedSyncKey?: boolean; error?: string }> {
  let encryptedSyncPayload: string | undefined;

  if (params.shareSyncKey) {
    if (!params.masterPassphrase || !params.syncSaltB64) {
      return {
        ok: false,
        error: 'Introduce tu frase maestra de sincronización para cifrarla y enviarla de forma segura a tu TV.',
      };
    }
    try {
      const rawMaterial = await deriveRawSyncKeyForTvTransfer(params.masterPassphrase, params.syncSaltB64);
      encryptedSyncPayload = await sealPayloadForTvPublicKey(rawMaterial, params.tvPublicKeyJwk);
    } catch {
      return { ok: false, error: 'No se pudo cifrar la clave de sincronización para la TV.' };
    }
  }

  const res = await callEdgeFunction<{ ok: boolean; shared_sync_key?: boolean }>(
    'tv-pair-approve',
    {
      action: 'approve',
      code: params.code.trim().toUpperCase(),
      encrypted_sync_payload: encryptedSyncPayload ?? null,
    },
    params.accessToken
  );

  if (!res.ok) {
    return { ok: false, error: res.error || 'No se pudo aprobar la vinculación de la TV.' };
  }

  return { ok: true, sharedSyncKey: Boolean(res.data?.shared_sync_key) };
}
