import { Capacitor } from '@capacitor/core';
import type {
  EpgProgram,
  Episode,
  LiveChannel,
  MediaItem,
  SeasonSummary,
  SourceConfig,
  XtreamSeriesMeta,
} from '../types/media';
import {
  detectQualityFromText,
  detectStreamFormat,
  extractEpgUrlFromM3uHeader,
  normalizeIptvTitle,
  parseM3UContentAsync,
  parseXmltvEpgAsync,
  pickPaletteForTitle,
  yieldToMainThread,
} from '../utils/mediaParsers';
import { detectDetailedQuality } from '../utils/qualityRanker';
import {
  sanitizeExternalUrl,
  truncateSafeText,
  validateM3uPayloadSize,
  validateXmltvPayload,
} from '../utils/sanitizer';
import { buildSafeProxiedUrl, validateUrlForContext } from '../utils/urlPolicy';
import { smartFetchJson, smartFetchText } from './httpClient';
import {
  analyzePlaylistHttpStreams,
  classifyIptvFetchError,
  type IptvFetchDiagnostic,
} from './iptvFetcher';
import {
  fetchIptvText,
  fetchXtreamJsonViaTransport,
  parseXtreamCredentialsFromM3uUrl,
} from './iptvTransport';
import { getSupabaseConfigStatus } from './supabaseClient';
import {
  buildPlexAccountScope,
  syncPlexServerFull,
  type PlexJsonFetcher,
  type SyncPlexServerFullResult,
} from './plexCatalogEngine';
import {
  cleanTmdbKey,
  DEFAULT_LANGUAGE,
  DEFAULT_REGION,
  fetchTmdb,
  resolveLocalizedMedia,
  type TmdbRawResult,
} from './tmdbService';

export function buildProxiedUrl(
  targetUrl: string,
  corsProxyUrl?: string,
  hasCredentials = false
): string {
  const res = buildSafeProxiedUrl(targetUrl, corsProxyUrl, { hasCredentials });
  return res.url;
}

export interface SyncResult {
  ok: boolean;
  message: string;
  media: MediaItem[];
  channels: LiveChannel[];
  epg: EpgProgram[];
  supportsStream?: boolean;
  discoveredEpgUrl?: string;
  resolvedXtream?: {
    server: string;
    username: string;
    password: string;
  };
  diagnostic?: IptvFetchDiagnostic;
  usedProxy?: boolean;
  httpStreamWarning?: {
    httpChannelCount: number;
    httpVodCount: number;
    totalHttpCount: number;
  };
}

/**
 * Builds a lookup map from Xtream Codes category_id -> category_name
 * (returned by `get_live_categories` / `get_vod_categories` / `get_series_categories`).
 */
export function buildXtreamCategoryMap(rows: unknown): Map<string, string> {
  const map = new Map<string, string>();
  if (!Array.isArray(rows)) return map;
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const rec = row as Record<string, unknown>;
    const id = rec.category_id != null ? String(rec.category_id).trim() : '';
    const name = rec.category_name != null ? truncateSafeText(String(rec.category_name).trim(), 80) : '';
    if (id && name) {
      map.set(id, name);
    }
  }
  return map;
}

/**
 * Maps Xtream Codes `action=get_series` rows into MediaItem entries ready for the Series tab.
 * Actual episodes are fetched lazily via `fetchXtreamSeriesEpisodes` (`action=get_series_info`).
 */
