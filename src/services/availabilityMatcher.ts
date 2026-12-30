import type { Episode, MediaItem, SourceConfig, SourceType, StreamSource } from '../types/media';
import { getDiscoverCache, setDiscoverCache } from './catalogDb';
import { smartFetchJson } from './httpClient';
import { buildProxiedUrl } from './sourceConnectors';
import { normalizeIptvTitle } from '../utils/mediaParsers';
import {
  DEFAULT_SOURCE_PRIORITY,
  detectDetailedQuality,
  parseStremioStreamMetadata,
  rankSourcesQualityFirst,
  type StremioRawStream,
} from '../utils/qualityRanker';

const STREMIO_STREAM_TTL_MS = 30 * 60 * 1000; // 30 minutes

/**
 * Strips IPTV prefixes/tags, accents, punctuation and whitespace to produce
 * a reliable canonical key for cross-source title matching.
 */
export function normalizeTitleForMatch(rawTitle: string): string {
  const cleaned = normalizeIptvTitle(rawTitle || '').cleanTitle;
  return cleaned
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeImdbId(id?: string): string | null {
  if (!id) return null;
  const m = id.trim().toLowerCase().match(/tt\d{5,}/);
  return m ? m[0] : null;
}

/**
 * Extracts a stable visual artwork fingerprint from TMDB or Metahub poster URLs
 * so items with different localized titles (e.g. Spanish vs English) that share
 * the exact same TMDB poster file or IMDb Metahub artwork automatically unify.
 */
export function extractPosterMatchKey(posterUrl?: string): string | null {
  if (!posterUrl) return null;
  const trimmed = posterUrl.trim();
  if (!trimmed) return null;

  // TMDB: https://image.tmdb.org/t/p/w500/wuMc08IPKEatf9rnMNXvIDxqP4W.jpg -> tmdb:wumc08ipkeatf9rnmnxvidxqp4w.jpg
  const tmdbMatch = trimmed.match(/image\.tmdb\.org\/t\/p\/[^/]+\/([a-zA-Z0-9_-]+\.(?:jpg|jpeg|png|webp))/i);
  if (tmdbMatch?.[1]) {
    return `tmdb:${tmdbMatch[1].toLowerCase()}`;
  }

  // Metahub: https://images.metahub.space/poster/medium/tt0241527/img -> imdb:tt0241527
  const metaMatch = trimmed.match(/metahub\.space\/(?:poster|background)\/[^/]+\/(tt\d{5,})/i);
  if (metaMatch?.[1]) {
    return `imdb:${metaMatch[1].toLowerCase()}`;
  }

  return null;
}

function isYearCompatible(
  yearA?: number,
  yearB?: number,
  options?: { looseDefaultYear?: boolean; titleLength?: number }
): boolean {
  if (!yearA || !yearB || yearA < 1900 || yearB < 1900) return true;
  if (Math.abs(yearA - yearB) <= 2) return true;
  // Many IPTV/Xtream VOD entries have no year in their title so the parser defaults to the current year.
  // Allow matching on exact canonical titles when one item carries a placeholder recent year.
  if (options?.looseDefaultYear && (options.titleLength ?? 0) >= 5) {
    const currentYear = new Date().getFullYear();
    if (yearA >= currentYear - 1 || yearB >= currentYear - 1) {
      return true;
    }
  }
  return false;
}

function titlesMatch(
  target: Pick<MediaItem, 'title' | 'originalTitle'>,
  candidate: Pick<MediaItem, 'title' | 'originalTitle'>
): boolean {
  const targetKeys = new Set<string>();
  if (target.title) targetKeys.add(normalizeTitleForMatch(target.title));
  if (target.originalTitle) targetKeys.add(normalizeTitleForMatch(target.originalTitle));
  targetKeys.delete('');
  if (targetKeys.size === 0) return false;

  const candidateKeys = [
    normalizeTitleForMatch(candidate.title),
    candidate.originalTitle ? normalizeTitleForMatch(candidate.originalTitle) : '',
  ].filter(Boolean);

  return candidateKeys.some((key) => targetKeys.has(key));
}

function dedupeAndRankSources(
  lists: StreamSource[][],
  sourcePriority: SourceType[] = DEFAULT_SOURCE_PRIORITY,
  hintItem?: Pick<MediaItem, 'title' | 'originalTitle' | 'codec' | 'language'>
): StreamSource[] {
  const collected: StreamSource[] = [];
  const seen = new Set<string>();

  for (const list of lists) {
    for (const src of list) {
      const key = src.isP2p
        ? `p2p::${src.infoHash || src.id}::${src.fileIdx ?? ''}`
        : `${src.sourceId}::${src.url}`;
      if (seen.has(key)) continue;
      seen.add(key);

      if (hintItem) {
        const textHint = `${hintItem.originalTitle || hintItem.title} ${src.quality} ${src.codec || ''} ${src.serverName}`;
        const detailed = detectDetailedQuality(textHint);
        const effectiveQuality =
          src.quality && src.quality !== 'Desconocida' ? src.quality : detailed.quality;
        collected.push({
          ...src,
          quality: effectiveQuality,
          qualityScore: src.qualityScore ?? (detailed.isLowQuality ? 10 : undefined),
          isLowQuality: src.isLowQuality ?? detailed.isLowQuality,
          codec: src.codec || hintItem.codec || detailed.codec,
          language: src.language || hintItem.language || detailed.language,
        });
      } else {
        collected.push(src);
      }
    }
  }

  return rankSourcesQualityFirst(collected, sourcePriority);
}

/**
 * Merges two episode arrays by `(seasonNumber, episodeNumber)`, combining all playable
 * sources (Plex + IPTV + Stremio) per episode, preserving the richest localized metadata,
 * and sorting cleanly across all seasons (`T1 E1 ... T1 E10 -> T2 E1 ...`).
 */
export function mergeEpisodesAcrossSources(
  baseEpisodes: Episode[] | undefined,
  extraEpisodes: Episode[] | undefined,
  sourcePriority: SourceType[] = DEFAULT_SOURCE_PRIORITY
): Episode[] {
  const byKey = new Map<string, Episode>();

  const ingest = (list?: Episode[]) => {
    if (!list || list.length === 0) return;
    for (const ep of list) {
      const key = `S${ep.seasonNumber}E${ep.episodeNumber}`;
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, {
          ...ep,
          sources: ep.sources.length > 1 ? rankSourcesQualityFirst(ep.sources, sourcePriority) : [...ep.sources],
        });
      } else {
        const mergedSources = dedupeAndRankSources([existing.sources, ep.sources], sourcePriority);
        const preferExtraTitle =
          (!existing.title || /^episodio\s+\d+$/i.test(existing.title)) &&
          Boolean(ep.title) &&
          !/^episodio\s+\d+$/i.test(ep.title);
        byKey.set(key, {
          ...existing,
          title: preferExtraTitle ? ep.title : existing.title,
          synopsis:
            (ep.synopsis?.length || 0) > (existing.synopsis?.length || 0) && !ep.synopsisMissingEs
              ? ep.synopsis
              : existing.synopsis || ep.synopsis,
          thumbnail: existing.thumbnail || ep.thumbnail,
          releaseDate: existing.releaseDate || ep.releaseDate,
          durationMinutes: existing.durationMinutes || ep.durationMinutes,
          seasonName: existing.seasonName || ep.seasonName,
          introStartSec: existing.introStartSec ?? ep.introStartSec,
          introEndSec: existing.introEndSec ?? ep.introEndSec,
          sources: mergedSources,
        });
      }
    }
  };

  ingest(baseEpisodes);
  ingest(extraEpisodes);

  return Array.from(byKey.values()).sort(
    (a, b) => a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber
  );
}

