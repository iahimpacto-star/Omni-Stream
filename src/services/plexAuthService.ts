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
import {
  buildPlexAccountScope,
  syncPlexServerFull,
  type PlexJsonFetcher,
  type SyncPlexServerFullResult,
} from './plexCatalogEngine';
import type { PlexServerLibraryPref, PlexServerSyncReport } from '../types/media';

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
  syncResult?: SyncPlexServerFullResult;
  report?: PlexServerSyncReport;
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
    url: 'https://plex.tv/api/v2/resources?includeHttps=1&includeRelay=1&includeIPv6=1',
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
 * Scans ALL selected libraries of a discovered Plex server using full deterministic
 * pagination (X-Plex-Container-Start / X-Plex-Container-Size), real audio stream parsing,
 * multi-Media/Part version preservation, account/home-user scoping, and per-library diagnostics.
 */
export async function scanPlexServerLibrary(
  server: DiscoveredPlexServer,
  onStatus?: (msg: string) => void,
  options?: {
    accountScope?: string;
    existingLibraryPrefs?: PlexServerLibraryPref[];
    pageSize?: number;
  }
): Promise<PlexServerScanResult> {
  const sourceId = `plex-srv-${server.machineIdentifier}`;
  const accountScope = options?.accountScope || buildPlexAccountScope();
  // Try ALL discovered connection candidates (never truncate at 4)
  const candidates = server.connections;

  const clientIdentifier = getOrCreatePlexClientId();
  const basePlexHeaders = buildPlexHeaders(clientIdentifier, server.accessToken);
  let workingConn: PlexConnectionCandidate | null = null;
  let lastStatus = 0;

  for (const conn of candidates) {
    onStatus?.(
      `Conectando con ${server.name} (${conn.kind === 'https_relay' ? 'Relay HTTPS' : conn.protocol.toUpperCase()})...`
    );
    const sectionsUrl = `${conn.uri}/library/sections?X-Plex-Token=${encodeURIComponent(server.accessToken)}`;
    const probe = await smartFetchText(sectionsUrl, {
      headers: basePlexHeaders,
      timeoutMs: 15_000,
    });
    if (probe.status) lastStatus = probe.status;
    if (probe.ok && probe.data) {
      workingConn = conn;
      break;
    }
    if (probe.status === 401 || probe.status === 403) {
      // Explicit permission revocation — stop probing other URLs for this server
      workingConn = conn;
      break;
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
      plexAccountScope: accountScope,
      plexOwned: server.owned,
      plexOnline: false,
      plexMovieCount: 0,
      plexSeriesCount: 0,
      plexConnectionKind: server.bestConnection?.kind,
      plexLibraries: options?.existingLibraryPrefs,
      status: 'warning',
      statusMessage: server.presence
        ? 'Servidor detectado pero inaccesible desde este navegador (se conserva la caché local).'
        : 'Servidor desconectado actualmente (se conserva la caché local).',
    };

    const offlineSyncResult: SyncPlexServerFullResult = {
      report: {
        accountScope,
        serverId: sourceId,
        machineIdentifier: server.machineIdentifier,
        serverName: server.name,
        owned: server.owned,
        connectionType: 'offline',
        reachable: false,
        revoked: false,
        libraries: (options?.existingLibraryPrefs || []).map((p) => ({
          accountScope,
          serverId: sourceId,
          serverName: server.name,
          machineIdentifier: server.machineIdentifier,
          sectionKey: p.sectionKey,
          sectionTitle: p.title,
          sectionType: p.type,
          unit:
            p.type === 'show'
              ? 'series'
              : p.type === 'home_video'
              ? 'vídeos personales'
              : p.type === 'movie'
              ? 'películas'
              : 'no soportado',
          owned: server.owned,
          serverReachable: false,
          selected: p.selected,
          status: 'offline',
          statusDetail: offlineConfig.statusMessage,
          receivedRaw: 0,
          uniqueKeysCount: 0,
          pageDuplicates: 0,
          discarded: [],
          savedCount: 0,
          pendingCount: 0,
          errors: [offlineConfig.statusMessage || 'Servidor sin conexión'],
          receivedKeys: [],
          mappedKeys: [],
          savedKeys: [],
          pagesFetched: 0,
          incomplete: true,
          lastSyncedAt: Date.now(),
        })),
        lastSyncedAt: Date.now(),
        errors: [offlineConfig.statusMessage || `Sin conexión (HTTP ${lastStatus})`],
      },
      updatedLibraryPrefs: options?.existingLibraryPrefs || [],
      committedBySection: {},
      revokedSectionKeys: [],
      unselectedSectionKeys: [],
      serverRevoked: false,
      serverOffline: true,
    };

    return {
      server,
      sourceConfig: offlineConfig,
      online: false,
      movieCount: 0,
      seriesCount: 0,
      sectionCount: 0,
      media: [],
      syncResult: offlineSyncResult,
      report: offlineSyncResult.report,
      error: offlineConfig.statusMessage,
    };
  }

  const plexFetcher: PlexJsonFetcher = async (url, timeoutMs = 45_000) => {
    const reqHeaders: Record<string, string> = { ...basePlexHeaders };
    // Mirror X-Plex-Container-Start / Size as HTTP headers too so PMS proxies honoring headers paginate cleanly
    try {
      const parsed = new URL(url);
      const start = parsed.searchParams.get('X-Plex-Container-Start');
      const size = parsed.searchParams.get('X-Plex-Container-Size');
      if (start !== null) reqHeaders['X-Plex-Container-Start'] = start;
      if (size !== null) reqHeaders['X-Plex-Container-Size'] = size;
    } catch {
      // ignore URL parse error
    }
    const res = await smartFetchJson<unknown>(url, {
      headers: reqHeaders,
      timeoutMs,
    });
    return {
      ok: res.ok,
      status: res.status || (res.ok ? 200 : 0),
      data: res.data,
      error: res.error,
    };
  };

  onStatus?.(`Indexando bibliotecas completas en ${server.name}...`);
  const syncResult = await syncPlexServerFull({
    server: {
      accountScope,
      sourceId,
      serverName: server.name,
      machineIdentifier: server.machineIdentifier,
      serverUrl: workingConn.uri,
      accessToken: server.accessToken,
      owned: server.owned,
      connectionType: workingConn.kind,
      libraryPrefs: options?.existingLibraryPrefs,
    },
    fetcher: plexFetcher,
    pageSize: options?.pageSize ?? 200,
    onProgress: ({ sectionTitle, page, loaded, total }) => {
      const totalLabel = total !== undefined ? ` / ${total.toLocaleString('es-ES')}` : '';
      onStatus?.(
        `${server.name} · «${sectionTitle}»: ${loaded.toLocaleString('es-ES')}${totalLabel} títulos (pág. ${page})...`
      );
    },
  });

  const media: MediaItem[] = [];
  for (const secItems of Object.values(syncResult.committedBySection)) {
    media.push(...secItems);
  }
  if (syncResult.partialBySection) {
    for (const [secKey, partialItems] of Object.entries(syncResult.partialBySection)) {
      if (!syncResult.committedBySection[secKey]) {
        media.push(...partialItems);
      }
    }
  }
  const movieCount = media.filter((m) => m.kind === 'movie').length;
  const seriesCount = media.filter((m) => m.kind === 'series').length;
  const activeSections = syncResult.updatedLibraryPrefs.filter(
    (p) => p.selected && p.type !== 'artist' && p.type !== 'photo' && p.type !== 'other'
  ).length;
  const hasIncomplete = syncResult.report.libraries.some((l) => l.selected && l.incomplete);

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
    plexAccountScope: accountScope,
    plexOwned: server.owned,
    plexOnline: !syncResult.serverOffline && !syncResult.serverRevoked,
    plexMovieCount: movieCount,
    plexSeriesCount: seriesCount,
    plexConnectionKind: workingConn.kind,
    plexLibraries: syncResult.updatedLibraryPrefs,
    status: syncResult.serverRevoked
      ? 'error'
      : hasIncomplete
      ? 'warning'
      : 'ok',
    statusMessage: syncResult.serverRevoked
      ? 'Acceso revocado o sin permisos en este servidor Plex.'
      : hasIncomplete
      ? `${activeSections} bibliotecas · ${movieCount} películas · ${seriesCount} series (importación parcial; se conserva caché previa)`
      : `${activeSections} bibliotecas · ${movieCount} películas · ${seriesCount} series (${workingConn.kind === 'https_relay' ? 'Relay HTTPS' : workingConn.protocol.toUpperCase()})`,
  };

  return {
    server,
    sourceConfig,
    online: !syncResult.serverOffline && !syncResult.serverRevoked,
    movieCount,
    seriesCount,
    sectionCount: activeSections,
    media,
    syncResult,
    report: syncResult.report,
    error: syncResult.report.errors[0],
  };
}