export function mapXtreamSeriesRows(
  rows: unknown,
  seriesCatMap: Map<string, string>,
  source: Pick<SourceConfig, 'id' | 'name'>,
  creds: { server: string; username: string; password: string }
): MediaItem[] {
  if (!Array.isArray(rows)) return [];
  const base = creds.server.replace(/\/+$/, '');
  const now = Date.now();
  const result: MediaItem[] = [];

  for (let idx = 0; idx < rows.length; idx++) {
    const s = rows[idx] as Record<string, any> | null;
    if (!s || typeof s !== 'object') continue;
    const seriesId = s.series_id != null ? String(s.series_id).trim() : '';
    if (!seriesId) continue;

    const rawTitle = truncateSafeText(String(s.name || `Serie ${idx + 1}`), 200);
    const norm = normalizeIptvTitle(rawTitle);
    const palette = pickPaletteForTitle(norm.cleanTitle);
    const catId = s.category_id != null ? String(s.category_id).trim() : '';
    const seriesGroup = (catId ? seriesCatMap.get(catId) : undefined) || 'Series IPTV';
    const poster = sanitizeExternalUrl(s.cover, { allowHttp: true });
    const backdropRaw = Array.isArray(s.backdrop_path) ? s.backdrop_path[0] : s.backdrop_path;
    const backdrop = sanitizeExternalUrl(backdropRaw, { allowHttp: true }) || poster;

    const releaseRaw = String(s.releaseDate || s.release_date || s.year || '').trim();
    const yearMatch = releaseRaw.match(/(19|20)\d{2}/);
    const year = norm.year || (yearMatch ? parseInt(yearMatch[0], 10) : 2024);

    const rating5 = Number(s.rating_5based);
    const rating10 = Number(s.rating);
    const rating =
      Number.isFinite(rating5) && rating5 > 0
        ? Math.min(10, Number((rating5 * 2).toFixed(1)))
        : Number.isFinite(rating10) && rating10 > 0
        ? Math.min(10, Number(rating10.toFixed(1)))
        : 7.6;

    const genresList: string[] = [seriesGroup];
    if (typeof s.genre === 'string' && s.genre.trim()) {
      for (const g of s.genre.split(/[,/|]/).map((x) => truncateSafeText(x.trim(), 40)).filter(Boolean)) {
        if (!genresList.includes(g)) genresList.push(g);
        if (genresList.length >= 4) break;
      }
    }

    const castList =
      typeof s.cast === 'string' && s.cast.trim()
        ? s.cast
            .split(',')
            .map((c) => truncateSafeText(c.trim(), 60))
            .filter(Boolean)
            .slice(0, 6)
        : [];

    result.push({
      id: `xt-ser-${source.id}-${seriesId}`,
      kind: 'series',
      title: norm.cleanTitle,
      originalTitle: rawTitle !== norm.cleanTitle ? rawTitle : undefined,
      year,
      releaseDate: /^\d{4}-\d{2}-\d{2}$/.test(releaseRaw) ? releaseRaw : undefined,
      durationMinutes: Number(s.episode_run_time) || 45,
      rating,
      popularity: 76,
      genres: genresList,
      synopsis: truncateSafeText(String(s.plot || `Serie IPTV desde ${source.name}.`), 1200),
      cast: castList,
      director: s.director ? truncateSafeText(String(s.director), 120) : undefined,
      ageRating: /infantil|kids|familia|animaci/i.test(`${rawTitle} ${seriesGroup}`) ? 'TP' : '+12',
      isKidsFriendly: /infantil|kids|familia|animaci/i.test(`${rawTitle} ${seriesGroup}`),
      poster,
      backdrop,
      ambientColor: palette.accent,
      artworkPalette: palette,
      addedAt: (Number(s.last_modified) ? Number(s.last_modified) * 1000 : now) - idx * 100,
      catalogOrigin: 'user',
      language: norm.language,
      codec: norm.codec,
      iptvGroup: seriesGroup,
      xtreamSeriesMeta: {
        sourceId: source.id,
        server: base,
        username: creds.username,
        password: creds.password,
        seriesId,
        playlistName: source.name,
      },
      // Lightweight marker source so Series filter & availability counts recognize this IPTV series
      sources: [
        {
          id: `xt-ser-src-${source.id}-${seriesId}`,
          sourceId: source.id,
          sourceType: 'iptv',
          serverName: source.name,
          url: `xtream-series://${seriesId}`,
          format: 'mp4',
          quality: norm.quality,
          language: norm.language || 'ES',
          codec: norm.codec,
        },
      ],
    });
  }

  return result;
}

/**
 * Time-budgeted asynchronous version of `mapXtreamSeriesRows` that yields back
 * to the main thread every ~14 ms so 20,000+ series rows never freeze the UI.
 */
async function mapXtreamSeriesRowsAsync(
  rows: unknown,
  seriesCatMap: Map<string, string>,
  source: Pick<SourceConfig, 'id' | 'name'>,
  creds: { server: string; username: string; password: string },
  onProgress?: (mapped: number, total: number) => void
): Promise<MediaItem[]> {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const total = rows.length;
  const result: MediaItem[] = [];
  const CHUNK = 500;
  const nowFn = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  let lastReport = 0;

  for (let start = 0; start < total; start += CHUNK) {
    const slice = rows.slice(start, start + CHUNK);
    const mapped = mapXtreamSeriesRows(slice, seriesCatMap, source, creds);
    for (let i = 0; i < mapped.length; i++) {
      result.push(mapped[i]);
    }
    const now = nowFn();
    if (onProgress && now - lastReport >= 140) {
      lastReport = now;
      onProgress(Math.min(total, start + CHUNK), total);
    }
    if (start + CHUNK < total) {
      await yieldToMainThread();
    }
  }
  return result;
}

/**
 * Fetches full seasons & playable episode URLs for an Xtream Codes series on demand
 * (`player_api.php?username=...&password=...&action=get_series_info&series_id=...`).
 */