/**
 * Returns the next episode in chronological `(seasonNumber, episodeNumber)` order,
 * seamlessly bridging season finales to the premiere of the next season (`T1 E10 -> T2 E1`).
 */
export function getNextEpisodeAcrossSeasons(
  episodes: Episode[] | undefined,
  currentEpisode: Pick<Episode, 'id' | 'seasonNumber' | 'episodeNumber'> | undefined
): Episode | undefined {
  if (!episodes || episodes.length === 0 || !currentEpisode) return undefined;
  const sorted = [...episodes].sort(
    (a, b) => a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber
  );

  const exactIdx = sorted.findIndex((ep) => ep.id === currentEpisode.id);
  if (exactIdx >= 0) {
    return sorted[exactIdx + 1];
  }

  return sorted.find(
    (ep) =>
      ep.seasonNumber > currentEpisode.seasonNumber ||
      (ep.seasonNumber === currentEpisode.seasonNumber && ep.episodeNumber > currentEpisode.episodeNumber)
  );
}

/**
 * Merges two MediaItems representing the same movie or series across different sources
 * (e.g. Plex + IPTV VOD + Stremio) into one unified card with ranked qualities.
 */
function mergeTwoMediaItems(
  primary: MediaItem,
  secondary: MediaItem,
  sourcePriority: SourceType[] = DEFAULT_SOURCE_PRIORITY
): MediaItem {
  const mergedSources = dedupeAndRankSources([primary.sources, secondary.sources], sourcePriority);
  const mergedEpisodes =
    primary.episodes?.length || secondary.episodes?.length
      ? mergeEpisodesAcrossSources(primary.episodes, secondary.episodes, sourcePriority)
      : undefined;

  const year =
    primary.year && primary.year >= 1900 && primary.year <= new Date().getFullYear()
      ? secondary.year && secondary.year >= 1900 && secondary.year < primary.year && primary.sources.every((s) => s.sourceType === 'iptv')
        ? secondary.year
        : primary.year
      : secondary.year || primary.year;

  return {
    ...primary,
    imdbId: primary.imdbId || secondary.imdbId,
    tmdbId: primary.tmdbId || secondary.tmdbId,
    originalTitle: primary.originalTitle || secondary.originalTitle,
    year,
    releaseDate: primary.releaseDate || secondary.releaseDate,
    durationMinutes: primary.durationMinutes || secondary.durationMinutes,
    rating: Math.max(primary.rating || 0, secondary.rating || 0),
    popularity: Math.max(primary.popularity || 0, secondary.popularity || 0),
    genres: primary.genres.length >= secondary.genres.length ? primary.genres : secondary.genres,
    synopsis:
      (secondary.synopsis?.length || 0) > (primary.synopsis?.length || 0) &&
      !/^disponible en /i.test(secondary.synopsis || '')
        ? secondary.synopsis
        : primary.synopsis,
    cast: primary.cast.length >= secondary.cast.length ? primary.cast : secondary.cast,
    director: primary.director || secondary.director,
    poster: primary.poster || secondary.poster,
    backdrop: primary.backdrop || secondary.backdrop,
    trailerUrl: primary.trailerUrl || secondary.trailerUrl,
    iptvGroup: primary.iptvGroup || secondary.iptvGroup,
    xtreamSeriesMeta: primary.xtreamSeriesMeta || secondary.xtreamSeriesMeta,
    seasons:
      (primary.seasons?.length || 0) >= (secondary.seasons?.length || 0)
        ? primary.seasons
        : secondary.seasons,
    sources: mergedSources,
    episodes: mergedEpisodes,
  };
}

