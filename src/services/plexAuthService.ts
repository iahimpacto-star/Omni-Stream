import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { Browser } from '@capacitor/browser';
import type {
  MediaItem,
  PlexHomeUserSummary,
  SourceConfig,
} from '../types/media';
import {
  detectQualityFromText,
  detectStreamFormat,
  pickPaletteForTitle,
} from '../utils/mediaParsers';
import { detectDetailedQuality } from '../utils/qualityRanker';
import { sanitizeExternalUrl, truncateSafeText } from '../utils/sanitizer';
import { smartFetchJson, smartFetchText } from './httpClient';
import { getSupabaseClient, getSupabaseConfigStatus } from './supabaseClient';

const PLEX_CLIENT_ID_STORAGE_KEY = 'omnistream_plex_client_id_v1';
const PLEX_PRODUCT = 'OmniStream';
const PLEX_VERSION = '1.0.0';

export interface PlexPinSession {
  id: number;
  code: string;
  clientIdentifier: string;
  authUrl: string;
  linkUrl: string;
  expiresAt: string;
}

export interface PlexPinPollResult {
  status: 'pending' | 'authorized' | 'expired' | 'error';
  authToken?: string;
  error?: string;
}

export interface PlexUserInfo {
  id: number;
  uuid: string;
  username: string;
  title: string;
  email: string;
  thumb?: string;
}

export interface PlexConnectionCandidate {
  protocol: 'http' | 'https';
  address: string;
  port: number;
  uri: string;
  local: boolean;
  relay: boolean;
  kind: 'https_direct' | 'https_relay' | 'http_local';
}

export interface DiscoveredPlexServer {
  name: string;
  machineIdentifier: string;
  accessToken: string;
  owned: boolean;
  presence: boolean;
  productVersion?: string;
  connections: PlexConnectionCandidate[];
  bestConnection: PlexConnectionCandidate | null;
}

export interface PlexServerScanResult {
  server: DiscoveredPlexServer;
  sourceConfig: SourceConfig;
  online: boolean;
  movieCount: number;
  seriesCount: number;
  sectionCount: number;
  media: MediaItem[];
  error?: string;
}

function generateUuidV4(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Generates or reuses a persistent device UUID for `X-Plex-Client-Identifier`.
 */
export function getOrCreatePlexClientId(): string {
  if (typeof localStorage === 'undefined') return generateUuidV4();
  try {
    const existing = localStorage.getItem(PLEX_CLIENT_ID_STORAGE_KEY);
    if (existing && existing.length >= 16) return existing;
    const fresh = `omnistream-${generateUuidV4()}`;
    localStorage.setItem(PLEX_CLIENT_ID_STORAGE_KEY, fresh);
    return fresh;
  } catch {
    return `omnistream-${generateUuidV4()}`;
  }
}

export function buildPlexHeaders(clientIdentifier: string, authToken?: string): Record<string, string> {
  const isNative = Capacitor.isNativePlatform();
  const platformName = isNative ? 'Android' : 'Web';
  const deviceName = isNative ? 'OmniStream Android/TV' : 'OmniStream Web';

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Plex-Product': PLEX_PRODUCT,
    'X-Plex-Version': PLEX_VERSION,
    'X-Plex-Client-Identifier': clientIdentifier,
    'X-Plex-Platform': platformName,
    'X-Plex-Device': platformName,
    'X-Plex-Device-Name': deviceName,
  };
  if (authToken) {
    headers['X-Plex-Token'] = authToken;
  }
  return headers;
}

/**
 * Executes an HTTPS call to `https://plex.tv/...`:
 * - Native APK: uses `CapacitorHttp.request()` directly.
 * - Web: attempts direct `fetch()` first; if blocked by CORS, falls back cleanly to our allowlisted
 *   Supabase Edge Function `external-auth-bridge` (never logs or stores credentials).
 */