export async function fetchXtreamSeriesEpisodes(
  meta: XtreamSeriesMeta
): Promise<{
  seasons: SeasonSummary[];
  episodes: Episode[];
  synopsis?: string;
  backdrop?: string;
  cast?: string[];
  director?: string;
} | null> {
  const base = meta.server.replace(/\/+$/, '');
  const infoUrl = `${base}/player_api.php?username=${encodeURIComponent(meta.username)}&password=${encodeURIComponent(meta.password)}&action=get_series_info&series_id=${encodeURIComponent(meta.seriesId)}`;
  const res = await fetchXtreamJsonViaTransport<Record<string, any>>(infoUrl);
  if (!res.ok || !res.data || typeof res.data !== 'object') {
    return null;
  }

  const info = (res.data.info && typeof res.data.info === 'object' ? res.data.info : {}) as Record<string, any>;
  const seasonsRaw = Array.isArray(res.data.seasons) ? res.data.seasons : [];
  const episodesDict = res.data.episodes;

  const episodes: Episode[] = [];
  const seasonCountMap = new Map<number, number>();

  const pushEpisodeRow = (ep: Record<string, any>, fallbackSeason: number, idx: number) => {
    const epId = ep.id != null ? String(ep.id).trim() : '';
    if (!epId) return;
    const seasonNum = Number(ep.season) || fallbackSeason || 1;
    const epNum = Number(ep.episode_num) || idx + 1;
    const ext = String(ep.container_extension || 'mp4').replace(/[^a-z0-9]/gi, '') || 'mp4';
    const rawTitle = truncateSafeText(String(ep.title || `Episodio ${epNum}`), 200);
    const norm = normalizeIptvTitle(rawTitle);
    const epInfo = (ep.info && typeof ep.info === 'object' ? ep.info : {}) as Record<string, any>;
    const streamUrl = `${base}/series/${encodeURIComponent(meta.username)}/${encodeURIComponent(meta.password)}/${epId}.${ext}`;
    const thumb = sanitizeExternalUrl(epInfo.movie_image || epInfo.cover_big || ep.cover, { allowHttp: true });
    const durationMin = epInfo.duration_secs
      ? Math.max(1, Math.round(Number(epInfo.duration_secs) / 60))
      : 45;

    seasonCountMap.set(seasonNum, (seasonCountMap.get(seasonNum) || 0) + 1);
    episodes.push({
      id: `xt-ep-${meta.sourceId}-${meta.seriesId}-${epId}`,
      seasonNumber: seasonNum,
      seasonName: `Temporada ${seasonNum}`,
      episodeNumber: epNum,
      title: norm.cleanTitle || `Episodio ${epNum}`,
      synopsis: truncateSafeText(String(epInfo.plot || `Temporada ${seasonNum}, Episodio ${epNum} desde ${meta.playlistName}.`), 800),
      durationMinutes: durationMin,
      releaseDate: typeof epInfo.releasedate === 'string' ? epInfo.releasedate : undefined,
      thumbnail: thumb,
      sources: [
        {
          id: `xt-ep-src-${meta.sourceId}-${epId}`,
          sourceId: meta.sourceId,
          sourceType: 'iptv',
          serverName: meta.playlistName,
          url: streamUrl,
          format: detectStreamFormat(`.${ext}`),
          quality: norm.quality,
          language: norm.language || 'ES',
          codec: norm.codec,
        },
      ],
    });
  };

  if (episodesDict && typeof episodesDict === 'object' && !Array.isArray(episodesDict)) {
    for (const [seasonKey, list] of Object.entries(episodesDict)) {
      if (!Array.isArray(list)) continue;
      const seasonNum = parseInt(seasonKey, 10) || 1;
      list.forEach((ep, idx) => {
        if (ep && typeof ep === 'object') {
          pushEpisodeRow(ep as Record<string, any>, seasonNum, idx);
        }
      });
    }
  } else if (Array.isArray(episodesDict)) {
    episodesDict.forEach((ep, idx) => {
      if (ep && typeof ep === 'object') {
        pushEpisodeRow(ep as Record<string, any>, 1, idx);
      }
    });
  }

  episodes.sort((a, b) => a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber);

  const seasonMetaMap = new Map<number, SeasonSummary>();
  for (const sRow of seasonsRaw) {
    if (!sRow || typeof sRow !== 'object') continue;
    const sNum = Number((sRow as Record<string, any>).season_number);
    if (!Number.isFinite(sNum) || sNum <= 0) continue;
    seasonMetaMap.set(sNum, {
      seasonNumber: sNum,
      name: truncateSafeText(String((sRow as Record<string, any>).name || `Temporada ${sNum}`), 80),
      episodeCount: seasonCountMap.get(sNum) || Number((sRow as Record<string, any>).episode_count) || 0,
      airDate: typeof (sRow as Record<string, any>).air_date === 'string' ? (sRow as Record<string, any>).air_date : undefined,
      poster: sanitizeExternalUrl((sRow as Record<string, any>).cover, { allowHttp: true }),
      overview: typeof (sRow as Record<string, any>).overview === 'string' ? truncateSafeText((sRow as Record<string, any>).overview, 600) : undefined,
    });
  }

  for (const [sNum, count] of seasonCountMap.entries()) {
    if (!seasonMetaMap.has(sNum)) {
      seasonMetaMap.set(sNum, {
        seasonNumber: sNum,
        name: `Temporada ${sNum}`,
        episodeCount: count,
      });
    }
  }

  const seasons = Array.from(seasonMetaMap.values()).sort((a, b) => a.seasonNumber - b.seasonNumber);
  const backdropRaw = Array.isArray(info.backdrop_path) ? info.backdrop_path[0] : info.backdrop_path;
  const backdrop = sanitizeExternalUrl(backdropRaw || info.cover, { allowHttp: true });
  const synopsis = typeof info.plot === 'string' && info.plot.trim() ? truncateSafeText(info.plot, 1200) : undefined;
  const cast =
    typeof info.cast === 'string' && info.cast.trim()
      ? info.cast.split(',').map((c: string) => truncateSafeText(c.trim(), 60)).filter(Boolean).slice(0, 8)
      : undefined;
  const director = typeof info.director === 'string' && info.director.trim() ? truncateSafeText(info.director, 120) : undefined;

  return { seasons, episodes, synopsis, backdrop, cast, director };
}

/**
 * Connects to a real Plex Media Server (/library/sections and /library/sections/{key}/all).
 * Uses CapacitorHttp on Android APK, enforces URL/proxy policy so X-Plex-Token NEVER passes through public CORS proxies.
 */
