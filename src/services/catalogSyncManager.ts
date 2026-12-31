import type {
  CatalogSyncProviderState,
  EpgProgram,
  LiveChannel,
  MediaItem,
  SourceConfig,
  UserProfile,
} from '../types/media';
import { syncIptvSource, syncPlexSource, syncStremioSource } from './sourceConnectors';
import type { SyncPlexServerFullResult } from './plexCatalogEngine';

export const MIN_AUTO_SYNC_INTERVAL_MS = 2 * 60 * 1000; // 2 minutes deduplication window
export const EPG_PAST_WINDOW_HOURS = 12;
export const EPG_FUTURE_WINDOW_HOURS = 48;

export interface IncrementalDiffResult<T> {
  merged: T[];
  addedCount: number;
  updatedCount: number;
  removedCount: number;
  unchangedCount: number;
}

export interface ProviderSyncOutcome {
  sourceId: string;
  ok: boolean;
  offline: boolean;
  skipped?: boolean;
  media?: MediaItem[];
  channels?: LiveChannel[];
  epg?: EpgProgram[];
  addedCount: number;
  updatedCount: number;
  removedCount: number;
  plexSyncResult?: SyncPlexServerFullResult;
  error?: string;
  syncedAt: number;
}

export interface SyncRunSummary {
  startedAt: number;
  finishedAt: number;
  isManual: boolean;
  outcomes: ProviderSyncOutcome[];
  providerStates: Record<string, CatalogSyncProviderState>;
}

function mediaItemFingerprint(item: MediaItem): string {
  const srcSig = item.sources
    .map((s) => `${s.sourceId}:${s.quality}:${s.url.slice(-24)}`)
    .join('|');
  return `${item.kind}|${item.title}|${item.year}|${item.imdbId || ''}|${item.tmdbId || ''}|${item.poster || ''}|${item.episodes?.length || 0}|${srcSig}`;
}

function channelFingerprint(ch: LiveChannel): string {
  return `${ch.name}|${ch.group}|${ch.quality}|${ch.epgId || ''}|${ch.logo || ''}|${ch.streamUrl.slice(-24)}`;
}

/**
 * Computes an incremental diff for a single provider's media items so unchanged items
 * preserve existing TMDB enrichment/metadata and only changed/added/removed records mutate.
 */
export function computeIncrementalMediaDiff(
  existingAll: MediaItem[],
  incomingForSource: MediaItem[],
  sourceId: string
): IncrementalDiffResult<MediaItem> {
  const otherProviders: MediaItem[] = [];
  const prevById = new Map<string, MediaItem>();

  for (const item of existingAll) {
    const belongsExclusively = item.sources.length > 0 && item.sources.every((s) => s.sourceId === sourceId);
    if (belongsExclusively) {
      prevById.set(item.id, item);
    } else {
      otherProviders.push(item);
    }
  }

  let addedCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;
  const seenIds = new Set<string>();
  const nextForSource: MediaItem[] = [];

  for (const incoming of incomingForSource) {
    seenIds.add(incoming.id);
    const prev = prevById.get(incoming.id);
    if (!prev) {
      addedCount++;
      nextForSource.push(incoming);
    } else if (mediaItemFingerprint(prev) === mediaItemFingerprint(incoming)) {
      unchangedCount++;
      nextForSource.push(prev);
    } else {
      updatedCount++;
      // Preserve existing TMDB/artwork enrichment if incoming lacks it
      nextForSource.push({
        ...incoming,
        imdbId: incoming.imdbId || prev.imdbId,
        tmdbId: incoming.tmdbId || prev.tmdbId,
        poster: incoming.poster || prev.poster,
        backdrop: incoming.backdrop || prev.backdrop,
        synopsis:
          incoming.synopsis && !/^disponible en /i.test(incoming.synopsis)
            ? incoming.synopsis
            : prev.synopsis,
        tmdbEnriched: prev.tmdbEnriched || incoming.tmdbEnriched,
      });
    }
  }

  let removedCount = 0;
  for (const prevId of prevById.keys()) {
    if (!seenIds.has(prevId)) removedCount++;
  }

  return {
    merged: [...otherProviders, ...nextForSource],
    addedCount,
    updatedCount,
    removedCount,
    unchangedCount,
  };
}

/**
 * Computes an incremental diff for a single provider's Live TV channels.
 */