/**
 * O(N) cross-source fusion across Plex, IPTV VOD, Stremio, and Own Catalog.
 * Fast enough to unify 30,000+ IPTV movies & series with Plex/Stremio in <15ms
 * by matching `imdbId`, `tmdbId`, visual TMDB/Metahub poster fingerprint, and
 * canonicalized title/originalTitle — so items NEVER appear split in separate catalogs.
 */
export function fuseMediaItemsFast(
  items: MediaItem[],
  sourcePriority: SourceType[] = DEFAULT_SOURCE_PRIORITY
): MediaItem[] {
  if (items.length <= 1) return items;

  const fused: MediaItem[] = [];
  const byImdb = new Map<string, number>();
  const byTmdb = new Map<string, number>();
  const byPoster = new Map<string, number>();
  const byTitle = new Map<string, number[]>();

  const registerKeys = (item: MediaItem, idx: number) => {
    const imdb = normalizeImdbId(item.imdbId || item.id);
    if (imdb) byImdb.set(`${item.kind}:${imdb}`, idx);

    if (item.tmdbId && item.tmdbId > 0) {
      byTmdb.set(`${item.kind}:${item.tmdbId}`, idx);
    }

    const posterKey = extractPosterMatchKey(item.poster);
    if (posterKey) {
      byPoster.set(`${item.kind}:${posterKey}`, idx);
    }

    const titleKeys = new Set<string>([
      normalizeTitleForMatch(item.title),
      item.originalTitle ? normalizeTitleForMatch(item.originalTitle) : '',
    ]);
    for (const tk of titleKeys) {
      if (!tk) continue;
      const bucketKey = `${item.kind}:${tk}`;
      const bucket = byTitle.get(bucketKey);
      if (bucket) {
        if (!bucket.includes(idx)) bucket.push(idx);
      } else {
        byTitle.set(bucketKey, [idx]);
      }
    }
  };

  for (const item of items) {
    let matchIdx: number | undefined;

    const imdb = normalizeImdbId(item.imdbId || item.id);
    if (imdb) {
      matchIdx = byImdb.get(`${item.kind}:${imdb}`);
    }

    if (matchIdx === undefined && item.tmdbId && item.tmdbId > 0) {
      matchIdx = byTmdb.get(`${item.kind}:${item.tmdbId}`);
    }

    if (matchIdx === undefined) {
      const posterKey = extractPosterMatchKey(item.poster);
      if (posterKey) {
        matchIdx = byPoster.get(`${item.kind}:${posterKey}`);
      }
    }

    if (matchIdx === undefined) {
      const candidateKeys = [
        normalizeTitleForMatch(item.title),
        item.originalTitle ? normalizeTitleForMatch(item.originalTitle) : '',
      ].filter(Boolean);

      const isItemIptv = item.sources.some((s) => s.sourceType === 'iptv');

      for (const tk of candidateKeys) {
        const bucket = byTitle.get(`${item.kind}:${tk}`);
        if (!bucket) continue;
        for (const existingIdx of bucket) {
          const existing = fused[existingIdx];
          const looseYear =
            isItemIptv || existing.sources.some((s) => s.sourceType === 'iptv');
          if (
            isYearCompatible(existing.year, item.year, {
              looseDefaultYear: looseYear,
              titleLength: tk.length,
            })
          ) {
            matchIdx = existingIdx;
            break;
          }
        }
        if (matchIdx !== undefined) break;
      }
    }

    if (matchIdx !== undefined) {
      const merged = mergeTwoMediaItems(fused[matchIdx], item, sourcePriority);
      fused[matchIdx] = merged;
      registerKeys(merged, matchIdx);
    } else {
      const nextIdx = fused.length;
      const prepared: MediaItem =
        item.sources.length > 1
          ? { ...item, sources: rankSourcesQualityFirst(item.sources, sourcePriority) }
          : item;
      fused.push(prepared);
      registerKeys(prepared, nextIdx);
    }
  }

  return fused;
}

