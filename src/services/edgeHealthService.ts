import { getSupabaseClient, getSupabaseConfigStatus } from './supabaseClient';

export type EdgeFunctionName = 'm3u-proxy' | 'external-auth-bridge' | 'tv-pair-init';

export type EdgeHealthStatus = 'online' | 'not_deployed' | 'network_error' | 'not_configured';

export interface EdgeFunctionHealthResult {
  name: EdgeFunctionName;
  label: string;
  description: string;
  status: EdgeHealthStatus;
  httpStatus?: number;
  latencyMs?: number;
  detail: string;
}

export interface SupabaseOAuthUrlSummary {
  projectRef: string | null;
  supabaseUrl: string;
  googleAuthorizedRedirectUri: string;
  supabaseSiteUrl: string;
  supabaseWebRedirectUrl: string;
  supabaseAndroidRedirectUrl: string;
}

export const ANDROID_OAUTH_DEEP_LINK = 'com.omnistream.app://auth/callback';

const EDGE_FUNCTION_META: Record<EdgeFunctionName, { label: string; description: string }> = {
  'm3u-proxy': {
    label: 'm3u-proxy',
    description: 'Proxy seguro anti-SSRF para descargar listas IPTV http:// y guías XMLTV en web',
  },
  'external-auth-bridge': {
    label: 'external-auth-bridge',
    description: 'Puente HTTPS exclusivo para conectar Plex y Stremio sin bloqueos CORS',
  },
  'tv-pair-init': {
    label: 'tv-pair-init',
    description: 'Emparejamiento QR / 6 dígitos con Google TV y transferencia cifrada E2EE',
  },
};

/**
 * Pure helper extracting `<project-ref>` from `https://<project-ref>.supabase.co`.
 */
export function extractSupabaseProjectRef(supabaseUrl?: string | null): string | null {
  const clean = (supabaseUrl || '').trim();
  if (!clean) return null;
  try {
    const parsed = new URL(clean);
    const match = parsed.hostname.toLowerCase().match(/^([a-z0-9-]+)\.supabase\.co$/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

/**
 * Pure helper deriving the exact Google Cloud Console and Supabase Redirect URLs
 * from the active `VITE_SUPABASE_URL` and current web origin.
 */
export function deriveSupabaseOAuthUrls(
  supabaseUrl?: string | null,
  webOrigin?: string | null,
  manualProjectRef?: string | null
): SupabaseOAuthUrlSummary {
  const cleanOrigin = (webOrigin || (typeof window !== 'undefined' ? window.location.origin : '') || 'https://tu-omnistream.app')
    .trim()
    .replace(/\/+$/, '');

  const parsedRef = extractSupabaseProjectRef(supabaseUrl) || (manualProjectRef || '').trim().replace(/[^a-z0-9-]/gi, '') || null;
  const resolvedSupabaseBase =
    supabaseUrl && /^https:\/\//i.test(supabaseUrl.trim())
      ? supabaseUrl.trim().replace(/\/+$/, '')
      : parsedRef
      ? `https://${parsedRef}.supabase.co`
      : 'https://<tu-project-ref>.supabase.co';

  return {
    projectRef: parsedRef,
    supabaseUrl: resolvedSupabaseBase,
    googleAuthorizedRedirectUri: `${resolvedSupabaseBase}/auth/v1/callback`,
    supabaseSiteUrl: cleanOrigin,
    supabaseWebRedirectUrl: `${cleanOrigin}/**`,
    supabaseAndroidRedirectUrl: ANDROID_OAUTH_DEEP_LINK,
  };
}

/**
 * Pure status classifier turning HTTP responses from Supabase Edge Functions Gateway
 * into an unambiguous traffic-light health status.
 */
export function classifyEdgeHealthResponse(
  httpStatus: number,
  bodyText = ''
): { status: EdgeHealthStatus; detail: string } {
  const lower = bodyText.toLowerCase();

  if (httpStatus === 200 || httpStatus === 204) {
    return { status: 'online', detail: 'Online y respondiendo correctamente' };
  }
  if (httpStatus === 401) {
    return {
      status: 'online',
      detail: 'Online (verificación JWT activa · requiere sesión iniciada)',
    };
  }
  if (httpStatus === 400 || httpStatus === 405) {
    return {
      status: 'online',
      detail: 'Online y desplegada en Supabase',
    };
  }
  if (httpStatus === 404 || lower.includes('not_found') || lower.includes('function not found')) {
    return {
      status: 'not_deployed',
      detail: 'No desplegada en tu proyecto Supabase (ejecuta el workflow Deploy Supabase)',
    };
  }
  if (httpStatus >= 500 && httpStatus < 600) {
    return {
      status: 'network_error',
      detail: `Error interno de la función en Supabase (HTTP ${httpStatus})`,
    };
  }
  if (httpStatus === 0) {
    return {
      status: 'network_error',
      detail: 'Error de red, CORS o tiempo de espera agotado',
    };
  }

  return {
    status: 'network_error',
    detail: `Respuesta inesperada (HTTP ${httpStatus})`,
  };
}

/**
 * Probes a single Supabase Edge Function (`m3u-proxy`, `external-auth-bridge`, or `tv-pair-init`)
 * with an 8s timeout and returns real latency + traffic-light status.
 */
export async function checkEdgeFunctionHealth(
  fnName: EdgeFunctionName
): Promise<EdgeFunctionHealthResult> {
  const meta = EDGE_FUNCTION_META[fnName];
  const cfg = getSupabaseConfigStatus();
  const supabase = getSupabaseClient();

  if (!cfg.configured || !cfg.url) {
    return {
      name: fnName,
      label: meta.label,
      description: meta.description,
      status: 'not_configured',
      detail: 'Configura VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY para comprobarla',
    };
  }

  let jwt = '';
  if (supabase) {
    try {
      const { data } = await supabase.auth.getSession();
      jwt = data?.session?.access_token || '';
    } catch {
      jwt = '';
    }
  }

  const endpoint = `${cfg.url.replace(/\/+$/, '')}/functions/v1/${fnName}`;
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(cfg.anonKey ? { apikey: cfg.anonKey } : {}),
    };
    if (jwt) {
      headers.Authorization = `Bearer ${jwt}`;
    } else if (cfg.anonKey && fnName === 'tv-pair-init') {
      headers.Authorization = `Bearer ${cfg.anonKey}`;
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ healthCheck: true }),
      signal: controller.signal,
    });

    const elapsed = Math.max(
      1,
      Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt)
    );
    const bodyText = await res.text().catch(() => '');
    const classified = classifyEdgeHealthResponse(res.status, bodyText);

    return {
      name: fnName,
      label: meta.label,
      description: meta.description,
      status: classified.status,
      httpStatus: res.status,
      latencyMs: elapsed,
      detail: classified.detail,
    };
  } catch (err) {
    const elapsed = Math.max(
      1,
      Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt)
    );
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      name: fnName,
      label: meta.label,
      description: meta.description,
      status: 'network_error',
      httpStatus: 0,
      latencyMs: elapsed,
      detail: isAbort
        ? 'Tiempo de espera agotado (8 s) al contactar con Supabase'
        : 'No se pudo conectar (posible función no desplegada o bloqueo CORS/red)',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Checks `m3u-proxy`, `external-auth-bridge`, and `tv-pair-init` in parallel.
 */