export function computeIncrementalChannelDiff(
  existingAll: LiveChannel[],
  incomingForSource: LiveChannel[],
  sourceId: string
): IncrementalDiffResult<LiveChannel> {
  const otherProviders: LiveChannel[] = [];
  const prevById = new Map<string, LiveChannel>();

  for (const ch of existingAll) {
    if (ch.sourceId === sourceId) prevById.set(ch.id, ch);
    else otherProviders.push(ch);
  }

  let addedCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;
  const seenIds = new Set<string>();
  const nextForSource: LiveChannel[] = [];

  for (const incoming of incomingForSource) {
    seenIds.add(incoming.id);
    const prev = prevById.get(incoming.id);
    if (!prev) {
      addedCount++;
      nextForSource.push(incoming);
    } else if (channelFingerprint(prev) === channelFingerprint(incoming)) {
      unchangedCount++;
      nextForSource.push(prev);
    } else {
      updatedCount++;
      nextForSource.push(incoming);
    }
  }

  let removedCount = 0;
  for (const prevId of prevById.keys()) {
    if (!seenIds.has(prevId)) removedCount++;
  }

  return {
    merged: [...otherProviders, ...nextForSource],
    addedCount,
    updatedCount,
    removedCount,
    unchangedCount,
  };
}

/**
 * Keeps XMLTV EPG strictly within the -12h to +48h window around `nowMs`,
 * keeping memory lean while supporting catch-up (-12h) and 2-day TV Guide (+48h).
 */
export function filterEpgWindowSpain(
  programs: EpgProgram[],
  visibleChannelKeys?: Set<string>,
  nowMs: number = Date.now(),
  pastHours: number = EPG_PAST_WINDOW_HOURS,
  futureHours: number = EPG_FUTURE_WINDOW_HOURS
): EpgProgram[] {
  const minTime = nowMs - pastHours * 3_600_000;
  const maxTime = nowMs + futureHours * 3_600_000;
  const out: EpgProgram[] = [];
  for (let i = 0; i < programs.length; i++) {
    const p = programs[i];
    if (p.endTime < minTime || p.startTime > maxTime) continue;
    if (visibleChannelKeys && visibleChannelKeys.size > 0 && !visibleChannelKeys.has(p.channelId)) {
      continue;
    }
    out.push(p);
  }
  return out;
}

/**
 * Prioritizes lazy Xtream `get_series_info` hydration without flooding the provider:
 * 1. Series currently in progress ("Continuar viendo")
 * 2. Series in user's Watchlist / Favorites
 * 3. Recently added series
 * 4. Rotating batch of remaining series
 */
export function prioritizeXtreamSeriesQueue(
  seriesItems: MediaItem[],
  profile: Pick<UserProfile, 'progress' | 'watchlistIds' | 'history'>,
  maxBatchSize = 25,
  rotationOffset = 0
): MediaItem[] {
  const xtreamOnly = seriesItems.filter(
    (s) => s.kind === 'series' && s.xtreamSeriesMeta && (!s.episodes || s.episodes.length === 0)
  );
  if (xtreamOnly.length <= maxBatchSize) return xtreamOnly;

  const watchSet = new Set(profile.watchlistIds || []);
  const historySet = new Set((profile.history || []).map((h) => h.mediaId));

  const tier1: MediaItem[] = [];
  const tier2: MediaItem[] = [];
  const tier3: MediaItem[] = [];
  const rest: MediaItem[] = [];

  for (const s of xtreamOnly) {
    const prog = profile.progress[s.id];
    if (prog && !prog.completed) {
      tier1.push(s);
    } else if (watchSet.has(s.id) || historySet.has(s.id)) {
      tier2.push(s);
    } else if (s.addedAt > Date.now() - 14 * 86_400_000) {
      tier3.push(s);
    } else {
      rest.push(s);
    }
  }

  const prioritized = [...tier1, ...tier2, ...tier3];
  if (prioritized.length >= maxBatchSize) {
    return prioritized.slice(0, maxBatchSize);
  }

  const remainingSlots = maxBatchSize - prioritized.length;
  const start = rest.length > 0 ? rotationOffset % rest.length : 0;
  for (let i = 0; i < Math.min(remainingSlots, rest.length); i++) {
    prioritized.push(rest[(start + i) % rest.length]);
  }
  return prioritized;
}

