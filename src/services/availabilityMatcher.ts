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

function normalizeImdb(id?: string): string | null {
  if (!id) return null;
  const m = id.trim().toLowerCase().match(/tt\d{5,}/);
  return m ? m[0] : null;
}

function isYearCompatible(yearA?: number, yearB?: number): boolean {
  if (!yearA || !yearB || yearA < 1900 || yearB < 1900) return true;
  return Math.abs(yearA - yearB) <= 1;
}

function titlesMatch(target: Pick<MediaItem, 'title' | 'originalTitle'>, candidate: Pick<MediaItem, 'title' | 'originalTitle'>): boolean {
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

export interface LocalMatchIndex {
  byImdb: Map<string, MediaItem[]>;
  byTmdb: Map<number, MediaItem[]>;
  byTitleKey: Map<string, MediaItem[]>;
}

/**
 * Builds an O(1) lookup index over user's imported media (Plex, IPTV VOD, Own Catalog, Stremio)
 * so cross-matching hundreds of catalog cards is instantaneous without lagging the UI.
 */
export function buildLocalMediaIndex(userMedia: MediaItem[]): LocalMatchIndex {
  const byImdb = new Map<string, MediaItem[]>();
  const byTmdb = new Map<number, MediaItem[]>();
  const byTitleKey = new Map<string, MediaItem[]>();

  for (const item of userMedia) {
    if (!item.sources || item.sources.length === 0) continue;

    const imdb = normalizeImdb(item.imdbId || item.id);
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

  return { byImdb, byTmdb, byTitleKey };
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
  const index = Array.isArray(indexOrList) ? buildLocalMediaIndex(indexOrList) : indexOrList;
  const matchedCandidates = new Set<MediaItem>();

  const targetImdb = normalizeImdb(target.imdbId || target.id);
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

  const titleKeys = [
    normalizeTitleForMatch(target.title),
    target.originalTitle ? normalizeTitleForMatch(target.originalTitle) : '',
  ].filter(Boolean);

  for (const key of titleKeys) {
    for (const item of index.byTitleKey.get(key) || []) {
      if (item.kind !== target.kind) continue;
      if (isYearCompatible(target.year, item.year) && titlesMatch(target, item)) {
        matchedCandidates.add(item);
      }
    }
  }

  const collected: StreamSource[] = [...(target.sources || [])];
  const seenKey = new Set<string>(collected.map((s) => `${s.sourceId}::${s.url}`));

  for (const cand of matchedCandidates) {
    for (const src of cand.sources) {
      const dedupeKey = `${src.sourceId}::${src.url}`;
      if (seenKey.has(dedupeKey)) continue;
      seenKey.add(dedupeKey);

      // Re-inspect quality if raw title or server label carries richer HDR/CAM info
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
  const imdbId = normalizeImdb(item.imdbId || item.id);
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