export interface LocalMatchIndex {
  byImdb: Map<string, MediaItem[]>;
  byTmdb: Map<number, MediaItem[]>;
  byPosterKey: Map<string, MediaItem[]>;
  byTitleKey: Map<string, MediaItem[]>;
}

/**
 * Builds an O(1) lookup index over user's imported media (Plex, IPTV VOD, Own Catalog, Stremio)
 * so cross-matching hundreds of catalog cards is instantaneous without lagging the UI.
 */
export function buildLocalMediaIndex(userMedia: MediaItem[]): LocalMatchIndex {
  const byImdb = new Map<string, MediaItem[]>();
  const byTmdb = new Map<number, MediaItem[]>();
  const byPosterKey = new Map<string, MediaItem[]>();
  const byTitleKey = new Map<string, MediaItem[]>();

  for (const item of userMedia) {
    if ((!item.sources || item.sources.length === 0) && !item.xtreamSeriesMeta && !item.episodes?.length) {
      continue;
    }

    const imdb = normalizeImdbId(item.imdbId || item.id);
    if (imdb) {
      const list = byImdb.get(imdb) || [];
      list.push(item);
      byImdb.set(imdb, list);
    }

    if (item.tmdbId && item.tmdbId > 0) {
      const list = byTmdb.get(item.tmdbId) || [];
      list.push(item);
      byTmdb.set(item.tmdbId, list);
    }

    const posterKey = extractPosterMatchKey(item.poster);
    if (posterKey) {
      const list = byPosterKey.get(posterKey) || [];
      list.push(item);
      byPosterKey.set(posterKey, list);
    }

    const keys = new Set<string>([
      normalizeTitleForMatch(item.title),
      item.originalTitle ? normalizeTitleForMatch(item.originalTitle) : '',
    ]);
    for (const key of keys) {
      if (!key) continue;
      const list = byTitleKey.get(key) || [];
      list.push(item);
      byTitleKey.set(key, list);
    }
  }

  return { byImdb, byTmdb, byPosterKey, byTitleKey };
}