/**
 * Formats an epoch timestamp in Spain timezone (`Europe/Madrid`, 24h HH:mm).
 */
const SPAIN_TIME_FMT = new Intl.DateTimeFormat('es-ES', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'Europe/Madrid',
});

const SPAIN_DAY_FMT = new Intl.DateTimeFormat('es-ES', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'Europe/Madrid',
});

export function formatTimeMadrid(epochMs: number): string {
  return SPAIN_TIME_FMT.format(new Date(epochMs));
}

export function formatDayMadrid(epochMs: number): string {
  return SPAIN_DAY_FMT.format(new Date(epochMs));
}

/**
 * Stateful, non-blocking CatalogSyncManager:
 * - Deduplicates automatic startup/resume syncs
 * - Never blocks local catalog rendering
 * - Preserves last valid catalog when any provider is unreachable/offline
 */
export class CatalogSyncManager {
  private inFlight = new Set<string>();
  private lastRunBySource = new Map<string, number>();

  isSyncing(sourceId?: string): boolean {
    if (sourceId) return this.inFlight.has(sourceId);
    return this.inFlight.size > 0;
  }

  shouldSkipAutoSync(sourceId: string, nowMs = Date.now(), minIntervalMs = MIN_AUTO_SYNC_INTERVAL_MS): boolean {
    if (this.inFlight.has(sourceId)) return true;
    const last = this.lastRunBySource.get(sourceId);
    return Boolean(last && nowMs - last < minIntervalMs);
  }

