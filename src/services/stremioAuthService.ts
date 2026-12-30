import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { MediaItem, SourceConfig, WatchProgress } from '../types/media';
import { pickPaletteForTitle } from '../utils/mediaParsers';
import { sanitizeExternalUrl, truncateSafeText } from '../utils/sanitizer';
import { getSupabaseClient, getSupabaseConfigStatus } from './supabaseClient';

const STREMIO_API_BASE = 'https://api.strem.io/api';

export interface StremioLoginUser {
  id: string;
  email: string;
  fullname?: string;
}

export interface StremioAddonItem {
  id: string;
  name: string;
  transportUrl: string;
  description?: string;
  resources: Array<'catalog' | 'meta' | 'stream'>;
  supportsStream: boolean;
}

export interface StremioLibraryItemRaw {
  _id?: string;
  name?: string;
  type?: string;
  poster?: string;
  year?: string | number;
  removed?: boolean;
  temp?: boolean;
  state?: {
    lastWatched?: string;
    timeOffset?: number;
    duration?: number;
    timesWatched?: number;
    flaggedWatched?: number;
    video_id?: string;
  };
}

export interface StremioLibraryMergePayload {
  watchlistIds: string[];
  watchedMediaIds: string[];
  progress: Record<string, WatchProgress>;
  catalogStubs: MediaItem[];
}

/**
 * Executes a POST call against `https://api.strem.io/api/...`:
 * - Native APK: `CapacitorHttp.request()` directly.
 * - Web: tries direct `fetch()` first; if blocked by CORS, falls back to allowlisted `external-auth-bridge` Edge Function.
 */