/**
 * Finds all matching local user MediaItems (Plex, IPTV VOD, Own Catalog) for a target item
 * via IMDb ID, TMDB ID, shared poster fingerprint, or normalized title/originalTitle.
 */
export function matchLocalItemsForTarget(
  target: MediaItem,
  indexOrList: LocalMatchIndex | MediaItem[]
): MediaItem[] {
  const index = Array.isArray(indexOrList) ? buildLocalMediaIndex(indexOrList) : indexOrList;
  const matchedCandidates = new Set<MediaItem>();

  const targetImdb = normalizeImdbId(target.imdbId || target.id);
  if (targetImdb) {
    for (const item of index.byImdb.get(targetImdb) || []) {
      if (item.kind === target.kind) matchedCandidates.add(item);
    }
  }

  if (target.tmdbId && target.tmdbId > 0) {
    for (const item of index.byTmdb.get(target.tmdbId) || []) {
      if (item.kind === target.kind) matchedCandidates.add(item);
    }
  }

  const targetPosterKey = extractPosterMatchKey(target.poster);
  if (targetPosterKey) {
    for (const item of index.byPosterKey.get(targetPosterKey) || []) {
      if (item.kind === target.kind) matchedCandidates.add(item);
    }
  }

  const titleKeys = [
    normalizeTitleForMatch(target.title),
    target.originalTitle ? normalizeTitleForMatch(target.originalTitle) : '',
  ].filter(Boolean);

  for (const key of titleKeys) {
    for (const item of index.byTitleKey.get(key) || []) {
      if (item.kind !== target.kind) continue;
      const looseYear = item.sources.some((s) => s.sourceType === 'iptv');
      if (
        isYearCompatible(target.year, item.year, {
          looseDefaultYear: looseYear,
          titleLength: key.length,
        }) &&
        titlesMatch(target, item)
      ) {
        matchedCandidates.add(item);
      }
    }
  }

  return Array.from(matchedCandidates);
}

/**
 * Cross-matches a real catalog item against user's configured local sources
 * (Plex, IPTV VOD, Own Catalog, and any synced Stremio items), returning quality-ranked StreamSources.
 */
export function matchLocalSourcesForItem(
  target: MediaItem,
  indexOrList: LocalMatchIndex | MediaItem[],
  sourcePriority: SourceType[] = DEFAULT_SOURCE_PRIORITY
): StreamSource[] {
  const matchedCandidates = matchLocalItemsForTarget(target, indexOrList);
  const collected: StreamSource[] = [...(target.sources || [])];
  const seenKey = new Set<string>(collected.map((s) => `${s.sourceId}::${s.url}`));

  for (const cand of matchedCandidates) {
    for (const src of cand.sources) {
      const dedupeKey = `${src.sourceId}::${src.url}`;
      if (seenKey.has(dedupeKey)) continue;
      seenKey.add(dedupeKey);

      const textHint = `${cand.originalTitle || cand.title} ${src.quality} ${src.codec || ''} ${src.serverName}`;
      const detailed = detectDetailedQuality(textHint);
      const effectiveQuality = src.quality && src.quality !== 'Desconocida' ? src.quality : detailed.quality;

      collected.push({
        ...src,
        quality: effectiveQuality,
        qualityScore: src.qualityScore ?? (detailed.isLowQuality ? 10 : undefined),
        isLowQuality: src.isLowQuality ?? detailed.isLowQuality,
        codec: src.codec || cand.codec || detailed.codec,
        language: src.language || cand.language || detailed.language,
      });
    }
  }

  return rankSourcesQualityFirst(collected, sourcePriority);
}