  async syncSources(options: {
    sources: SourceConfig[];
    existingMedia: MediaItem[];
    existingChannels: LiveChannel[];
    existingEpg: EpgProgram[];
    corsProxyUrl?: string;
    force?: boolean;
    customSyncSource?: (source: SourceConfig) => Promise<{
      ok: boolean;
      media: MediaItem[];
      channels: LiveChannel[];
      epg: EpgProgram[];
      message: string;
    }>;
    onProviderStateChange?: (state: CatalogSyncProviderState) => void;
    onProviderDataReady?: (outcome: ProviderSyncOutcome) => void;
  }): Promise<SyncRunSummary> {
    const startedAt = Date.now();
    const activeSources = options.sources.filter(
      (s) => s.enabled && (s.type === 'plex' || s.type === 'iptv' || s.type === 'stremio') && !s.id.startsWith('demo-')
    );

    const providerStates: Record<string, CatalogSyncProviderState> = {};
    const outcomes: ProviderSyncOutcome[] = [];

    const tasks = activeSources.map(async (source): Promise<ProviderSyncOutcome> => {
      if (!options.force && this.shouldSkipAutoSync(source.id, startedAt)) {
        const skippedState: CatalogSyncProviderState = {
          sourceId: source.id,
          sourceType: source.type,
          name: source.name,
          status: 'ok',
          lastSyncedAt: this.lastRunBySource.get(source.id) || source.lastSyncedAt,
          itemCount: source.itemCount,
        };
        providerStates[source.id] = skippedState;
        return {
          sourceId: source.id,
          ok: true,
          offline: false,
          skipped: true,
          addedCount: 0,
          updatedCount: 0,
          removedCount: 0,
          syncedAt: Date.now(),
        };
      }

      this.inFlight.add(source.id);
      const syncingState: CatalogSyncProviderState = {
        sourceId: source.id,
        sourceType: source.type,
        name: source.name,
        status: 'syncing',
        lastSyncedAt: source.lastSyncedAt,
        itemCount: source.itemCount,
      };
      providerStates[source.id] = syncingState;
      options.onProviderStateChange?.(syncingState);

      try {
        let fetchedMedia: MediaItem[] | undefined;
        let fetchedChannels: LiveChannel[] | undefined;
        let fetchedEpg: EpgProgram[] | undefined;
        let plexSyncResult: SyncPlexServerFullResult | undefined;

        if (options.customSyncSource) {
          const res = await options.customSyncSource(source);
          if (!res.ok) throw new Error(res.message || `Proveedor ${source.name} no accesible`);
          fetchedMedia = res.media;
          fetchedChannels = res.channels;
          fetchedEpg = res.epg;
        } else if (source.type === 'plex') {
          const res = await syncPlexSource(source, options.corsProxyUrl);
          plexSyncResult = res.plexSyncResult;
          if (!res.ok) {
            if (plexSyncResult?.serverRevoked) {
              // Revocation must still propagate so revoked items are hidden immediately
              const revOutcome: ProviderSyncOutcome = {
                sourceId: source.id,
                ok: false,
                offline: false,
                addedCount: 0,
                updatedCount: 0,
                removedCount: 0,
                plexSyncResult,
                error: res.message,
                syncedAt: Date.now(),
              };
              options.onProviderDataReady?.(revOutcome);
            }
            throw new Error(res.message || 'Servidor Plex no accesible');
          }
          fetchedMedia = res.media;
        } else if (source.type === 'iptv') {
          const res = await syncIptvSource(source, options.corsProxyUrl);
          if (!res.ok) throw new Error(res.message || 'Proveedor IPTV sin respuesta');
          fetchedMedia = res.media;
          fetchedChannels = res.channels;
          fetchedEpg = res.epg;
        } else if (source.type === 'stremio') {
          const res = await syncStremioSource(source, options.corsProxyUrl);
          if (!res.ok) throw new Error(res.message || 'Addon Stremio sin respuesta');
          fetchedMedia = res.media;
        } else {
          const okNow = Date.now();
          this.lastRunBySource.set(source.id, okNow);
          const okState: CatalogSyncProviderState = {
            sourceId: source.id,
            sourceType: source.type,
            name: source.name,
            status: 'ok',
            lastSyncedAt: okNow,
            itemCount: source.itemCount,
          };
          providerStates[source.id] = okState;
          options.onProviderStateChange?.(okState);
          return {
            sourceId: source.id,
            ok: true,
            offline: false,
            addedCount: 0,
            updatedCount: 0,
            removedCount: 0,
            syncedAt: okNow,
          };
        }

        const now = Date.now();
        this.lastRunBySource.set(source.id, now);

        const mediaDiff = fetchedMedia
          ? computeIncrementalMediaDiff(options.existingMedia, fetchedMedia, source.id)
          : null;
        const chDiff = fetchedChannels
          ? computeIncrementalChannelDiff(options.existingChannels, fetchedChannels, source.id)
          : null;

        const outcome: ProviderSyncOutcome = {
          sourceId: source.id,
          ok: true,
          offline: false,
          media: fetchedMedia,
          channels: fetchedChannels,
          epg: fetchedEpg ? filterEpgWindowSpain(fetchedEpg, undefined, now) : undefined,
          addedCount: (mediaDiff?.addedCount || 0) + (chDiff?.addedCount || 0),
          updatedCount: (mediaDiff?.updatedCount || 0) + (chDiff?.updatedCount || 0),
          removedCount: (mediaDiff?.removedCount || 0) + (chDiff?.removedCount || 0),
          plexSyncResult,
          syncedAt: now,
        };

        const okState: CatalogSyncProviderState = {
          sourceId: source.id,
          sourceType: source.type,
          name: source.name,
          status: 'ok',
          lastSyncedAt: now,
          itemCount: (fetchedMedia?.length || 0) + (fetchedChannels?.length || 0),
        };
        providerStates[source.id] = okState;
        options.onProviderStateChange?.(okState);
        options.onProviderDataReady?.(outcome);
        return outcome;
      } catch (err) {
        // RESILIENCE: Never wipe existing local data! Mark provider offline/unreachable and keep last valid catalog.
        const msg = err instanceof Error ? err.message : 'Proveedor temporalmente no disponible';
        const offlineState: CatalogSyncProviderState = {
          sourceId: source.id,
          sourceType: source.type,
          name: source.name,
          status: 'offline',
          lastSyncedAt: source.lastSyncedAt,
          lastError: msg,
          itemCount: source.itemCount,
        };
        providerStates[source.id] = offlineState;
        options.onProviderStateChange?.(offlineState);
        return {
          sourceId: source.id,
          ok: false,
          offline: true,
          addedCount: 0,
          updatedCount: 0,
          removedCount: 0,
          error: msg,
          syncedAt: Date.now(),
        };
      } finally {
        this.inFlight.delete(source.id);
      }
    });

    const settled = await Promise.all(tasks);
    outcomes.push(...settled);

    return {
      startedAt,
      finishedAt: Date.now(),
      isManual: Boolean(options.force),
      outcomes,
      providerStates,
    };
  }
}

export const catalogSyncManager = new CatalogSyncManager();