async function stremioApiPost<T = any>(
  endpoint: string,
  payload: Record<string, unknown>,
  timeoutMs = 15_000
): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
  const targetUrl = `${STREMIO_API_BASE}/${endpoint.replace(/^\/+/, '')}`;
  const headers = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };

  if (Capacitor.isNativePlatform()) {
    try {
      const res = await CapacitorHttp.request({
        url: targetUrl,
        method: 'POST',
        headers,
        data: payload,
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
        error: err instanceof Error ? err.message : 'Error conectando con api.strem.io.',
      };
    }
  }

  // Web: attempt direct fetch first
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(targetUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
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
    // CORS fallback via allowlisted authenticated Supabase Edge Function `external-auth-bridge`
    const cfg = getSupabaseConfigStatus();
    const supabase = getSupabaseClient();
    if (!cfg.configured || !supabase || !cfg.url) {
      return {
        ok: false,
        status: 0,
        data: null,
        error:
          'El navegador bloqueó el acceso directo a api.strem.io por CORS. Inicia sesión con Supabase para usar el puente seguro, pega tu authKey o utiliza la APK Android.',
      };
    }

    const { data: sessionData } = await supabase.auth.getSession();
    const jwt = sessionData?.session?.access_token;
    if (!jwt) {
      return {
        ok: false,
        status: 401,
        data: null,
        error: 'Inicia sesión en OmniStream para usar el puente seguro contra CORS o pega tu authKey.',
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
          targetUrl,
          method: 'POST',
          headers,
          body: payload,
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
        error: bridgeErr instanceof Error ? bridgeErr.message : 'No se pudo conectar con Stremio.',
      };
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Authenticates with Stremio (`POST https://api.strem.io/api/login`).
 * Returns `authKey` + user summary; callers MUST discard the password immediately and NEVER persist it.
 */
export async function loginStremioAccount(
  email: string,
  password: string
): Promise<{ ok: true; authKey: string; user: StremioLoginUser } | { ok: false; error: string }> {
  const cleanEmail = email.trim();
  if (!cleanEmail || !password) {
    return { ok: false, error: 'Introduce tu correo electrónico y contraseña de Stremio.' };
  }

  const res = await stremioApiPost<{
    result?: {
      authKey?: string;
      user?: { _id?: string; email?: string; fullname?: string };
    };
    error?: { message?: string; code?: number };
  }>('login', {
    type: 'Login',
    email: cleanEmail,
    password,
    facebook: false,
  });

  if (!res.ok || !res.data) {
    return {
      ok: false,
      error: res.error || `Error conectando con Stremio (HTTP ${res.status || 'red'}).`,
    };
  }

  if (res.data.error) {
    return {
      ok: false,
      error:
        res.data.error.message ||
        'Credenciales de Stremio incorrectas. Si creaste tu cuenta con Facebook/Apple o no tienes contraseña, usa la opción alternativa de authKey.',
    };
  }

  const authKey = res.data.result?.authKey?.trim();
  if (!authKey) {
    return {
      ok: false,
      error: 'Stremio no devolvió una clave authKey válida. Comprueba tus credenciales.',
    };
  }

  return {
    ok: true,
    authKey,
    user: {
      id: String(res.data.result?.user?._id || ''),
      email: String(res.data.result?.user?.email || cleanEmail),
      fullname: res.data.result?.user?.fullname ? String(res.data.result.user.fullname) : undefined,
    },
  };
}

/**
 * Classifies Stremio addon manifest resources (`catalog`, `meta`, `stream`).
 */
export function classifyStremioResources(
  resources?: Array<string | { name?: string }>
): Array<'catalog' | 'meta' | 'stream'> {
  const out = new Set<'catalog' | 'meta' | 'stream'>();
  if (!Array.isArray(resources)) return [];
  for (const r of resources) {
    const name = typeof r === 'string' ? r : r?.name;
    if (name === 'catalog' || name === 'meta' || name === 'stream') {
      out.add(name);
    }
  }
  return Array.from(out);
}

/**
 * Downloads ALL addons installed in the user's Stremio account (`addonCollectionGet`).
 */
export async function fetchStremioAddonCollection(authKey: string): Promise<{
  ok: boolean;
  addons: StremioAddonItem[];
  sourceConfigs: SourceConfig[];
  error?: string;
}> {
  const res = await stremioApiPost<{
    result?: {
      addons?: Array<{
        transportUrl?: string;
        manifest?: {
          id?: string;
          name?: string;
          description?: string;
          resources?: Array<string | { name?: string }>;
        };
      }>;
    };
    error?: { message?: string };
  }>('addonCollectionGet', {
    type: 'AddonCollectionGet',
    authKey: authKey.trim(),
    update: true,
  });

  if (!res.ok || !res.data || res.data.error) {
    return {
      ok: false,
      addons: [],
      sourceConfigs: [],
      error: res.data?.error?.message || res.error || 'No se pudo leer tu colección de addons de Stremio.',
    };
  }

  const rawAddons = Array.isArray(res.data.result?.addons) ? res.data.result.addons : [];
  const addons: StremioAddonItem[] = [];
  const sourceConfigs: SourceConfig[] = [];
  const seenUrls = new Set<string>();

  for (let i = 0; i < rawAddons.length; i++) {
    const entry = rawAddons[i];
    const transportUrl = sanitizeExternalUrl(entry.transportUrl, { allowHttp: false });
    if (!transportUrl || seenUrls.has(transportUrl)) continue;
    seenUrls.add(transportUrl);

    const manifest = entry.manifest || {};
    const resources = classifyStremioResources(manifest.resources);
    const supportsStream = resources.includes('stream');
    const name = truncateSafeText(String(manifest.name || `Addon Stremio ${i + 1}`), 80);
    const addonId = String(manifest.id || `addon-${i}`);
    const sourceId = `stremio-acc-${addonId.replace(/[^a-z0-9._-]/gi, '_')}-${i}`;

    addons.push({
      id: sourceId,
      name,
      transportUrl,
      description: manifest.description ? truncateSafeText(String(manifest.description), 160) : undefined,
      resources,
      supportsStream,
    });

    const resourceBadges = resources.length > 0 ? resources.join(' · ') : 'addon';
    sourceConfigs.push({
      id: sourceId,
      type: 'stremio',
      name,
      enabled: true,
      createdAt: Date.now(),
      lastSyncedAt: Date.now(),
      manifestUrl: transportUrl,
      supportsStream,
      stremioResources: resources,
      stremioAddonId: addonId,
      fromStremioAccount: true,
      status: 'ok',
      statusMessage: supportsStream
        ? `Sincronizado desde Stremio (${resourceBadges})`
        : `Catálogo/Metadatos desde Stremio (${resourceBadges})`,
    });
  }

  return { ok: true, addons, sourceConfigs };
}

/**
 * Pure mapper converting Stremio `libraryItem` datastore entries into OmniStream
 * watchlist, watched list, continue watching progress, and minimal catalog stubs.
 */
export function mapStremioLibraryItems(rawItems: StremioLibraryItemRaw[]): StremioLibraryMergePayload {
  const watchlistIds: string[] = [];
  const watchedMediaIds: string[] = [];
  const progress: Record<string, WatchProgress> = {};
  const catalogStubs: MediaItem[] = [];
  const seenIds = new Set<string>();

  for (const raw of rawItems || []) {
    if (raw.removed) continue;
    const rawId = String(raw._id || '').trim();
    if (!rawId) continue;

    const kind = raw.type === 'series' ? 'series' : raw.type === 'movie' ? 'movie' : null;
    if (!kind) continue;

    const imdbMatch = rawId.match(/tt\d{5,}/i);
    const canonicalId = imdbMatch ? imdbMatch[0].toLowerCase() : rawId;
    if (seenIds.has(canonicalId)) continue;
    seenIds.add(canonicalId);

    const title = truncateSafeText(String(raw.name || canonicalId), 200);
    const yearNum = parseInt(String(raw.year || ''), 10) || new Date().getFullYear();
    const palette = pickPaletteForTitle(title);
    const poster = sanitizeExternalUrl(raw.poster, { allowHttp: false });

    // Non-temporary items belong in user's Stremio Library -> Mi Lista
    if (!raw.temp) {
      watchlistIds.push(canonicalId);
    }

    const st = raw.state;
    const durationSec = st?.duration ? Math.round(st.duration / 1000) : 0;
    const offsetSec = st?.timeOffset ? Math.round(st.timeOffset / 1000) : 0;
    const lastWatchedMs = st?.lastWatched ? new Date(st.lastWatched).getTime() : Date.now();
    const isCompleted =
      Boolean(st?.flaggedWatched) ||
      (st?.timesWatched && st.timesWatched > 0 && offsetSec < 60) ||
      (durationSec > 120 && offsetSec / durationSec >= 0.9);

    if (isCompleted) {
      watchedMediaIds.push(canonicalId);
    } else if (offsetSec > 15 && durationSec > 60) {
      progress[canonicalId] = {
        mediaId: canonicalId,
        episodeId: st?.video_id && st.video_id !== rawId ? st.video_id : undefined,
        sourceId: 'stremio-account',
        currentTimeSec: offsetSec,
        durationSec,
        updatedAt: Number.isFinite(lastWatchedMs) ? lastWatchedMs : Date.now(),
        completed: false,
      };
    }

    catalogStubs.push({
      id: canonicalId,
      imdbId: imdbMatch ? imdbMatch[0].toLowerCase() : undefined,
      kind,
      title,
      year: yearNum,
      durationMinutes: durationSec > 0 ? Math.max(1, Math.round(durationSec / 60)) : kind === 'series' ? 45 : 110,
      rating: 0,
      popularity: 60,
      genres: ['Biblioteca Stremio'],
      synopsis: 'Sincronizado desde tu biblioteca de Stremio.',
      cast: [],
      ageRating: '+12',
      isKidsFriendly: false,
      poster,
      backdrop: poster,
      ambientColor: palette.accent,
      artworkPalette: palette,
      addedAt: Number.isFinite(lastWatchedMs) ? lastWatchedMs : Date.now(),
      catalogOrigin: 'cinemeta',
      detailLoaded: false,
      sources: [],
    });
  }

  return { watchlistIds, watchedMediaIds, progress, catalogStubs };
}

/**
 * Fetches user's full Stremio Library (`libraryItem`: Watchlist, Continue Watching, Watched)
 * asynchronously without freezing the UI.
 */
export async function fetchStremioLibraryItems(authKey: string): Promise<{
  ok: boolean;
  merged: StremioLibraryMergePayload;
  totalItems: number;
  error?: string;
}> {
  const res = await stremioApiPost<{
    result?: StremioLibraryItemRaw[];
    error?: { message?: string };
  }>(
    'datastoreGet',
    {
      type: 'DatastoreGet',
      authKey: authKey.trim(),
      collection: 'libraryItem',
      ids: [],
      all: true,
    },
    20_000
  );

  if (!res.ok || !res.data || res.data.error) {
    return {
      ok: false,
      merged: { watchlistIds: [], watchedMediaIds: [], progress: {}, catalogStubs: [] },
      totalItems: 0,
      error: res.data?.error?.message || res.error || 'No se pudo descargar la biblioteca de Stremio.',
    };
  }

  const rawItems = Array.isArray(res.data.result) ? res.data.result : [];
  // Yield a microtask before mapping large libraries so UI animations stay silky
  await new Promise((resolve) => setTimeout(resolve, 0));
  const merged = mapStremioLibraryItems(rawItems);
  return { ok: true, merged, totalItems: merged.catalogStubs.length };
}

/**
 * Logs out from Stremio (`POST https://api.strem.io/api/logout`) so the revoked authKey is invalidated remotely.
 */
export async function logoutStremioAccount(authKey: string): Promise<void> {
  if (!authKey.trim()) return;
  await stremioApiPost('logout', { type: 'Logout', authKey: authKey.trim() }, 8_000).catch(() => undefined);
}