export async function checkAllEdgeFunctionsHealth(): Promise<EdgeFunctionHealthResult[]> {
  return Promise.all([
    checkEdgeFunctionHealth('m3u-proxy'),
    checkEdgeFunctionHealth('external-auth-bridge'),
    checkEdgeFunctionHealth('tv-pair-init'),
  ]);
}

/**
 * Performs a live HTTPS reachability check against Supabase Auth settings endpoint (`/auth/v1/settings`).
 */
export async function testSupabaseAuthConnection(): Promise<{
  ok: boolean;
  latencyMs: number;
  googleProviderEnabled?: boolean;
  message: string;
}> {
  const cfg = getSupabaseConfigStatus();
  if (!cfg.configured || !cfg.url || !cfg.anonKey) {
    return {
      ok: false,
      latencyMs: 0,
      message: 'Faltan VITE_SUPABASE_URL y/o VITE_SUPABASE_ANON_KEY en el entorno actual.',
    };
  }

  const endpoint = `${cfg.url.replace(/\/+$/, '')}/auth/v1/settings`;
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);

  try {
    const res = await fetch(endpoint, {
      method: 'GET',
      headers: { apikey: cfg.anonKey },
      signal: controller.signal,
    });
    const latencyMs = Math.max(
      1,
      Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt)
    );

    if (!res.ok) {
      return {
        ok: false,
        latencyMs,
        message: `Supabase respondió con HTTP ${res.status}. Revisa tu URL y clave anon.`,
      };
    }

    const data = (await res.json().catch(() => null)) as {
      external?: { google?: boolean; email?: boolean };
    } | null;
    const googleEnabled = Boolean(data?.external?.google);

    return {
      ok: true,
      latencyMs,
      googleProviderEnabled: googleEnabled,
      message: googleEnabled
        ? `Conexión con Supabase OK (${latencyMs} ms) · Proveedor Google OAuth activado.`
        : `Conexión con Supabase OK (${latencyMs} ms) · Atención: el proveedor Google aparece desactivado en Supabase Authentication -> Providers.`,
    };
  } catch (err) {
    const latencyMs = Math.max(
      1,
      Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt)
    );
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      latencyMs,
      message: isAbort
        ? 'Tiempo de espera agotado al contactar con Supabase Auth.'
        : 'No se pudo conectar con Supabase. Verifica tu conexión y la URL HTTPS.',
    };
  } finally {
    clearTimeout(timer);
  }
}