async function plexTvRequest<T = any>(params: {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
}): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
  const timeoutMs = params.timeoutMs ?? 15_000;

  if (Capacitor.isNativePlatform()) {
    try {
      const res = await CapacitorHttp.request({
        url: params.url,
        method: params.method,
        headers: params.headers,
        data: params.body,
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs,
        responseType: 'json',
      });
      const parsed = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
      return {
        ok: res.status >= 200 && res.status < 300,
        status: res.status,
        data: (parsed ?? null) as T | null,
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        data: null,
        error: err instanceof Error ? err.message : 'Error conectando con plex.tv.',
      };
    }
  }

  // Web: direct fetch first
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const fetchBody =
      params.method === 'POST' && params.body !== undefined
        ? typeof params.body === 'string'
          ? params.body
          : JSON.stringify(params.body)
        : undefined;

    const res = await fetch(params.url, {
      method: params.method,
      headers: params.headers,
      body: fetchBody,
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed: T | null = null;
    try {
      parsed = text ? (JSON.parse(text) as T) : null;
    } catch {
      parsed = null;
    }
    return { ok: res.ok, status: res.status, data: parsed };
  } catch {
    // Fallback via authenticated allowlisted Supabase Edge Function external-auth-bridge
    const cfg = getSupabaseConfigStatus();
    const supabase = getSupabaseClient();
    if (!cfg.configured || !supabase || !cfg.url) {
      return {
        ok: false,
        status: 0,
        data: null,
        error:
          'El navegador bloqueó la petición directa por CORS. Usa el botón oficial "Conectar con tu cuenta de Plex" o inicia sesión con Supabase para habilitar el puente seguro.',
      };
    }

    const { data: sessionData } = await supabase.auth.getSession();
    const jwt = sessionData?.session?.access_token;
    if (!jwt) {
      return {
        ok: false,
        status: 401,
        data: null,
        error: 'Inicia sesión en OmniStream para usar el puente seguro contra CORS o utiliza la APK Android.',
      };
    }

    try {
      const bridgeRes = await fetch(`${cfg.url.replace(/\/+$/, '')}/functions/v1/external-auth-bridge`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${jwt}`,
          ...(cfg.anonKey ? { apikey: cfg.anonKey } : {}),
        },
        body: JSON.stringify({
          targetUrl: params.url,
          method: params.method,
          headers: params.headers,
          body: params.body,
        }),
      });
      const text = await bridgeRes.text();
      let parsed: T | null = null;
      try {
        parsed = text ? (JSON.parse(text) as T) : null;
      } catch {
        parsed = null;
      }
      return { ok: bridgeRes.ok, status: bridgeRes.status, data: parsed };
    } catch (bridgeErr) {
      return {
        ok: false,
        status: 0,
        data: null,
        error: bridgeErr instanceof Error ? bridgeErr.message : 'No se pudo conectar con plex.tv.',
      };
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Step 1 of official Plex OAuth / PIN flow (`POST https://plex.tv/api/v2/pins?strong=true`).
 * Supports email, Google, Apple, Facebook, and 2FA Plex accounts without ever touching passwords.
 */
export async function createPlexPin(strong = true): Promise<{ ok: true; pin: PlexPinSession } | { ok: false; error: string }> {
  const clientIdentifier = getOrCreatePlexClientId();
  const headers = buildPlexHeaders(clientIdentifier);
  const url = `https://plex.tv/api/v2/pins?strong=${strong ? 'true' : 'false'}`;

  const res = await plexTvRequest<{ id?: number; code?: string; expiresAt?: string }>({
    url,
    method: 'POST',
    headers,
  });

  if (!res.ok || !res.data?.id || !res.data?.code) {
    return {
      ok: false,
      error: res.error || `No se pudo iniciar la autorización con Plex (HTTP ${res.status || 'red'}).`,
    };
  }

  const code = String(res.data.code);
  const authParams = new URLSearchParams({
    clientID: clientIdentifier,
    code,
    'context[device][product]': PLEX_PRODUCT,
  });

  return {
    ok: true,
    pin: {
      id: Number(res.data.id),
      code,
      clientIdentifier,
      authUrl: `https://app.plex.tv/auth#?${authParams.toString()}`,
      linkUrl: 'https://plex.tv/link',
      expiresAt: res.data.expiresAt || new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    },
  };
}

/**
 * Opens Plex official auth screen cleanly:
 * - Capacitor Android/TV: opens in-app `@capacitor/browser`
 * - Web: opens a new tab with `noopener,noreferrer`
 */
export async function openPlexAuthWindow(authUrl: string): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    await Browser.open({ url: authUrl, presentationStyle: 'popover' }).catch(() => undefined);
    return;
  }
  if (typeof window !== 'undefined') {
    window.open(authUrl, '_blank', 'noopener,noreferrer');
  }
}

/**
 * Step 2 of official Plex OAuth / PIN flow: polls `GET https://plex.tv/api/v2/pins/{id}?code={code}` every 2s.
 */
export async function pollPlexPin(pin: PlexPinSession): Promise<PlexPinPollResult> {
  const headers = buildPlexHeaders(pin.clientIdentifier);
  const url = `https://plex.tv/api/v2/pins/${pin.id}?code=${encodeURIComponent(pin.code)}`;

  const res = await plexTvRequest<{ authToken?: string | null; expiresIn?: number }>({
    url,
    method: 'GET',
    headers,
    timeoutMs: 10_000,
  });

  if (res.status === 404 || res.status === 410) {
    return { status: 'expired' };
  }
  if (!res.ok || !res.data) {
    return { status: 'error', error: res.error || `Error consultando PIN (HTTP ${res.status}).` };
  }
  if (res.data.authToken && typeof res.data.authToken === 'string') {
    return { status: 'authorized', authToken: res.data.authToken };
  }
  if (typeof res.data.expiresIn === 'number' && res.data.expiresIn <= 0) {
    return { status: 'expired' };
  }
  return { status: 'pending' };
}

/**
 * Optional secondary login for classic Plex accounts (no 2FA / no Google-Apple SSO).
 * Immediately discards password in memory and NEVER stores it anywhere.
 */
export async function signInPlexWithPassword(
  login: string,
  password: string
): Promise<{ ok: true; authToken: string; user: PlexUserInfo } | { ok: false; requiresOAuthPin?: boolean; error: string }> {
  const cleanLogin = login.trim();
  if (!cleanLogin || !password) {
    return { ok: false, error: 'Introduce tu usuario/correo y contraseña de Plex.' };
  }

  const clientIdentifier = getOrCreatePlexClientId();
  const headers = {
    ...buildPlexHeaders(clientIdentifier),
    'Content-Type': 'application/x-www-form-urlencoded',
  };

  const formBody = new URLSearchParams({
    'user[login]': cleanLogin,
    'user[password]': password,
  }).toString();

  const res = await plexTvRequest<{
    user?: {
      id?: number;
      uuid?: string;
      username?: string;
      title?: string;
      email?: string;
      thumb?: string;
      authToken?: string;
      authentication_token?: string;
    };
    error?: string;
    errors?: Array<{ code?: number; message?: string }>;
  }>({
    url: 'https://plex.tv/users/sign_in.json',
    method: 'POST',
    headers,
    body: formBody,
  });

  if (!res.ok) {
    const firstErr = res.data?.errors?.[0];
    const msg = String(firstErr?.message || res.data?.error || res.error || '');
    const is2faOrSso =
      firstErr?.code === 1029 ||
      /two-factor|verification code|2fa|sso|google|apple|facebook/i.test(msg);

    if (is2faOrSso) {
      return {
        ok: false,
        requiresOAuthPin: true,
        error:
          'Tu cuenta de Plex tiene verificación en dos pasos (2FA) o acceso con Google/Apple. Usa el botón principal "Conectar con tu cuenta de Plex" arriba (es más rápido y seguro).',
      };
    }

    return {
      ok: false,
      error:
        res.status === 401
          ? 'Usuario o contraseña de Plex incorrectos (si usas Google/Apple o 2FA, usa el botón principal "Conectar con tu cuenta de Plex").'
          : msg || `No se pudo iniciar sesión en Plex (HTTP ${res.status || 'red'}).`,
    };
  }

  const u = res.data?.user;
  const token = u?.authToken || u?.authentication_token;
  if (!token) {
    return { ok: false, error: 'Plex no devolvió un token de acceso válido.' };
  }

  return {
    ok: true,
    authToken: token,
    user: {
      id: Number(u?.id || 0),
      uuid: String(u?.uuid || ''),
      username: String(u?.username || u?.title || cleanLogin),
      title: String(u?.title || u?.username || cleanLogin),
      email: String(u?.email || cleanLogin),
      thumb: sanitizeExternalUrl(u?.thumb, { allowHttp: false }),
    },
  };
}

/**
 * Fetches authenticated Plex user profile (`GET https://plex.tv/api/v2/user`).
 */
export async function fetchPlexUserAccount(authToken: string): Promise<PlexUserInfo | null> {
  const clientIdentifier = getOrCreatePlexClientId();
  const res = await plexTvRequest<{
    id?: number;
    uuid?: string;
    username?: string;
    title?: string;
    email?: string;
    thumb?: string;
  }>({
    url: 'https://plex.tv/api/v2/user',
    method: 'GET',
    headers: buildPlexHeaders(clientIdentifier, authToken),
  });

  if (!res.ok || !res.data) return null;
  return {
    id: Number(res.data.id || 0),
    uuid: String(res.data.uuid || ''),
    username: String(res.data.username || res.data.title || 'Cuenta Plex'),
    title: String(res.data.title || res.data.username || 'Cuenta Plex'),
    email: String(res.data.email || ''),
    thumb: sanitizeExternalUrl(res.data.thumb, { allowHttp: false }),
  };
}

/**
 * Lists managed Plex Home profiles (`GET https://plex.tv/api/v2/home/users`).
 */
export async function fetchPlexHomeUsers(authToken: string): Promise<PlexHomeUserSummary[]> {
  const clientIdentifier = getOrCreatePlexClientId();
  const res = await plexTvRequest<{ users?: Array<Record<string, any>> }>({
    url: 'https://plex.tv/api/v2/home/users',
    method: 'GET',
    headers: buildPlexHeaders(clientIdentifier, authToken),
  });

  if (!res.ok || !res.data || !Array.isArray(res.data.users)) return [];
  return res.data.users.map((u) => ({
    id: Number(u.id || 0),
    uuid: String(u.uuid || ''),
    title: truncateSafeText(String(u.title || u.username || 'Usuario'), 60),
    username: u.username ? String(u.username) : undefined,
    thumb: sanitizeExternalUrl(u.thumb, { allowHttp: false }),
    protected: Boolean(u.protected),
    admin: Boolean(u.admin),
    restricted: Boolean(u.restricted),
  }));
}

/**
 * Switches to a managed Plex Home profile (`POST https://plex.tv/api/v2/home/users/{uuid}/switch`),
 * supporting optional 4-digit PIN and returning the profile-scoped `authToken`.
 */
export async function switchPlexHomeUser(
  authToken: string,
  userUuid: string,
  pin?: string
): Promise<{ ok: true; authToken: string; title: string } | { ok: false; error: string }> {
  const clientIdentifier = getOrCreatePlexClientId();
  const query = pin && pin.trim() ? `?pin=${encodeURIComponent(pin.trim())}` : '';
  const url = `https://plex.tv/api/v2/home/users/${encodeURIComponent(userUuid)}/switch${query}`;

  const res = await plexTvRequest<{ authToken?: string; title?: string; username?: string; errors?: Array<{ message?: string }> }>({
    url,
    method: 'POST',
    headers: buildPlexHeaders(clientIdentifier, authToken),
  });

  if (!res.ok || !res.data?.authToken) {
    const errMsg = res.data?.errors?.[0]?.message;
    return {
      ok: false,
      error:
        res.status === 401 || res.status === 403
          ? 'PIN de perfil Plex incorrecto.'
          : errMsg || 'No se pudo cambiar de perfil en Plex Home.',
    };
  }

  return {
    ok: true,
    authToken: res.data.authToken,
    title: String(res.data.title || res.data.username || 'Perfil Plex'),
  };
}

/**
 * Pure helper prioritizing Plex server connections strictly in order:
 * 1) Direct HTTPS (`plex.direct`, non-relay, non-local first, then local HTTPS)
 * 2) Relay HTTPS (`relay: true`)
 * 3) Local LAN HTTP (only usable on native APK or HTTP local origin)
 */
export function selectBestPlexConnections(
  rawConnections: Array<{
    protocol?: string;
    address?: string;
    port?: number;
    uri?: string;
    local?: boolean;
    relay?: boolean;
  }>,
  isNativeOrHttpOrigin: boolean
): PlexConnectionCandidate[] {
  const normalized: PlexConnectionCandidate[] = [];

  for (const c of rawConnections || []) {
    const uri = String(c.uri || '').trim().replace(/\/+$/, '');
    if (!uri) continue;
    const protocol: 'http' | 'https' = uri.toLowerCase().startsWith('https://') ? 'https' : 'http';
    const local = Boolean(c.local);
    const relay = Boolean(c.relay);

    if (protocol === 'http' && !isNativeOrHttpOrigin) {
      // Skip LAN HTTP connections when running inside an HTTPS browser (Mixed Content)
      continue;
    }

    const kind: PlexConnectionCandidate['kind'] =
      protocol === 'https' ? (relay ? 'https_relay' : 'https_direct') : 'http_local';

    normalized.push({
      protocol,
      address: String(c.address || ''),
      port: Number(c.port || 32400),
      uri,
      local,
      relay,
      kind,
    });
  }

  const rank = (c: PlexConnectionCandidate): number => {
    // 1. Direct remote HTTPS (plex.direct)
    if (c.kind === 'https_direct' && !c.local) return 1;
    // 2. Direct local HTTPS (plex.direct LAN)
    if (c.kind === 'https_direct' && c.local) return 2;
    // 3. HTTPS Relay
    if (c.kind === 'https_relay') return 3;
    // 4. Local LAN HTTP (native/LAN only)
    return 4;
  };

  return normalized.sort((a, b) => rank(a) - rank(b));
}

/**
 * Discovers ALL Plex Media Servers (owned + shared by friends) via
 * `GET https://plex.tv/api/v2/resources?includeHttps=1&includeRelay=1`.
 * Preserves EACH server's individual `accessToken`!
 */
export async function discoverPlexServers(authToken: string): Promise<{
  ok: boolean;
  servers: DiscoveredPlexServer[];
  error?: string;
}> {
  const clientIdentifier = getOrCreatePlexClientId();
  const res = await plexTvRequest<Array<Record<string, any>>>({
    url: 'https://plex.tv/api/v2/resources?includeHttps=1&includeRelay=1',
    method: 'GET',
    headers: buildPlexHeaders(clientIdentifier, authToken),
  });

  if (!res.ok || !Array.isArray(res.data)) {
    return {
      ok: false,
      servers: [],
      error: res.error || 'No se pudieron descubrir tus servidores Plex.',
    };
  }

  const isNativeOrHttp =
    Capacitor.isNativePlatform() ||
    (typeof window !== 'undefined' && window.location.protocol === 'http:');

  const servers: DiscoveredPlexServer[] = [];
  for (const r of res.data) {
    const provides = String(r.provides || '').toLowerCase();
    if (!provides.includes('server')) continue;

    const serverAccessToken = String(r.accessToken || authToken).trim();
    const connections = selectBestPlexConnections(
      Array.isArray(r.connections) ? r.connections : [],
      isNativeOrHttp
    );

    servers.push({
      name: truncateSafeText(String(r.name || 'Servidor Plex'), 80),
      machineIdentifier: String(r.clientIdentifier || r.machineIdentifier || `plex-${servers.length}`),
      accessToken: serverAccessToken,
      owned: Boolean(r.owned),
      presence: Boolean(r.presence),
      productVersion: r.productVersion ? String(r.productVersion) : undefined,
      connections,
      bestConnection: connections[0] || null,
    });
  }

  // Owned online servers first, then shared online, then offline
  servers.sort((a, b) => {
    if (a.presence !== b.presence) return a.presence ? -1 : 1;
    if (a.owned !== b.owned) return a.owned ? -1 : 1;
    return a.name.localeCompare(b.name, 'es');
  });

  return { ok: true, servers };
}

/**
 * Scans a discovered Plex server's `/library/sections` (movie & show) and `/library/sections/{key}/all`,
 * trying prioritized connections (direct HTTPS -> relay HTTPS -> local HTTP) and extracting IMDb/TMDB Guids + 4K/HDR/DV quality.
 */
export async function scanPlexServerLibrary(
  server: DiscoveredPlexServer,
  onStatus?: (msg: string) => void
): Promise<PlexServerScanResult> {
  const sourceId = `plex-srv-${server.machineIdentifier}`;
  const candidates = server.connections.slice(0, 4);

  let workingConn: PlexConnectionCandidate | null = null;
  let directories: Array<{ key: string; title: string; type: 'movie' | 'show' }> = [];

  for (const conn of candidates) {
    onStatus?.(`Conectando con ${server.name} (${conn.kind === 'https_relay' ? 'Relay HTTPS' : conn.protocol.toUpperCase()})...`);
    const sectionsUrl = `${conn.uri}/library/sections?X-Plex-Token=${encodeURIComponent(server.accessToken)}`;
    const res = await smartFetchText(sectionsUrl, {
      headers: { Accept: 'application/json' },
      timeoutMs: 9_000,
    });

    if (!res.ok || !res.data) continue;

    try {
      const parsedDirs: Array<{ key: string; title: string; type: 'movie' | 'show' }> = [];
      if (res.data.trim().startsWith('{')) {
        const json = JSON.parse(res.data);
        const dirs = json?.MediaContainer?.Directory || [];
        for (const d of dirs) {
          if (d.type === 'movie' || d.type === 'show') {
            parsedDirs.push({
              key: String(d.key),
              title: truncateSafeText(String(d.title || 'Biblioteca'), 100),
              type: d.type,
            });
          }
        }
      } else if (!/<!\s*(DOCTYPE|ENTITY)\b/i.test(res.data)) {
        const dirRegex = /<Directory\s+([^>]+)>/gi;
        let m: RegExpExecArray | null;
        while ((m = dirRegex.exec(res.data)) !== null) {
          const key = m[1].match(/key="([^"]+)"/)?.[1];
          const title = truncateSafeText(m[1].match(/title="([^"]+)"/)?.[1] || 'Biblioteca', 100);
          const type = m[1].match(/type="([^"]+)"/)?.[1];
          if (key && (type === 'movie' || type === 'show')) {
            parsedDirs.push({ key, title, type });
          }
        }
      }
      workingConn = conn;
      directories = parsedDirs;
      break;
    } catch {
      continue;
    }
  }

  if (!workingConn) {
    const offlineConfig: SourceConfig = {
      id: sourceId,
      type: 'plex',
      name: server.name,
      enabled: true,
      createdAt: Date.now(),
      lastSyncedAt: Date.now(),
      serverUrl: server.bestConnection?.uri || '',
      plexToken: server.accessToken,
      plexServerMachineId: server.machineIdentifier,
      plexOwned: server.owned,
      plexOnline: false,
      plexMovieCount: 0,
      plexSeriesCount: 0,
      plexConnectionKind: server.bestConnection?.kind,
      status: 'warning',
      statusMessage: server.presence
        ? 'Servidor detectado pero inaccesible desde este navegador (revisa acceso remoto HTTPS en Plex o usa la APK).'
        : 'Servidor desconectado actualmente.',
    };
    return {
      server,
      sourceConfig: offlineConfig,
      online: false,
      movieCount: 0,
      seriesCount: 0,
      sectionCount: 0,
      media: [],
      error: offlineConfig.statusMessage,
    };
  }

  const base = workingConn.uri;
  const media: MediaItem[] = [];
  let movieCount = 0;
  let seriesCount = 0;

  for (const dir of directories) {
    onStatus?.(`Sincronizando "${dir.title}" en ${server.name}...`);
    // includeGuids=1 guarantees Plex returns imdb:// and tmdb:// external Guids!
    const itemsUrl = `${base}/library/sections/${encodeURIComponent(dir.key)}/all?includeGuids=1&X-Plex-Token=${encodeURIComponent(server.accessToken)}`;
    const itemsRes = await smartFetchJson<{ MediaContainer?: { Metadata?: Array<Record<string, any>> } }>(
      itemsUrl,
      { headers: { Accept: 'application/json' }, timeoutMs: 16_000 }
    );
    if (!itemsRes.ok || !itemsRes.data) continue;

    const entries = itemsRes.data.MediaContainer?.Metadata || [];
    for (const entry of entries) {
      const title = truncateSafeText(String(entry.title || 'Sin título'), 220);
      const palette = pickPaletteForTitle(title);
      const mediaObj = entry?.Media?.[0];
      const partObj = mediaObj?.Part?.[0];
      const partKey = partObj?.key;

      const streamUrl = partKey
        ? `${base}${partKey}?X-Plex-Token=${encodeURIComponent(server.accessToken)}`
        : `${base}/video/:/transcode/universal/start.m3u8?path=${encodeURIComponent(entry.key || '')}&X-Plex-Token=${encodeURIComponent(server.accessToken)}`;

      const resolution = String(mediaObj?.videoResolution || '1080p');
      const videoStream = Array.isArray(partObj?.Stream)
        ? partObj.Stream.find((s: { streamType?: number }) => s.streamType === 1)
        : undefined;

      const hdrFlag = videoStream?.DOVIPresent
        ? 'Dolby Vision'
        : /hdr|bt2020|smpte2084/i.test(`${videoStream?.colorTrc || ''} ${videoStream?.displayTitle || ''}`)
        ? 'HDR'
        : '';

      const qualityHint = `${resolution} ${hdrFlag} ${videoStream?.displayTitle || ''} ${mediaObj?.videoCodec || ''}`;
      const detailedQ = detectDetailedQuality(qualityHint);

      let imdbId: string | undefined;
      let tmdbId: number | undefined;
      const guids: Array<{ id?: string }> = Array.isArray(entry.Guid)
        ? entry.Guid
        : entry.guid
        ? [{ id: String(entry.guid) }]
        : [];
      for (const g of guids) {
        const gid = String(g.id || '');
        const imdbMatch = gid.match(/tt\d{5,}/i);
        if (imdbMatch) imdbId = imdbMatch[0].toLowerCase();
        const tmdbMatch = gid.match(/tmdb:\/\/(\d+)/i);
        if (tmdbMatch) tmdbId = parseInt(tmdbMatch[1], 10);
      }

      const thumb = entry.thumb
        ? sanitizeExternalUrl(`${base}${entry.thumb}?X-Plex-Token=${encodeURIComponent(server.accessToken)}`, {
            allowHttp: workingConn.protocol === 'http',
          })
        : undefined;
      const art = entry.art
        ? sanitizeExternalUrl(`${base}${entry.art}?X-Plex-Token=${encodeURIComponent(server.accessToken)}`, {
            allowHttp: workingConn.protocol === 'http',
          })
        : thumb;

      const kind = dir.type === 'show' ? 'series' : 'movie';
      if (kind === 'movie') movieCount++;
      else seriesCount++;

      const fileSizeBytes = Number(partObj?.size || 0);
      const fileSize =
        fileSizeBytes >= 1024 ** 3
          ? `${(fileSizeBytes / 1024 ** 3).toFixed(1)} GB`
          : fileSizeBytes >= 1024 ** 2
          ? `${Math.round(fileSizeBytes / 1024 ** 2)} MB`
          : undefined;

      media.push({
        id: `plex-${server.machineIdentifier}-${entry.ratingKey || media.length}`,
        imdbId,
        tmdbId,
        kind,
        title,
        originalTitle: entry.originalTitle ? truncateSafeText(String(entry.originalTitle), 220) : undefined,
        year: Number(entry.year) || 2024,
        durationMinutes: entry.duration ? Math.max(1, Math.round(Number(entry.duration) / 60000)) : kind === 'series' ? 45 : 110,
        rating: Number(entry.audienceRating || entry.rating || 7.6),
        popularity: 82,
        genres: Array.isArray(entry.Genre)
          ? entry.Genre.slice(0, 4).map((g: { tag: string }) => truncateSafeText(g.tag, 40))
          : [dir.title],
        synopsis: truncateSafeText(String(entry.summary || `Disponible en tu servidor Plex "${server.name}".`), 1200),
        cast: Array.isArray(entry.Role)
          ? entry.Role.slice(0, 6).map((r: { tag: string }) => truncateSafeText(r.tag, 80))
          : [],
        ageRating: '+12',
        isKidsFriendly: /G|PG|TP/i.test(String(entry.contentRating || '')),
        poster: thumb,
        backdrop: art,
        ambientColor: palette.accent,
        artworkPalette: palette,
        addedAt: (Number(entry.addedAt) || Math.floor(Date.now() / 1000)) * 1000,
        catalogOrigin: 'user',
        sources: [
          {
            id: `plex-src-${server.machineIdentifier}-${entry.ratingKey || media.length}`,
            sourceId,
            sourceType: 'plex',
            serverName: server.name,
            url: streamUrl,
            format: detectStreamFormat(streamUrl),
            quality: detailedQ.quality === 'Desconocida' ? detectQualityFromText(resolution) : detailedQ.quality,
            qualityScore: detailedQ.quality === 'Desconocida' ? undefined : detailedQ.score,
            codec: detailedQ.codec || (mediaObj?.videoCodec ? String(mediaObj.videoCodec).toUpperCase() : undefined),
            fileSize,
            bitrateMbps: mediaObj?.bitrate ? Number((Number(mediaObj.bitrate) / 1000).toFixed(1)) : undefined,
            language: 'ES',
          },
        ],
      });
    }
  }

  const sourceConfig: SourceConfig = {
    id: sourceId,
    type: 'plex',
    name: server.name,
    enabled: true,
    createdAt: Date.now(),
    lastSyncedAt: Date.now(),
    itemCount: media.length,
    serverUrl: workingConn.uri,
    plexToken: server.accessToken,
    plexServerMachineId: server.machineIdentifier,
    plexOwned: server.owned,
    plexOnline: true,
    plexMovieCount: movieCount,
    plexSeriesCount: seriesCount,
    plexConnectionKind: workingConn.kind,
    status: 'ok',
    statusMessage: `${directories.length} bibliotecas · ${movieCount} películas · ${seriesCount} series (${workingConn.kind === 'https_relay' ? 'Relay HTTPS' : workingConn.protocol.toUpperCase()})`,
  };

  return {
    server,
    sourceConfig,
    online: true,
    movieCount,
    seriesCount,
    sectionCount: directories.length,
    media,
  };
}