export async function syncPlexSource(
  source: SourceConfig,
  corsProxyUrl?: string
): Promise<SyncResult & { plexSyncResult?: SyncPlexServerFullResult }> {
  if (!source.serverUrl || !source.plexToken) {
    return { ok: false, message: 'Falta la URL del servidor Plex o el X-Plex-Token.', media: [], channels: [], epg: [] };
  }

  const urlCheck = validateUrlForContext(source.serverUrl, 'plex', { hasCredentials: true });
  if (!urlCheck.allowed) {
    return {
      ok: false,
      message: urlCheck.reason || 'URL de servidor Plex bloqueada por política de seguridad.',
      media: [],
      channels: [],
      epg: [],
    };
  }

  const plexFetcher: PlexJsonFetcher = async (rawUrl, timeoutMs = 45_000) => {
    const proxied = buildSafeProxiedUrl(rawUrl, corsProxyUrl, { hasCredentials: true });
    if (proxied.blockedReason) {
      return { ok: false, status: 403, error: proxied.blockedReason };
    }
    const reqHeaders: Record<string, string> = {
      Accept: 'application/json',
      'X-Plex-Product': 'OmniStream',
      'X-Plex-Version': '1.0.0',
      'X-Plex-Token': source.plexToken || '',
    };
    try {
      const parsed = new URL(rawUrl);
      const start = parsed.searchParams.get('X-Plex-Container-Start');
      const size = parsed.searchParams.get('X-Plex-Container-Size');
      if (start !== null) reqHeaders['X-Plex-Container-Start'] = start;
      if (size !== null) reqHeaders['X-Plex-Container-Size'] = size;
    } catch {
      // ignore
    }
    const res = await smartFetchJson<unknown>(proxied.url, {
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

  try {
    const machineId = source.plexServerMachineId || source.id.replace(/^plex-srv-/, '') || source.id;
    const accountScope = source.plexAccountScope || buildPlexAccountScope();
    const syncResult = await syncPlexServerFull({
      server: {
        accountScope,
        sourceId: source.id,
        serverName: source.name,
        machineIdentifier: machineId,
        serverUrl: source.serverUrl,
        accessToken: source.plexToken,
        owned: source.plexOwned !== false,
        connectionType: source.plexConnectionKind || 'https_direct',
        libraryPrefs: source.plexLibraries,
      },
      fetcher: plexFetcher,
      pageSize: 200,
    });

    if (syncResult.serverOffline) {
      return {
        ok: false,
        message:
          syncResult.report.errors[0] ||
          'Servidor Plex inaccesible; se mantiene tu caché local intacta.',
        media: [],
        channels: [],
        epg: [],
        plexSyncResult: syncResult,
      };
    }

    if (syncResult.serverRevoked) {
      return {
        ok: false,
        message: 'Permisos revocados en este servidor Plex (HTTP 401/403).',
        media: [],
        channels: [],
        epg: [],
        plexSyncResult: syncResult,
      };
    }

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

    const activeSections = syncResult.report.libraries.filter((l) => l.selected).length;
    const incompleteLibs = syncResult.report.libraries.filter((l) => l.selected && l.incomplete).length;

    return {
      ok: true,
      message:
        incompleteLibs > 0
          ? `Plex sincronizado parcialmente: ${activeSections} bibliotecas · ${media.length} títulos (${incompleteLibs} biblioteca(s) conservan caché anterior).`
          : `Conectado a Plex: ${activeSections} bibliotecas completas y ${media.length} títulos sincronizados.`,
      media,
      channels: [],
      epg: [],
      plexSyncResult: syncResult,
    };
  } catch {
    return {
      ok: false,
      message:
        'Bloqueo CORS o servidor inaccesible desde el navegador. Usa la APK Android o configura un Proxy CORS HTTPS propio.',
      media: [],
      channels: [],
      epg: [],
    };
  }
}

/**
 * Connects to a Stremio Addon via manifest.json (strictly HTTPS).
 */
export async function syncStremioSource(source: SourceConfig, corsProxyUrl?: string): Promise<SyncResult> {
  if (!source.manifestUrl) {
    return { ok: false, message: 'Introduce una URL válida de manifest.json.', media: [], channels: [], epg: [] };
  }

  const manifestUrl = source.manifestUrl.trim();
  const policy = validateUrlForContext(manifestUrl, 'stremio');
  if (!policy.allowed) {
    return { ok: false, message: policy.reason || 'Los addons de Stremio requieren HTTPS obligatorio.', media: [], channels: [], epg: [] };
  }

  const proxied = buildSafeProxiedUrl(manifestUrl, corsProxyUrl, { hasCredentials: false });
  if (proxied.blockedReason) {
    return { ok: false, message: proxied.blockedReason, media: [], channels: [], epg: [] };
  }

  const res = await smartFetchJson<{ name?: string; resources?: Array<string | { name?: string }> }>(
    proxied.url,
    { timeoutMs: 12_000 }
  );

  if (!res.ok || !res.data) {
    return {
      ok: false,
      message: res.status
        ? `No se pudo leer manifest.json (HTTP ${res.status}).`
        : res.error || 'No se pudo conectar con el addon Stremio.',
      media: [],
      channels: [],
      epg: [],
    };
  }

  const resources = Array.isArray(res.data.resources) ? res.data.resources : [];
  const supportsStream = resources.some((r) => (typeof r === 'string' ? r === 'stream' : r?.name === 'stream'));

  return {
    ok: true,
    supportsStream,
    message: supportsStream
      ? `Addon "${truncateSafeText(res.data.name || source.name, 80)}" conectado (soporte de streams en tiempo real activo).`
      : `Addon "${truncateSafeText(res.data.name || source.name, 80)}" conectado (solo catálogo/metadatos, sin recurso stream).`,
    media: [],
    channels: [],
    epg: [],
  };
}

/**
 * Syncs an IPTV source (M3U URL or Xtream Codes) + optional XMLTV EPG.
 * Enforces 25 MB M3U cap, 50 MB XMLTV cap, DOCTYPE/ENTITY XML rejection, and Credential/Proxy policy.
 */
export async function syncIptvSource(
  source: SourceConfig,
  corsProxyUrl?: string,
  onProgress?: (stage: string, percent: number) => void
): Promise<SyncResult> {
  try {
    let channels: LiveChannel[] = [];
    let media: MediaItem[] = [];
    let moviesCount = 0;
    let seriesCount = 0;
    let epg: EpgProgram[] = [];
    let discoveredEpgUrl: string | undefined;
    let resolvedXtream: SyncResult['resolvedXtream'];

    // TiviMate Smart Xtream Auto-Upgrade:
    // If the user pasted a standard Xtream `get.php?username=...&password=...` M3U link,
    // query `player_api.php` FIRST! It pulls Live TV + Movies + Series cleanly as structured
    // JSON with real categories, instead of downloading a single 150 MB monolithic text file.
    // If `player_api.php` fails or returns nothing, fall back seamlessly to raw M3U download.
    if (source.iptvMode !== 'xtream' && source.m3uUrl) {
      const detectedXtream = parseXtreamCredentialsFromM3uUrl(source.m3uUrl);
      if (detectedXtream) {
        onProgress?.('Servidor Xtream detectado: cargando canales, películas y series...', 8);
        const xtreamPrimary = await syncIptvSource(
          {
            ...source,
            iptvMode: 'xtream',
            xtreamServer: detectedXtream.server,
            xtreamUser: detectedXtream.username,
            xtreamPass: detectedXtream.password,
            m3uUrl: undefined,
          },
          corsProxyUrl,
          onProgress
        );
        if (xtreamPrimary.ok && (xtreamPrimary.channels.length > 0 || xtreamPrimary.media.length > 0)) {
          return xtreamPrimary;
        }
        onProgress?.('API Xtream no disponible, descargando lista M3U completa...', 12);
      }
    }

    if (source.iptvMode === 'xtream') {
      if (!source.xtreamServer || !source.xtreamUser || !source.xtreamPass) {
        return { ok: false, message: 'Completa servidor, usuario y contraseña de Xtream Codes.', media: [], channels: [], epg: [] };
      }

      const urlCheck = validateUrlForContext(source.xtreamServer, 'iptv_playlist', { hasCredentials: true });
      if (!urlCheck.allowed) {
        return { ok: false, message: urlCheck.reason || 'Servidor Xtream no válido.', media: [], channels: [], epg: [] };
      }

      const base = source.xtreamServer.replace(/\/+$/, '');
      const creds = `username=${encodeURIComponent(source.xtreamUser)}&password=${encodeURIComponent(source.xtreamPass)}`;
      resolvedXtream = {
        server: base,
        username: source.xtreamUser,
        password: source.xtreamPass,
      };

      const liveUrl = `${base}/player_api.php?${creds}&action=get_live_streams`;
      const vodUrl = `${base}/player_api.php?${creds}&action=get_vod_streams`;
      const seriesUrl = `${base}/player_api.php?${creds}&action=get_series`;
      const liveCatsUrl = `${base}/player_api.php?${creds}&action=get_live_categories`;
      const vodCatsUrl = `${base}/player_api.php?${creds}&action=get_vod_categories`;
      const seriesCatsUrl = `${base}/player_api.php?${creds}&action=get_series_categories`;

      // Stage 1: Live TV categories + channels (never hammer provider with 6 concurrent heavy calls)
      onProgress?.('Descargando canales en directo...', 16);
      const [liveCatsRes, liveRes] = await Promise.all([
        fetchXtreamJsonViaTransport<Array<Record<string, any>>>(liveCatsUrl).catch(() => ({ ok: false, data: null })),
        fetchXtreamJsonViaTransport<Array<Record<string, any>>>(liveUrl, (stage) => onProgress?.(`${stage} (TV)`, 26)),
      ]);

      if (!liveRes.ok) {
        return {
          ok: false,
          message:
            liveRes.error ||
            (liveRes.status ? `Error Xtream Codes (HTTP ${liveRes.status}).` : 'Error conectando a Xtream Codes.'),
          diagnostic: liveRes.diagnostic,
          media: [],
          channels: [],
          epg: [],
        };
      }

      const liveCatMap = buildXtreamCategoryMap(liveCatsRes.ok ? liveCatsRes.data : undefined);

      if (Array.isArray(liveRes.data)) {
        const liveRows = liveRes.data;
        const encodedUser = encodeURIComponent(source.xtreamUser!);
        const encodedPass = encodeURIComponent(source.xtreamPass!);
        const nowFn = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
        let sliceStart = nowFn();
        let lastReport = 0;

        for (let idx = 0; idx < liveRows.length; idx++) {
          const item = liveRows[idx];
          if (!item || typeof item !== 'object') continue;
          const rawName = truncateSafeText(String(item.name || `Canal ${idx + 1}`), 160);
          const norm = normalizeIptvTitle(rawName);
          const palette = pickPaletteForTitle(norm.cleanTitle);
          const catId = item.category_id != null ? String(item.category_id).trim() : '';
          const resolvedGroup =
            (catId ? liveCatMap.get(catId) : undefined) ||
            (item.category_name ? truncateSafeText(String(item.category_name), 80) : undefined) ||
            (catId ? `Grupo ${catId}` : 'IPTV');
          channels.push({
            id: `xt-ch-${source.id}-${item.stream_id || idx}`,
            sourceId: source.id,
            playlistName: source.name,
            number: Number(item.num) || idx + 1,
            name: norm.cleanTitle,
            rawName: rawName !== norm.cleanTitle ? rawName : undefined,
            group: resolvedGroup,
            logo: sanitizeExternalUrl(item.stream_icon, { allowHttp: true }),
            logoColor: palette.accent,
            streamUrl: `${base}/live/${encodedUser}/${encodedPass}/${item.stream_id}.m3u8`,
            format: 'hls',
            quality: norm.quality,
            language: norm.language,
            codec: norm.codec,
            epgId: item.epg_channel_id || norm.cleanTitle.toLowerCase(),
            hasCatchup: Boolean(item.tv_archive),
            isKidsFriendly: /infantil|kids|familia/i.test(`${rawName} ${resolvedGroup}`),
          });

          if ((idx & 255) === 255 && nowFn() - sliceStart >= 14) {
            const now = nowFn();
            if (now - lastReport >= 140) {
              lastReport = now;
              onProgress?.(
                `Procesando canales (${channels.length.toLocaleString('es-ES')} / ${liveRows.length.toLocaleString('es-ES')})...`,
                Math.min(42, 30 + Math.round((idx / Math.max(1, liveRows.length)) * 12))
              );
            }
            await yieldToMainThread();
            sliceStart = nowFn();
          }
        }
      }

      // Stage 2: VOD Movies categories + catalog (fail-soft so live channels always succeed)
      onProgress?.(`Canales cargados (${channels.length.toLocaleString('es-ES')}). Descargando películas VOD...`, 44);
      const [vodCatsRes, vodRes] = await Promise.all([
        fetchXtreamJsonViaTransport<Array<Record<string, any>>>(vodCatsUrl).catch(() => ({ ok: false, data: null })),
        fetchXtreamJsonViaTransport<Array<Record<string, any>>>(vodUrl, (stage) => onProgress?.(`${stage} (Películas)`, 54)).catch(
          () => ({ ok: false, data: null })
        ),
      ]);

      const vodCatMap = buildXtreamCategoryMap(vodCatsRes.ok ? vodCatsRes.data : undefined);
      const vodMovies: MediaItem[] = [];
      if (vodRes.ok && Array.isArray(vodRes.data)) {
        const vodRows = vodRes.data;
        const encodedUser = encodeURIComponent(source.xtreamUser!);
        const encodedPass = encodeURIComponent(source.xtreamPass!);
        const now = Date.now();
        const nowFn = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
        let sliceStart = nowFn();
        let lastReport = 0;

        for (let idx = 0; idx < vodRows.length; idx++) {
          const v = vodRows[idx];
          if (!v || typeof v !== 'object') continue;
          const rawTitle = truncateSafeText(String(v.name || `Película ${idx + 1}`), 200);
          const norm = normalizeIptvTitle(rawTitle);
          const palette = pickPaletteForTitle(norm.cleanTitle);
          const ext = String(v.container_extension || 'mp4').replace(/[^a-z0-9]/gi, '') || 'mp4';
          const poster = sanitizeExternalUrl(v.stream_icon, { allowHttp: true });
          const vodCatId = v.category_id != null ? String(v.category_id).trim() : '';
          const vodGroup = (vodCatId ? vodCatMap.get(vodCatId) : undefined) || 'IPTV VOD';
          const addedEpoch = Number(v.added) ? Number(v.added) * 1000 : now - idx * 500;
          vodMovies.push({
            id: `xt-vod-${source.id}-${v.stream_id || idx}`,
            kind: 'movie',
            title: norm.cleanTitle,
            originalTitle: rawTitle !== norm.cleanTitle ? rawTitle : undefined,
            year: norm.year || Number(v.year) || 2024,
            durationMinutes: 110,
            rating: Number(v.rating_5based) ? Math.min(10, Number((Number(v.rating_5based) * 2).toFixed(1))) : 7.5,
            popularity: 76,
            genres: [vodGroup],
            synopsis: `Película VOD desde ${source.name}.`,
            cast: [],
            ageRating: /infantil|kids|familia/i.test(`${rawTitle} ${vodGroup}`) ? 'TP' : '+12',
            isKidsFriendly: /infantil|kids|familia/i.test(`${rawTitle} ${vodGroup}`),
            poster,
            backdrop: poster,
            ambientColor: palette.accent,
            artworkPalette: palette,
            addedAt: addedEpoch,
            catalogOrigin: 'user',
            language: norm.language,
            codec: norm.codec,
            iptvGroup: vodGroup,
            sources: [
              {
                id: `xt-vod-src-${source.id}-${v.stream_id || idx}`,
                sourceId: source.id,
                sourceType: 'iptv',
                serverName: source.name,
                url: `${base}/movie/${encodedUser}/${encodedPass}/${v.stream_id}.${ext}`,
                format: detectStreamFormat(`.${ext}`),
                quality: norm.quality,
                language: norm.language || 'ES',
                codec: norm.codec,
              },
            ],
          });

          if ((idx & 255) === 255 && nowFn() - sliceStart >= 14) {
            const t = nowFn();
            if (t - lastReport >= 140) {
              lastReport = t;
              onProgress?.(
                `Procesando películas (${vodMovies.length.toLocaleString('es-ES')} / ${vodRows.length.toLocaleString('es-ES')})...`,
                Math.min(64, 55 + Math.round((idx / Math.max(1, vodRows.length)) * 9))
              );
            }
            await yieldToMainThread();
            sliceStart = nowFn();
          }
        }
      }

      // Stage 3: Series categories + series catalog (fail-soft)
      onProgress?.(
        `Películas cargadas (${vodMovies.length.toLocaleString('es-ES')}). Descargando series IPTV...`,
        66
      );
      const [seriesCatsRes, seriesRes] = await Promise.all([
        fetchXtreamJsonViaTransport<Array<Record<string, any>>>(seriesCatsUrl).catch(() => ({ ok: false, data: null })),
        fetchXtreamJsonViaTransport<Array<Record<string, any>>>(seriesUrl, (stage) => onProgress?.(`${stage} (Series)`, 74)).catch(
          () => ({ ok: false, data: null })
        ),
      ]);

      const seriesCatMap = buildXtreamCategoryMap(seriesCatsRes.ok ? seriesCatsRes.data : undefined);
      const vodSeries = seriesRes.ok
        ? await mapXtreamSeriesRowsAsync(
            seriesRes.data,
            seriesCatMap,
            source,
            resolvedXtream,
            (mapped, total) =>
              onProgress?.(
                `Procesando series (${mapped.toLocaleString('es-ES')} / ${total.toLocaleString('es-ES')})...`,
                Math.min(81, 75 + Math.round((mapped / Math.max(1, total)) * 6))
              )
          )
        : [];

      moviesCount = vodMovies.length;
      seriesCount = vodSeries.length;
      media = [...vodMovies, ...vodSeries];

      if (!source.epgUrl) {
        discoveredEpgUrl = `${base}/xmltv.php?${creds}`;
      }

      onProgress?.(
        `Listos ${channels.length.toLocaleString('es-ES')} canales, ${moviesCount.toLocaleString('es-ES')} películas y ${seriesCount.toLocaleString('es-ES')} series...`,
        82
      );
    } else if (source.m3uUrl) {
      onProgress?.('Descargando lista IPTV...', 12);
      const res = await fetchIptvText(source.m3uUrl, {
        kind: 'm3u',
        onStatus: (stage, pct) => onProgress?.(stage, pct),
      });

      if (!res.ok) {
        const isNative = Capacitor.isNativePlatform();
        const diag =
          res.diagnostic ||
          classifyIptvFetchError({
            url: source.m3uUrl,
            finalUrl: res.finalUrl,
            status: res.httpStatus,
            usedProxy: res.usedProxy,
            isHttpsPage: !isNative && typeof window !== 'undefined' && window.location.protocol === 'https:',
            hasSupabaseSession: false,
            supabaseConfigured: getSupabaseConfigStatus().configured,
            isNativePlatform: isNative,
            platform: Capacitor.getPlatform() || (isNative ? 'android' : 'web'),
            transportUsed: isNative ? 'CapacitorHttp' : res.usedProxy ? 'Proxy' : 'Directo',
          });

        return {
          ok: false,
          message: `${diag.title}. ${diag.detail}`,
          diagnostic: diag,
          usedProxy: res.usedProxy,
          media: [],
          channels: [],
          epg: [],
        };
      }

      const sizeCheck = validateM3uPayloadSize(res.text);
      if (!sizeCheck.ok) {
        const diag: IptvFetchDiagnostic = {
          cause: 'size_exceeded',
          title: 'Lista M3U demasiado grande',
          detail: sizeCheck.error || 'La lista supera el límite seguro de 200 MB.',
          httpStatus: 413,
          suggestLocalFileUpload: true,
          usedProxy: res.usedProxy,
        };
        return {
          ok: false,
          message: diag.detail,
          diagnostic: diag,
          usedProxy: res.usedProxy,
          media: [],
          channels: [],
          epg: [],
        };
      }

      if (!source.epgUrl) {
        const headerEpg = extractEpgUrlFromM3uHeader(res.text);
        if (headerEpg) {
          discoveredEpgUrl = headerEpg;
        } else {
          const xtreamCreds = parseXtreamCredentialsFromM3uUrl(source.m3uUrl);
          if (xtreamCreds) {
            discoveredEpgUrl = `${xtreamCreds.server}/xmltv.php?username=${encodeURIComponent(xtreamCreds.username)}&password=${encodeURIComponent(xtreamCreds.password)}`;
          }
        }
      }

      onProgress?.('Analizando 0 canales, 0 películas, 0 series...', 40);
      const parsed = await parseM3UContentAsync(res.text, source.id, source.name, (pct, counts) => {
        onProgress?.(
          `Analizando ${counts.channels.toLocaleString('es-ES')} canales, ${counts.movies.toLocaleString('es-ES')} películas, ${counts.series.toLocaleString('es-ES')} series...`,
          Math.round(40 + pct * 0.35)
        );
      });
      channels = parsed.channels;
      moviesCount = parsed.movies.length;
      seriesCount = parsed.series.length;
      media = [...parsed.movies, ...parsed.series];
    }

    let epgNotice = '';
    const effectiveEpgUrl = source.epgUrl || discoveredEpgUrl;
    const isAutoDiscoveredEpg = !source.epgUrl && Boolean(discoveredEpgUrl);
    // Avoid blocking massive IPTV imports (2,000+ channels) waiting 60-120s for a 100 MB auto-discovered xmltv.php;
    // keep the discovered URL saved on the source so the user can sync EPG anytime without freezing initial load.
    const shouldFetchEpgNow = Boolean(
      effectiveEpgUrl && (!isAutoDiscoveredEpg || channels.length <= 2000)
    );
    if (shouldFetchEpgNow && effectiveEpgUrl) {
      onProgress?.(
        isAutoDiscoveredEpg ? 'Cargando guía EPG automática...' : 'Descargando guía XMLTV...',
        84
      );
      try {
        const epgRes = await fetchIptvText(effectiveEpgUrl, {
          kind: 'xmltv',
          onStatus: (stage) => onProgress?.(`${stage} (EPG)`, 87),
        });
        if (epgRes.ok && epgRes.text) {
          const xmlGuard = validateXmltvPayload(epgRes.text);
          if (!xmlGuard.ok) {
            if (!isAutoDiscoveredEpg) {
              return {
                ok: false,
                message: xmlGuard.error || 'Guía XMLTV rechazada por seguridad.',
                media,
                channels,
                epg: [],
              };
            }
          } else {
            epg = await parseXmltvEpgAsync(epgRes.text, source.epgOffsetHours || 0, (pct) => {
              onProgress?.('Procesando guía EPG por lotes...', Math.round(88 + pct * 0.08));
            });
          }
        } else if (epgRes.diagnostic && !isAutoDiscoveredEpg) {
          epgNotice = ` (Guía EPG omitida: ${epgRes.diagnostic.title})`;
        }
      } catch {
        // Auto-discovered EPG must never block channel import
        if (!isAutoDiscoveredEpg) {
          epgNotice = ' (Guía EPG omitida temporalmente)';
        }
      }
    }

    const httpStats = analyzePlaylistHttpStreams(channels, media);
    onProgress?.('Guardando catálogo en IndexedDB...', 97);
    return {
      ok: true,
      message: `IPTV sincronizada: ${channels.length.toLocaleString('es-ES')} canales, ${moviesCount.toLocaleString('es-ES')} películas, ${seriesCount.toLocaleString('es-ES')} series y ${epg.length.toLocaleString('es-ES')} programas EPG.${epgNotice}`,
      media,
      channels,
      epg,
      discoveredEpgUrl: epg.length > 0 ? discoveredEpgUrl : undefined,
      resolvedXtream,
      httpStreamWarning: httpStats.totalHttpCount > 0 ? httpStats : undefined,
    };
  } catch (err) {
    const isNative = Capacitor.isNativePlatform();
    const diag = classifyIptvFetchError({
      url: source.m3uUrl || source.xtreamServer || '',
      rawError: err instanceof Error ? err.message : String(err || 'Error inesperado sincronizando IPTV'),
      usedProxy: false,
      isHttpsPage: !isNative && typeof window !== 'undefined' && window.location.protocol === 'https:',
      hasSupabaseSession: false,
      supabaseConfigured: getSupabaseConfigStatus().configured,
      isNativePlatform: isNative,
      platform: Capacitor.getPlatform() || (isNative ? 'android' : 'web'),
      transportUsed: isNative ? 'CapacitorHttp' : 'Directo',
    });
    return {
      ok: false,
      message: `${diag.title}. ${diag.detail}`,
      diagnostic: diag,
      media: [],
      channels: [],
      epg: [],
    };
  }
}

/**
 * Optional TMDB lookup in Castellano (es-ES / ES), strictly HTTPS with automatic v3/v4 key detection.
 */
export async function lookupTmdbMetadata(
  query: string,
  kind: 'movie' | 'series',
  apiKey: string,
  language = DEFAULT_LANGUAGE,
  region = DEFAULT_REGION
): Promise<Partial<MediaItem> | null> {
  const key = cleanTmdbKey(apiKey);
  if (!key || !query.trim()) return null;
  const endpoint = kind === 'series' ? '/search/tv' : '/search/movie';

  try {
    const data = await fetchTmdb<{ results?: TmdbRawResult[] }>(
      endpoint,
      { query: query.trim(), language, region },
      key,
      { timeoutMs: 10_000 }
    );
    const first = data.results?.[0];
    if (!first) return null;

    const localized = resolveLocalizedMedia(first, kind, region, 0);
    if (!localized) return null;

    return {
      tmdbId: localized.tmdbId,
      title: truncateSafeText(localized.title, 220),
      originalTitle: localized.originalTitle ? truncateSafeText(localized.originalTitle, 220) : undefined,
      year: localized.year,
      releaseDate: localized.releaseDate,
      genres: localized.genres,
      synopsis: truncateSafeText(localized.synopsis || '', 1500) || undefined,
      rating: localized.rating || undefined,
      poster: localized.poster,
      backdrop: localized.backdrop,
    };
  } catch {
    return null;
  }
}
