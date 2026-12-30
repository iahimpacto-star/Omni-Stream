import { Capacitor } from '@capacitor/core';
import type { EpgProgram, LiveChannel, MediaItem, SourceConfig } from '../types/media';
import {
  detectQualityFromText,
  detectStreamFormat,
  extractEpgUrlFromM3uHeader,
  normalizeIptvTitle,
  parseM3UContentAsync,
  parseXmltvEpgAsync,
  pickPaletteForTitle,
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
 * (returned by `get_live_categories` / `get_vod_categories`).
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
 * Connects to a real Plex Media Server (/library/sections and /library/sections/{key}/all).
 * Uses CapacitorHttp on Android APK, enforces URL/proxy policy so X-Plex-Token NEVER passes through public CORS proxies.
 */
export async function syncPlexSource(source: SourceConfig, corsProxyUrl?: string): Promise<SyncResult> {
  if (!source.serverUrl || !source.plexToken) {
    return { ok: false, message: 'Falta la URL del servidor Plex o el X-Plex-Token.', media: [], channels: [], epg: [] };
  }

  const urlCheck = validateUrlForContext(source.serverUrl, 'plex', { hasCredentials: true });
  if (!urlCheck.allowed) {
    return { ok: false, message: urlCheck.reason || 'URL de servidor Plex bloqueada por política de seguridad.', media: [], channels: [], epg: [] };
  }

  const base = source.serverUrl.replace(/\/+$/, '');
  const sectionsRaw = `${base}/library/sections?X-Plex-Token=${encodeURIComponent(source.plexToken)}`;
  const proxiedSections = buildSafeProxiedUrl(sectionsRaw, corsProxyUrl, { hasCredentials: true });
  if (proxiedSections.blockedReason) {
    return { ok: false, message: proxiedSections.blockedReason, media: [], channels: [], epg: [] };
  }

  try {
    const res = await smartFetchText(proxiedSections.url, {
      headers: { Accept: 'application/json' },
      timeoutMs: 14_000,
    });

    if (!res.ok) {
      return {
        ok: false,
        message: res.status
          ? `Plex respondió con estado HTTP ${res.status}. Verifica el token y permisos.`
          : res.error || 'No se pudo conectar con Plex (CORS o servidor inaccesible).',
        media: [],
        channels: [],
        epg: [],
      };
    }

    const contentType = res.headers['content-type'] || '';
    const directories: Array<{ key: string; title: string; type: string }> = [];

    if (contentType.includes('json') || res.data.trim().startsWith('{')) {
      const json = JSON.parse(res.data);
      const dirs = json?.MediaContainer?.Directory || [];
      for (const d of dirs) {
        if (d.type === 'movie' || d.type === 'show') {
          directories.push({
            key: String(d.key),
            title: truncateSafeText(String(d.title), 120),
            type: String(d.type),
          });
        }
      }
    } else {
      const xml = res.data;
      if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(xml)) {
        return { ok: false, message: 'Respuesta XML de Plex rechazada por seguridad.', media: [], channels: [], epg: [] };
      }
      const dirRegex = /<Directory\s+([^>]+)>/gi;
      let m: RegExpExecArray | null;
      while ((m = dirRegex.exec(xml)) !== null) {
        const key = m[1].match(/key="([^"]+)"/)?.[1];
        const title = truncateSafeText(m[1].match(/title="([^"]+)"/)?.[1] || 'Biblioteca', 120);
        const type = m[1].match(/type="([^"]+)"/)?.[1] || '';
        if (key && (type === 'movie' || type === 'show')) {
          directories.push({ key, title, type });
        }
      }
    }

    const media: MediaItem[] = [];

    for (const dir of directories.slice(0, 4)) {
      const itemsRaw = `${base}/library/sections/${dir.key}/all?X-Plex-Token=${encodeURIComponent(source.plexToken)}`;
      const proxiedItems = buildSafeProxiedUrl(itemsRaw, corsProxyUrl, { hasCredentials: true });
      if (proxiedItems.blockedReason) continue;

      const itemsRes = await smartFetchJson<{ MediaContainer?: { Metadata?: Array<Record<string, unknown>> } }>(
        proxiedItems.url,
        { headers: { Accept: 'application/json' }, timeoutMs: 14_000 }
      );
      if (!itemsRes.ok || !itemsRes.data) continue;
      const entries = itemsRes.data?.MediaContainer?.Metadata || [];

      for (const rawEntry of entries.slice(0, 120)) {
        const entry = rawEntry as Record<string, any>;
        const title = truncateSafeText(String(entry.title || 'Sin título'), 220);
        const palette = pickPaletteForTitle(title);
        const mediaObj = entry?.Media?.[0];
        const partKey = mediaObj?.Part?.[0]?.key;
        const streamUrl = partKey
          ? `${base}${partKey}?X-Plex-Token=${encodeURIComponent(source.plexToken)}`
          : `${base}/video/:/transcode/universal/start.m3u8?path=${encodeURIComponent(entry.key || '')}&X-Plex-Token=${encodeURIComponent(source.plexToken)}`;
        const resolution = String(mediaObj?.videoResolution || '1080p');
        const videoStream = Array.isArray(mediaObj?.Part?.[0]?.Stream)
          ? mediaObj.Part[0].Stream.find((s: { streamType?: number }) => s.streamType === 1)
          : undefined;
        const hdrFlag = videoStream?.DOVIPresent
          ? 'Dolby Vision'
          : /hdr|bt2020|smpte2084/i.test(`${videoStream?.colorTrc || ''} ${videoStream?.displayTitle || ''}`)
          ? 'HDR'
          : '';
        const qualityHint = `${resolution} ${hdrFlag} ${videoStream?.displayTitle || ''}`;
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
          ? sanitizeExternalUrl(`${base}${entry.thumb}?X-Plex-Token=${encodeURIComponent(source.plexToken)}`, { allowHttp: true })
          : undefined;
        const art = entry.art
          ? sanitizeExternalUrl(`${base}${entry.art}?X-Plex-Token=${encodeURIComponent(source.plexToken)}`, { allowHttp: true })
          : thumb;

        media.push({
          id: `plex-${source.id}-${entry.ratingKey || media.length}`,
          imdbId,
          tmdbId,
          kind: dir.type === 'show' ? 'series' : 'movie',
          title,
          originalTitle: entry.originalTitle ? truncateSafeText(String(entry.originalTitle), 220) : undefined,
          year: Number(entry.year) || 2024,
          durationMinutes: entry.duration ? Math.max(1, Math.round(Number(entry.duration) / 60000)) : 110,
          rating: Number(entry.audienceRating || entry.rating || 7.8),
          popularity: 80,
          genres: Array.isArray(entry.Genre)
            ? entry.Genre.slice(0, 4).map((g: { tag: string }) => truncateSafeText(g.tag, 40))
            : [dir.title],
          synopsis: truncateSafeText(String(entry.summary || `Desde el servidor Plex ${source.name}.`), 1200),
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
              id: `plex-src-${source.id}-${entry.ratingKey || media.length}`,
              sourceId: source.id,
              sourceType: 'plex',
              serverName: source.name,
              url: streamUrl,
              format: detectStreamFormat(streamUrl),
              quality: detailedQ.quality === 'Desconocida' ? detectQualityFromText(resolution) : detailedQ.quality,
              qualityScore: detailedQ.quality === 'Desconocida' ? undefined : detailedQ.score,
              codec: detailedQ.codec || (mediaObj?.videoCodec ? String(mediaObj.videoCodec).toUpperCase() : undefined),
              language: 'ES',
            },
          ],
        });
      }
    }

    return {
      ok: true,
      message: `Conectado a Plex: ${directories.length} secciones y ${media.length} títulos sincronizados.`,
      media,
      channels: [],
      epg: [],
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
    let epg: EpgProgram[] = [];
    let discoveredEpgUrl: string | undefined;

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

      const liveUrl = `${base}/player_api.php?${creds}&action=get_live_streams`;
      const vodUrl = `${base}/player_api.php?${creds}&action=get_vod_streams`;
      const liveCatsUrl = `${base}/player_api.php?${creds}&action=get_live_categories`;
      const vodCatsUrl = `${base}/player_api.php?${creds}&action=get_vod_categories`;

      onProgress?.('Descargando canales, grupos y VOD Xtream...', 20);
      const [liveRes, vodRes, liveCatsRes, vodCatsRes] = await Promise.all([
        fetchXtreamJsonViaTransport<Array<Record<string, any>>>(liveUrl),
        fetchXtreamJsonViaTransport<Array<Record<string, any>>>(vodUrl),
        fetchXtreamJsonViaTransport<Array<Record<string, any>>>(liveCatsUrl).catch(() => ({ ok: false, data: undefined })),
        fetchXtreamJsonViaTransport<Array<Record<string, any>>>(vodCatsUrl).catch(() => ({ ok: false, data: undefined })),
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
      const vodCatMap = buildXtreamCategoryMap(vodCatsRes.ok ? vodCatsRes.data : undefined);

      if (!source.epgUrl) {
        discoveredEpgUrl = `${base}/xmltv.php?${creds}`;
      }

      if (Array.isArray(liveRes.data)) {
        channels = liveRes.data.map((item, idx): LiveChannel => {
          const rawName = truncateSafeText(String(item.name || `Canal ${idx + 1}`), 160);
          const norm = normalizeIptvTitle(rawName);
          const palette = pickPaletteForTitle(norm.cleanTitle);
          const catId = item.category_id != null ? String(item.category_id).trim() : '';
          const resolvedGroup =
            (catId ? liveCatMap.get(catId) : undefined) ||
            (item.category_name ? truncateSafeText(String(item.category_name), 80) : undefined) ||
            (catId ? `Grupo ${catId}` : 'IPTV');
          return {
            id: `xt-ch-${source.id}-${item.stream_id || idx}`,
            sourceId: source.id,
            playlistName: source.name,
            number: Number(item.num) || idx + 1,
            name: norm.cleanTitle,
            rawName: rawName !== norm.cleanTitle ? rawName : undefined,
            group: resolvedGroup,
            logo: sanitizeExternalUrl(item.stream_icon, { allowHttp: true }),
            logoColor: palette.accent,
            streamUrl: `${base}/live/${encodeURIComponent(source.xtreamUser!)}/${encodeURIComponent(source.xtreamPass!)}/${item.stream_id}.m3u8`,
            format: 'hls',
            quality: norm.quality,
            language: norm.language,
            codec: norm.codec,
            epgId: item.epg_channel_id || norm.cleanTitle.toLowerCase(),
            hasCatchup: Boolean(item.tv_archive),
            isKidsFriendly: /infantil|kids|familia/i.test(`${rawName} ${resolvedGroup}`),
          };
        });
      }

      if (vodRes.ok && Array.isArray(vodRes.data)) {
        media = vodRes.data.map((v, idx): MediaItem => {
          const rawTitle = truncateSafeText(String(v.name || `Película ${idx + 1}`), 200);
          const norm = normalizeIptvTitle(rawTitle);
          const palette = pickPaletteForTitle(norm.cleanTitle);
          const ext = String(v.container_extension || 'mp4').replace(/[^a-z0-9]/gi, '') || 'mp4';
          const poster = sanitizeExternalUrl(v.stream_icon, { allowHttp: true });
          const vodCatId = v.category_id != null ? String(v.category_id).trim() : '';
          const vodGroup = (vodCatId ? vodCatMap.get(vodCatId) : undefined) || 'IPTV VOD';
          return {
            id: `xt-vod-${source.id}-${v.stream_id || idx}`,
            kind: 'movie',
            title: norm.cleanTitle,
            originalTitle: rawTitle !== norm.cleanTitle ? rawTitle : undefined,
            year: norm.year || Number(v.year) || 2024,
            durationMinutes: 110,
            rating: Number(v.rating_5based) ? Number(v.rating_5based) * 2 : 7.5,
            popularity: 76,
            genres: [vodGroup],
            synopsis: `Película VOD desde ${source.name}.`,
            cast: [],
            ageRating: '+12',
            isKidsFriendly: /infantil|kids|familia/i.test(`${rawTitle} ${vodGroup}`),
            poster,
            backdrop: poster,
            ambientColor: palette.accent,
            artworkPalette: palette,
            addedAt: Date.now() - idx * 500,
            language: norm.language,
            codec: norm.codec,
            sources: [
              {
                id: `xt-vod-src-${source.id}-${v.stream_id || idx}`,
                sourceId: source.id,
                sourceType: 'iptv',
                serverName: source.name,
                url: `${base}/movie/${encodeURIComponent(source.xtreamUser!)}/${encodeURIComponent(source.xtreamPass!)}/${v.stream_id}.${ext}`,
                format: detectStreamFormat(`.${ext}`),
                quality: norm.quality,
                language: norm.language || 'ES',
                codec: norm.codec,
              },
            ],
          };
        });
      }
      onProgress?.(
        `Analizando ${channels.length} canales, ${media.length} películas, 0 series...`,
        80
      );
    } else if (source.m3uUrl) {
      onProgress?.('Descargando...', 12);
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

        // TiviMate / Smarters style automatic Xtream API fallback:
        // If `get.php` failed (e.g. disabled bulk export or timeout) and wasn't already proven
        // a full datacenter IP block, try `player_api.php` automatically with the same credentials!
        const xtreamCreds =
          diag.cause !== 'cloud_ip_blocked' && diag.cause !== 'auth_invalid' && diag.cause !== 'ssrf_blocked'
            ? parseXtreamCredentialsFromM3uUrl(source.m3uUrl)
            : null;
        if (xtreamCreds) {
          onProgress?.('Reintentando mediante Xtream API (player_api.php)...', 26);
          const xtreamFallback = await syncIptvSource(
            {
              ...source,
              iptvMode: 'xtream',
              xtreamServer: xtreamCreds.server,
              xtreamUser: xtreamCreds.username,
              xtreamPass: xtreamCreds.password,
              m3uUrl: undefined,
            },
            corsProxyUrl,
            onProgress
          );
          if (xtreamFallback.ok && (xtreamFallback.channels.length > 0 || xtreamFallback.media.length > 0)) {
            return xtreamFallback;
          }
        }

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
          detail: sizeCheck.error || 'La lista supera el límite seguro de 40 MB.',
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
          `Analizando ${counts.channels} canales, ${counts.movies} películas, ${counts.series} series...`,
          Math.round(40 + pct * 0.35)
        );
      });
      channels = parsed.channels;
      media = [...parsed.movies, ...parsed.series];
    }

    let epgNotice = '';
    const effectiveEpgUrl = source.epgUrl || discoveredEpgUrl;
    const isAutoDiscoveredEpg = !source.epgUrl && Boolean(discoveredEpgUrl);
    if (effectiveEpgUrl) {
      onProgress?.(
        isAutoDiscoveredEpg ? 'Cargando guía EPG automática...' : 'Descargando guía XMLTV...',
        78
      );
      try {
        const epgRes = await fetchIptvText(effectiveEpgUrl, {
          kind: 'xmltv',
          onStatus: (stage) => onProgress?.(`${stage} (EPG)`, 82),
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
              onProgress?.('Procesando guía EPG por lotes...', Math.round(84 + pct * 0.12));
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
    onProgress?.('Guardando en IndexedDB...', 97);
    return {
      ok: true,
      message: `IPTV sincronizada: ${channels.length} canales, ${media.length} VOD y ${epg.length} programas EPG.${epgNotice}`,
      media,
      channels,
      epg,
      discoveredEpgUrl: epg.length > 0 ? discoveredEpgUrl : undefined,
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