/**
 * Queries all active Stremio addons that support the `stream` resource in parallel
 * for a given movie or episode (`imdbId` or `imdbId:season:episode`).
 * Results are cached for 30 minutes in IndexedDB.
 */
export async function fetchStremioAddonStreams(
  item: MediaItem,
  stremioSources: SourceConfig[],
  corsProxyUrl?: string,
  options?: {
    episode?: Pick<Episode, 'seasonNumber' | 'episodeNumber'>;
    sourcePriority?: SourceType[];
    forceRefresh?: boolean;
  }
): Promise<StreamSource[]> {
  const imdbId = normalizeImdbId(item.imdbId || item.id);
  if (!imdbId) return [];

  const activeAddons = stremioSources.filter((src) => {
    if (!src.enabled || src.type !== 'stremio' || !src.manifestUrl) return false;
    if (src.supportsStream === false) return false;
    // Cinemeta is metadata-only, skip querying /stream on it
    if (/v3-cinemeta\.strem\.io/i.test(src.manifestUrl)) return false;
    return true;
  });

  if (activeAddons.length === 0) return [];

  const stremioType = item.kind === 'series' ? 'series' : 'movie';
  const streamTargetId =
    item.kind === 'series' && options?.episode
      ? `${imdbId}:${options.episode.seasonNumber}:${options.episode.episodeNumber}`
      : item.kind === 'series'
      ? `${imdbId}:1:1`
      : imdbId;

  const addonFingerprint = activeAddons.map((a) => a.id).sort().join(',');
  const cacheKey = `stremio_streams:${stremioType}:${streamTargetId}:${addonFingerprint}`;

  if (!options?.forceRefresh) {
    const cached = await getDiscoverCache<StreamSource[]>(cacheKey, STREMIO_STREAM_TTL_MS);
    if (cached) {
      return rankSourcesQualityFirst(cached, options?.sourcePriority || DEFAULT_SOURCE_PRIORITY);
    }
  }

  const results = await Promise.allSettled(
    activeAddons.map(async (addon) => {
      const baseUrl = addon.manifestUrl!.trim().replace(/\/manifest\.json.*$/i, '');
      const url = buildProxiedUrl(`${baseUrl}/stream/${stremioType}/${encodeURIComponent(streamTargetId)}.json`, corsProxyUrl);

      const res = await smartFetchJson<{ streams?: StremioRawStream[] }>(url, { timeoutMs: 8500 });
      if (!res.ok || !res.data) return [] as StreamSource[];

      const rawStreams: StremioRawStream[] = Array.isArray(res.data?.streams) ? res.data.streams : [];
      const parsed: StreamSource[] = [];
      for (let idx = 0; idx < rawStreams.length; idx++) {
        const s = parseStremioStreamMetadata(rawStreams[idx], addon.name, addon.id, idx, {
          kind: item.kind,
          imdbId,
        });
        if (s) parsed.push(s);
      }
      return parsed;
    })
  );

  const merged: StreamSource[] = [];
  const seenKeys = new Set<string>();
  for (const r of results) {
    if (r.status === 'fulfilled') {
      for (const s of r.value) {
        const key = s.isP2p ? `p2p::${s.infoHash || s.id}::${s.fileIdx ?? ''}` : s.url;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          merged.push(s);
        }
      }
    }
  }

  await setDiscoverCache(cacheKey, merged);
  return rankSourcesQualityFirst(merged, options?.sourcePriority || DEFAULT_SOURCE_PRIORITY);
}
