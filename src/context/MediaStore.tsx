import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildDynamicDemoEpg,
  createInitialProfiles,
  DEMO_CHANNELS,
  DEMO_SOURCES,
} from '../data/demoCatalog';
import {
  clearCatalogDb,
  clearDiscoverCache,
  clearTmdbCache,
  invalidateLegacyEnglishCatalogCache,
  loadCatalogFromDb,
  saveCatalogSliceToDb,
  saveCatalogToDb,
} from '../services/catalogDb';
import {
  loadDiscoverCatalog,
  resolveEffectiveTmdbKey,
  type DiscoverCatalogBundle,
} from '../services/catalogService';
import { cleanTmdbKey, DEFAULT_LANGUAGE, DEFAULT_REGION } from '../services/tmdbService';
import {
  buildLocalMediaIndex,
  matchLocalItemsForTarget,
  matchLocalSourcesForItem,
  mergeEpisodesAcrossSources,
  normalizeImdbId,
} from '../services/availabilityMatcher';
import {
  catalogSyncManager,
  computeIncrementalChannelDiff,
  computeIncrementalMediaDiff,
  filterEpgWindowSpain,
} from '../services/catalogSyncManager';
import {
  groupLiveChannelVersions,
  isAdultIptvCategory,
  unifyCatalogWithMatchingEngine,
} from '../services/mediaMatchingEngine';
import {
  decidePlayback,
  rankSourcesStrictHierarchy,
  STRICT_PROVIDER_ORDER,
  type PlaybackDecision,
} from '../services/playbackDecisionEngine';
import {
  buildCredentialFreeBackup,
  mergeContinueWatchingProgress,
  mergeRemoteVaultIntoLocal,
  type SyncedVaultPayload,
} from '../services/cloudSyncService';
import type { StremioLibraryMergePayload } from '../services/stremioAuthService';
import {
  buildPlexAccountScope,
  reconcilePlexCatalogGeneration,
  type SyncPlexServerFullResult,
} from '../services/plexCatalogEngine';
import {
  computePlexLibraryAudit,
  locateTitleAcrossPipeline,
  type PlexLibraryAuditRow,
  type TitlePipelineTrace,
} from '../services/plexDiagnostics';
import type {
  AppSettings,
  CatalogDbPayload,
  CatalogSyncProviderState,
  ChannelCustomization,
  EpgProgram,
  GroupCustomization,
  LightweightPrefsState,
  LiveChannel,
  ManualMatchOverride,
  MediaItem,
  PersistedState,
  PlexAccountState,
  PlexServerSyncReport,
  SourceConfig,
  StreamSource,
  StremioAccountState,
  TvReminder,
  UserProfile,
  WatchProgress,
} from '../types/media';
import {
  type ContentGroupInfo,
  getMediaItemIptvGroup,
  resolveLiveChannels,
  summarizeMediaIptvGroups,
  type ResolvedChannel,
  validateBackupPayload,
} from '../utils/mediaParsers';

const PREFS_STORAGE_KEY = 'omnistream_prefs_v3';
const LEGACY_V2_STORAGE_KEY = 'omnistream_prefs_v2';
const LEGACY_V1_STORAGE_KEY = 'omnistream_state_v1';

const REMOVED_LEGACY_DEMO_SOURCE_IDS = new Set([
  'demo-plex-home',
  'demo-stremio-cinema',
  'demo-catalog-nas',
]);

const REMOVED_LEGACY_DEMO_MEDIA_IDS = new Set([
  'mov-orion',
  'mov-atlantic',
  'mov-crystal',
  'mov-alpine',
  'mov-arctic',
  'mov-bigbuck',
  'mov-sintel',
  'mov-steel',
  'mov-elephants',
  'mov-valle',
  'ser-kyoto',
  'ser-orbital',
  'ser-planeta',
  'ser-peques',
  'ser-ginebra',
]);

export const DEFAULT_HOME_ROW_ORDER: string[] = [
  'continue_watching',
  'up_next',
  'recent_channels',
  'favorite_channels',
  'recent_movies',
  'recent_series',
  'plex_new',
  'iptv_new',
  'popular_movies',
  'popular_series',
  'documentaries',
  'top_rated',
  'collections',
  'because_you_watched',
  'mylist',
];

const DEFAULT_SETTINGS: AppSettings = {
  appName: 'OmniStream',
  corsProxyUrl: '',
  tmdbApiKey: '',
  region: 'ES',
  language: 'es-ES',
  showDemoCatalog: false,
  hideEmptyGroups: false,
  hideDuplicateChannels: true,
  groupChannelVersions: true,
  hideAdultIptv: true,
  subtitlesEnabledByDefault: false,
  castilianIptvCategories: [],
  homeRowOrder: [...DEFAULT_HOME_ROW_ORDER],
  hiddenHomeRows: [],
  channelSortMode: 'default',
  groupSortMode: 'default',
  sourcePriority: [...STRICT_PROVIDER_ORDER],
  preferredStreamFormat: 'auto',
  defaultEpgOffsetHours: 0,
  autoPlayNextEpisode: true,
  autoSkipIntro: false,
  hideWatchedInHome: false,
  startScreen: 'home',
  lastActiveTab: 'home',
  onlyAvailableContent: false,
  bufferProfile: 'auto',
  performanceMode: 'auto',
  mobileDataSaver: false,
  seekStepSeconds: 15,
  upNextCountdownSeconds: 10,
  completionThresholdPct: 90,
  hideEpisodeSpoilers: false,
  subtitleStyle: {
    size: 'md',
    color: 'white',
    background: 'semi',
    offsetSec: 0,
  },
};

function sanitizeLegacyProfile(profile: UserProfile): UserProfile {
  const cleanProgress: Record<string, WatchProgress> = {};
  for (const [k, v] of Object.entries(profile.progress || {})) {
    if (!REMOVED_LEGACY_DEMO_MEDIA_IDS.has(k)) {
      cleanProgress[k] = v;
    }
  }
  return {
    ...profile,
    watchlistIds: (profile.watchlistIds || []).filter((id) => !REMOVED_LEGACY_DEMO_MEDIA_IDS.has(id)),
    watchedMediaIds: (profile.watchedMediaIds || []).filter((id) => !REMOVED_LEGACY_DEMO_MEDIA_IDS.has(id)),
    progress: cleanProgress,
    collections: (profile.collections || [])
      .map((c) => ({
        ...c,
        mediaIds: (c.mediaIds || []).filter((id) => !REMOVED_LEGACY_DEMO_MEDIA_IDS.has(id)),
      }))
      .filter((c) => c.mediaIds.length > 0 || !c.id.startsWith('col-')),
    history: (profile.history || []).filter((h) => !REMOVED_LEGACY_DEMO_MEDIA_IDS.has(h.mediaId)),
  };
}

function createDefaultPrefs(): LightweightPrefsState {
  const profiles = createInitialProfiles();
  return {
    version: 3,
    settings: { ...DEFAULT_SETTINGS },
    activeProfileId: profiles[0].id,
    profiles,
    sources: DEMO_SOURCES,
    channelOrder: DEMO_CHANNELS.map((c) => c.id),
    groupOrder: ['Cine', 'Deportes', 'Noticias', 'Documentales', 'Infantil', 'Cultura y Música'],
    channelCustomizations: {
      'ch-cine-estrenos': { watchCount: 14, lastWatchedAt: Date.now() - 300_000 },
      'ch-deportes-1': { watchCount: 11, lastWatchedAt: Date.now() - 900_000 },
      'ch-doc-natura': { watchCount: 8, lastWatchedAt: Date.now() - 1800_000 },
    },
    groupCustomizations: {},
    hiddenMovieGroups: [],
    hiddenSeriesGroups: [],
    favoriteChannelLists: [
      {
        id: 'fav-general',
        name: 'Favoritos',
        channelIds: ['ch-cine-estrenos', 'ch-deportes-1', 'ch-doc-natura', 'ch-noticias-24'],
      },
      {
        id: 'fav-finde',
        name: 'Fin de Semana',
        channelIds: ['ch-cine-estrenos', 'ch-cine-autor', 'ch-deportes-motor', 'ch-musica-concierto'],
      },
    ],
    lastChannelId: 'ch-cine-estrenos',
    previousChannelId: 'ch-deportes-1',
  };
}

function compactGroupCustomizations(
  customs: Record<string, GroupCustomization> | undefined
): Record<string, GroupCustomization> {
  if (!customs || typeof customs !== 'object') return {};
  const out: Record<string, GroupCustomization> = {};
  for (const [k, v] of Object.entries(customs)) {
    if (v && (v.hidden === true || (typeof v.customName === 'string' && v.customName.trim().length > 0))) {
      out[k] = v;
    }
  }
  return out;
}

function loadInitialPrefs(): { prefs: LightweightPrefsState; legacyCatalog?: CatalogDbPayload } {
  try {
    const rawV3 = localStorage.getItem(PREFS_STORAGE_KEY);
    if (rawV3) {
      const parsed = JSON.parse(rawV3) as LightweightPrefsState;
      if (parsed && parsed.settings && Array.isArray(parsed.profiles) && parsed.profiles.length > 0) {
        return {
          prefs: {
            ...createDefaultPrefs(),
            ...parsed,
            // Recover cleanly if a previous version stuffed thousands of channel IDs into localStorage
            channelOrder:
              Array.isArray(parsed.channelOrder) && parsed.channelOrder.length <= 500
                ? parsed.channelOrder
                : [],
            groupOrder:
              Array.isArray(parsed.groupOrder) && parsed.groupOrder.length <= 300
                ? parsed.groupOrder
                : [],
            groupCustomizations: compactGroupCustomizations(parsed.groupCustomizations),
            hiddenMovieGroups: Array.isArray(parsed.hiddenMovieGroups) ? parsed.hiddenMovieGroups : [],
            hiddenSeriesGroups: Array.isArray(parsed.hiddenSeriesGroups) ? parsed.hiddenSeriesGroups : [],
            settings: { ...DEFAULT_SETTINGS, ...parsed.settings },
          },
        };
      }
    }

    // Migrate cleanly from v2 while removing legacy fake movie demo sources & IDs
    const rawV2 = localStorage.getItem(LEGACY_V2_STORAGE_KEY);
    if (rawV2) {
      const parsed = JSON.parse(rawV2) as LightweightPrefsState;
      if (parsed && parsed.settings && Array.isArray(parsed.profiles) && parsed.profiles.length > 0) {
        const cleanedSources = (parsed.sources || []).filter(
          (s) => !REMOVED_LEGACY_DEMO_SOURCE_IDS.has(s.id)
        );
        return {
          prefs: {
            ...createDefaultPrefs(),
            ...parsed,
            version: 3,
            sources: cleanedSources.length ? cleanedSources : DEMO_SOURCES,
            profiles: parsed.profiles.map(sanitizeLegacyProfile),
            settings: {
              ...DEFAULT_SETTINGS,
              ...parsed.settings,
              sourcePriority: [...STRICT_PROVIDER_ORDER],
            },
          },
        };
      }
    }

    const rawLegacy = localStorage.getItem(LEGACY_V1_STORAGE_KEY);
    if (rawLegacy) {
      const legacy = JSON.parse(rawLegacy) as PersistedState;
      if (legacy && legacy.settings && Array.isArray(legacy.profiles) && legacy.profiles.length > 0) {
        const { customMedia = [], customChannels = [], customEpg = [], ...rest } = legacy;
        const cleanedSources = (rest.sources || []).filter(
          (s) => !REMOVED_LEGACY_DEMO_SOURCE_IDS.has(s.id)
        );
        return {
          prefs: {
            ...createDefaultPrefs(),
            ...rest,
            version: 3,
            sources: cleanedSources.length ? cleanedSources : DEMO_SOURCES,
            profiles: rest.profiles.map(sanitizeLegacyProfile),
            settings: {
              ...DEFAULT_SETTINGS,
              ...legacy.settings,
              sourcePriority: [...STRICT_PROVIDER_ORDER],
            },
          },
          legacyCatalog:
            customMedia.length || customChannels.length || customEpg.length
              ? { customMedia, customChannels, customEpg }
              : undefined,
        };
      }
    }
  } catch {
    // fallback to defaults
  }
  return { prefs: createDefaultPrefs() };
}

interface MediaStoreValue {
  state: PersistedState;
  catalogReady: boolean;
  discoverLoading: boolean;
  discoverEngine: 'tmdb' | 'cinemeta';
  hasTmdbKey: boolean;
  discoverError: string | null;
  discoverNotice: string | null;
  refreshDiscoverCatalog: (force?: boolean) => Promise<void>;
  activeProfile: UserProfile;
  allMedia: MediaItem[];
  movies: MediaItem[];
  series: MediaItem[];
  trendingMovies: MediaItem[];
  trendingSeries: MediaItem[];
  nowPlayingMovies: MediaItem[];
  topRatedMedia: MediaItem[];
  upcomingMedia: MediaItem[];
  liveChannels: ResolvedChannel[];
  recentlyWatchedChannels: ResolvedChannel[];
  favoriteChannels: ResolvedChannel[];
  allChannelsIncludingHidden: ResolvedChannel[];
  allGroups: Array<{ key: string; name: string; hidden: boolean; count: number }>;
  allMovieGroups: ContentGroupInfo[];
  allSeriesGroups: ContentGroupInfo[];
  epgPrograms: EpgProgram[];
  epgByChannel: Map<string, EpgProgram[]>;
  previousChannel: ResolvedChannel | undefined;
  /** Non-blocking incremental background sync state */
  isBackgroundSyncing: boolean;
  lastCatalogSyncAt?: number;
  providerSyncState: Record<string, CatalogSyncProviderState>;
  triggerIncrementalSync: (force?: boolean) => Promise<void>;
  /** Ranks sources by strict hierarchy: Confirmed Castilian -> 1. Plex -> 2. IPTV -> 3. Stremio -> Resolution */
  getSmartOrderedSources: (sources: StreamSource[], itemHint?: { title?: string; iptvGroup?: string }) => StreamSource[];
  /** Full playback decision with recommendation, failover chain, and exact Plex/IPTV/Stremio statuses */
  decidePlaybackForMedia: (item: MediaItem, sources?: StreamSource[], stremioVerified?: boolean) => PlaybackDecision;
  /** Unified cross-provider progress lookup (matches by mediaId, imdbId, or tmdbId) */
  getUnifiedProgress: (item: Pick<MediaItem, 'id' | 'imdbId' | 'tmdbId'>) => WatchProgress | undefined;
  /** Persistent Level 7 manual identification overrides */
  addManualMatchOverride: (override: Omit<ManualMatchOverride, 'id' | 'createdAt'>) => void;
  removeManualMatchOverride: (overrideId: string) => void;
  setManualEpgBinding: (channelId: string, epgChannelId: string | null) => void;
  toggleCastilianIptvCategory: (categoryName: string) => void;
  rebuildUnifiedIndex: () => void;
  /** Cross-matches any real catalog/search title against user's local Plex/IPTV/Stremio libraries */
  matchItemSources: (item: MediaItem) => StreamSource[];
  /** Saves an opened/searched real catalog item into session memory so Watchlist & History resolve it */
  registerCatalogItem: (item: MediaItem) => void;
  // Profile & Settings actions
  updateSettings: (patch: Partial<AppSettings>) => void;
  updateHomeRowOrder: (order: string[]) => void;
  toggleHomeRowHidden: (rowId: string) => void;
  restoreDefaultHomeLayout: () => void;
  switchProfile: (profileId: string) => void;
  addProfile: (name: string, isKids: boolean) => void;
  // Library interactions
  toggleWatchlist: (mediaId: string) => void;
  toggleWatchedMedia: (mediaId: string) => void;
  toggleWatchedEpisode: (mediaId: string, episodeId: string, allSeriesEpisodeIds?: string[]) => void;
  markItemWatched: (mediaId: string, episodeId?: string, allSeriesEpisodeIds?: string[]) => void;
  markSeasonWatched: (mediaId: string, seasonEpisodeIds: string[], allSeriesEpisodeIds?: string[]) => void;
  markSeriesWatched: (mediaId: string, allSeriesEpisodeIds: string[], watched: boolean) => void;
  saveProgress: (progress: WatchProgress, allSeriesEpisodeIds?: string[]) => void;
  clearProgress: (mediaId: string) => void;
  // TV Reminders, Preferred Channel Version & Search History
  addTvReminder: (reminder: Omit<TvReminder, 'id' | 'createdAt'>) => void;
  removeTvReminder: (reminderId: string) => void;
  setPreferredChannelVersion: (channelId: string, versionChannelId: string) => void;
  addSearchHistory: (term: string) => void;
  clearSearchHistory: () => void;
  createCollection: (name: string) => string;
  deleteCollection: (collectionId: string) => void;
  toggleMediaInCollection: (collectionId: string, mediaId: string) => void;
  enrichMediaItem: (mediaId: string, patch: Partial<MediaItem>) => void;
  // Sources
  upsertSource: (source: SourceConfig) => void;
  deleteSource: (sourceId: string) => void;
  toggleSourceEnabled: (sourceId: string) => void;
  toggleSourceActiveInGuide: (sourceId: string) => void;
  importSourceData: (
    sourceId: string,
    payload: {
      media?: MediaItem[];
      channels?: LiveChannel[];
      epg?: EpgProgram[];
      statusMessage?: string;
      status?: 'ok' | 'warning' | 'error';
      supportsStream?: boolean;
      hiddenGroups?: string[];
      visibleGroups?: string[];
      hasHttpStreams?: boolean;
    }
  ) => void;
  addCustomMediaItems: (items: MediaItem[]) => void;
  // Plex & Stremio Account Integrations + Plex Local Diagnostics
  plexAuditRows: PlexLibraryAuditRow[];
  togglePlexSectionSelection: (sourceId: string, sectionKey: string) => void;
  locateTitleInPlex: (query: string) => TitlePipelineTrace;
  clearImageCacheOnly: () => Promise<void>;
  applyPlexSyncResults: (
    account: PlexAccountState,
    serverConfigs: SourceConfig[],
    mediaItems: MediaItem[],
    syncResults?: SyncPlexServerFullResult[]
  ) => void;
  disconnectPlexAccount: () => void;
  applyStremioSyncResults: (
    account: StremioAccountState,
    addonConfigs: SourceConfig[],
    libraryMerge?: StremioLibraryMergePayload
  ) => void;
  disconnectStremioAccount: () => void;
  // TiviMate Channel & Group Manager
  setChannelOrder: (order: string[]) => void;
  setGroupOrder: (order: string[]) => void;
  updateChannelCustomization: (channelId: string, patch: Partial<ChannelCustomization>) => void;
  updateGroupCustomization: (groupKey: string, patch: Partial<GroupCustomization>) => void;
  batchUpdateGroupVisibility: (updates: Record<string, boolean>) => void;
  batchUpdateChannelVisibility: (updates: Record<string, boolean>) => void;
  batchUpdateMovieGroupVisibility: (updates: Record<string, boolean>) => void;
  batchUpdateSeriesGroupVisibility: (updates: Record<string, boolean>) => void;
  recordChannelWatch: (channelId: string) => void;
  toggleFavoriteChannel: (channelId: string, listId?: string) => void;
  createFavoriteList: (name: string) => void;
  renameFavoriteList: (listId: string, name: string) => void;
  deleteFavoriteList: (listId: string) => void;
  // Backup & E2EE Cloud Merge
  exportConfigJson: () => string;
  exportSafeLayoutJson: () => string;
  importConfigJson: (jsonText: string) => { ok: boolean; error?: string };
  applyRemoteVault: (remote: SyncedVaultPayload) => void;
  resetAllData: () => void;
}

const MediaStoreContext = createContext<MediaStoreValue | null>(null);

export const MediaStoreProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const initialLoadRef = useRef(loadInitialPrefs());
  const [prefs, setPrefs] = useState<LightweightPrefsState>(initialLoadRef.current.prefs);
  const [catalog, setCatalog] = useState<CatalogDbPayload>({
    customMedia: initialLoadRef.current.legacyCatalog?.customMedia || [],
    customChannels: initialLoadRef.current.legacyCatalog?.customChannels || [],
    customEpg: initialLoadRef.current.legacyCatalog?.customEpg || [],
  });
  const [catalogReady, setCatalogReady] = useState(false);
  const [demoEpg] = useState<EpgProgram[]>(() => buildDynamicDemoEpg(Date.now()));
  const [epgClockTick, setEpgClockTick] = useState(() => Date.now());

  // Real auto-updating Discover Catalog state (Cinemeta / TMDB)
  const [discoverBundle, setDiscoverBundle] = useState<DiscoverCatalogBundle | null>(null);
  const [discoverLoading, setDiscoverLoading] = useState(true);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  const [sessionKnownMedia, setSessionKnownMedia] = useState<Record<string, MediaItem>>({});

  const effectiveTmdbKey = resolveEffectiveTmdbKey(prefs.settings.tmdbApiKey);
  const hasTmdbKey = Boolean(effectiveTmdbKey);

  // Hydrate heavy imported user catalogs asynchronously from IndexedDB on mount
  useEffect(() => {
    let active = true;
    const legacy = initialLoadRef.current.legacyCatalog;

    (async () => {
      const fromDb = await loadCatalogFromDb();
      if (!active) return;

      if (
        legacy &&
        fromDb.customMedia.length === 0 &&
        fromDb.customChannels.length === 0 &&
        fromDb.customEpg.length === 0
      ) {
        setCatalog(legacy);
        await saveCatalogToDb(legacy);
        try {
          localStorage.removeItem(LEGACY_V1_STORAGE_KEY);
        } catch {
          // ignore
        }
      } else {
        setCatalog(fromDb);
      }
      setCatalogReady(true);
    })();

    return () => {
      active = false;
    };
  }, []);

  const cacheMigrationDoneRef = useRef(false);
  const lastCatalogSignatureRef = useRef<string | null>(null);

  const refreshDiscoverCatalog = useCallback(
    async (force = false) => {
      setDiscoverLoading(true);
      setDiscoverError(null);
      try {
        if (!cacheMigrationDoneRef.current) {
          cacheMigrationDoneRef.current = true;
          await invalidateLegacyEnglishCatalogCache();
        }
        if (force) {
          await Promise.all([clearDiscoverCache(), clearTmdbCache()]);
          setSessionKnownMedia({});
        }
        const bundle = await loadDiscoverCatalog(
          {
            tmdbApiKey: prefs.settings.tmdbApiKey,
            region: prefs.settings.region || DEFAULT_REGION,
            language: prefs.settings.language || DEFAULT_LANGUAGE,
          },
          force
        );
        setDiscoverBundle(bundle);
      } catch (err) {
        setDiscoverError(
          err instanceof Error
            ? `No se pudo actualizar el catálogo real (${err.message}).`
            : 'No se pudo cargar el catálogo real en este momento.'
        );
      } finally {
        setDiscoverLoading(false);
      }
    },
    [prefs.settings.tmdbApiKey, prefs.settings.region, prefs.settings.language]
  );

  // Auto-load & auto-invalidate English/previous caches whenever TMDB key, region, or language changes
  useEffect(() => {
    const signature = `${effectiveTmdbKey}::${prefs.settings.region || DEFAULT_REGION}::${prefs.settings.language || DEFAULT_LANGUAGE}`;
    const isInitial = lastCatalogSignatureRef.current === null;
    const signatureChanged = !isInitial && lastCatalogSignatureRef.current !== signature;
    lastCatalogSignatureRef.current = signature;

    if (isInitial) {
      void refreshDiscoverCatalog(false);
      return;
    }

    if (signatureChanged) {
      // Short debounce so pasting or editing a TMDB key doesn't spam requests mid-edit
      const timer = window.setTimeout(() => {
        void refreshDiscoverCatalog(true);
      }, 300);
      return () => window.clearTimeout(timer);
    }
  }, [effectiveTmdbKey, prefs.settings.region, prefs.settings.language, refreshDiscoverCatalog]);

  // Non-blocking background sync state
  const [isBackgroundSyncing, setIsBackgroundSyncing] = useState(false);
  const [lastCatalogSyncAt, setLastCatalogSyncAt] = useState<number | undefined>(undefined);
  const [providerSyncState, setProviderSyncState] = useState<Record<string, CatalogSyncProviderState>>(
    () => initialLoadRef.current.prefs.providerSyncState || {}
  );
  const [indexRebuildNonce, setIndexRebuildNonce] = useState(0);

  // Refresh active EPG window every 5 minutes
  useEffect(() => {
    const timer = window.setInterval(() => setEpgClockTick(Date.now()), 300_000);
    return () => window.clearInterval(timer);
  }, []);

  // Sync ONLY lightweight preferences & profiles to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // ignore storage quota
    }
  }, [prefs]);

  // Persist heavy imported catalogs (M3U, VOD, EPG) asynchronously to IndexedDB:
  // Only write the slices whose reference actually changed, and defer slightly so UI transitions paint at 60fps first!
  const lastSavedCatalogRef = useRef<CatalogDbPayload | null>(null);
  useEffect(() => {
    if (!catalogReady) return;
    const prev = lastSavedCatalogRef.current;
    // On first hydration from IndexedDB, record references without re-writing everything right back
    if (!prev) {
      lastSavedCatalogRef.current = catalog;
      return;
    }
    const mediaChanged = prev.customMedia !== catalog.customMedia;
    const channelsChanged = prev.customChannels !== catalog.customChannels;
    const epgChanged = prev.customEpg !== catalog.customEpg;
    if (!mediaChanged && !channelsChanged && !epgChanged) return;

    const timer = window.setTimeout(() => {
      lastSavedCatalogRef.current = catalog;
      void (async () => {
        if (channelsChanged) {
          await saveCatalogSliceToDb('customChannels', catalog.customChannels);
        }
        if (mediaChanged) {
          await saveCatalogSliceToDb('customMedia', catalog.customMedia);
        }
        if (epgChanged) {
          await saveCatalogSliceToDb('customEpg', catalog.customEpg);
        }
      })();
    }, 450);

    return () => window.clearTimeout(timer);
  }, [catalog, catalogReady]);

  // Sync browser document title with customizable app name
  useEffect(() => {
    document.title = `${prefs.settings.appName || 'OmniStream'} — Centro Multimedia Unificado`;
  }, [prefs.settings.appName]);

  const state: PersistedState = useMemo(
    () => ({
      ...prefs,
      customMedia: catalog.customMedia,
      customChannels: catalog.customChannels,
      customEpg: catalog.customEpg,
    }),
    [prefs, catalog]
  );

  const activeProfile = useMemo(
    () => prefs.profiles.find((p) => p.id === prefs.activeProfileId) || prefs.profiles[0],
    [prefs.profiles, prefs.activeProfileId]
  );

  const enabledSourceIds = useMemo(
    () => new Set(prefs.sources.filter((s) => s.enabled).map((s) => s.id)),
    [prefs.sources]
  );

  const activeGuideSourceIds = useMemo(
    () => new Set(prefs.sources.filter((s) => s.enabled && s.activeInGuide !== false).map((s) => s.id)),
    [prefs.sources]
  );

  const offlineSourceIds = useMemo(() => {
    const set = new Set<string>();
    for (const [id, st] of Object.entries(providerSyncState)) {
      if (st.status === 'offline' || st.status === 'error') set.add(id);
    }
    for (const s of prefs.sources) {
      if (s.plexOnline === false) set.add(s.id);
    }
    return set;
  }, [providerSyncState, prefs.sources]);

  const decisionContextBase = useMemo(
    () => ({
      castilianIptvCategories: prefs.settings.castilianIptvCategories || [],
      offlineSourceIds,
      providerOrder: STRICT_PROVIDER_ORDER,
    }),
    [prefs.settings.castilianIptvCategories, offlineSourceIds]
  );

  const getSmartOrderedSources = useCallback(
    (sources: StreamSource[], itemHint?: { title?: string; iptvGroup?: string }) =>
      rankSourcesStrictHierarchy(sources, {
        ...decisionContextBase,
        itemTitle: itemHint?.title,
        iptvGroup: itemHint?.iptvGroup,
      }),
    [decisionContextBase]
  );

  const decidePlaybackForMedia = useCallback(
    (item: MediaItem, sources?: StreamSource[], stremioVerified = true): PlaybackDecision =>
      decidePlayback(sources ?? item.sources, {
        ...decisionContextBase,
        itemTitle: item.title,
        iptvGroup: item.iptvGroup,
        stremioVerified,
      }),
    [decisionContextBase]
  );

  const getUnifiedProgress = useCallback(
    (item: Pick<MediaItem, 'id' | 'imdbId' | 'tmdbId'>): WatchProgress | undefined => {
      if (activeProfile.progress[item.id]) return activeProfile.progress[item.id];
      const imdb = normalizeImdbId(item.imdbId || item.id);
      if (imdb && activeProfile.progress[imdb]) return activeProfile.progress[imdb];
      const tmdbKey = item.tmdbId && item.tmdbId > 0 ? `tmdb:${item.tmdbId}` : null;
      if (tmdbKey && activeProfile.progress[tmdbKey]) return activeProfile.progress[tmdbKey];
      for (const prog of Object.values(activeProfile.progress)) {
        if (imdb && prog.canonicalKey === imdb) return prog;
        if (tmdbKey && prog.canonicalKey === tmdbKey) return prog;
      }
      return undefined;
    },
    [activeProfile.progress]
  );

  const hiddenMovieGroupSet = useMemo(
    () => new Set(prefs.hiddenMovieGroups || []),
    [prefs.hiddenMovieGroups]
  );

  const hiddenSeriesGroupSet = useMemo(
    () => new Set(prefs.hiddenSeriesGroups || []),
    [prefs.hiddenSeriesGroups]
  );

  const activePlexAccountScope = useMemo(() => {
    const acct = prefs.plexAccount;
    if (!acct) return undefined;
    return (
      acct.accountScope ||
      buildPlexAccountScope(acct.username || String(acct.userId || 'default'), acct.activeHomeUserUuid || 'primary')
    );
  }, [prefs.plexAccount]);

  // Enabled user-imported media BEFORE movie/series group visibility filters (so Settings always sees all groups)
  const enabledUserCustomMediaRaw = useMemo(() => {
    const hideAdult = prefs.settings.hideAdultIptv !== false;
    const enabledItems: MediaItem[] = [];
    for (const item of catalog.customMedia) {
      const hasPlexSource = item.sources.some((s) => s.sourceType === 'plex');
      // Only apply IPTV adult-category filter to non-Plex items so Plex cinema is never accidentally hidden
      if (hideAdult && !hasPlexSource && isAdultIptvCategory(item.iptvGroup, item.title)) continue;
      // Strict Plex account + Plex Home user isolation (while keeping manual/legacy 'default::primary' servers visible)
      if (
        hasPlexSource &&
        activePlexAccountScope &&
        item.plexAccountScope &&
        item.plexAccountScope !== 'default::primary' &&
        item.plexAccountScope !== activePlexAccountScope
      ) {
        continue;
      }
      const activeSources = item.sources.filter(
        (s) =>
          (s.sourceType === 'plex' || s.sourceType === 'iptv' || s.sourceType === 'stremio') &&
          enabledSourceIds.has(s.sourceId) &&
          !s.revoked
      );
      if (activeSources.length === 0) continue;
      enabledItems.push(
        activeSources.length === item.sources.length ? item : { ...item, sources: activeSources }
      );
    }
    return enabledItems;
  }, [catalog.customMedia, enabledSourceIds, prefs.settings.hideAdultIptv, activePlexAccountScope]);

  const allMovieGroups = useMemo(
    () => summarizeMediaIptvGroups(enabledUserCustomMediaRaw, 'movie', hiddenMovieGroupSet),
    [enabledUserCustomMediaRaw, hiddenMovieGroupSet]
  );

  const allSeriesGroups = useMemo(
    () => summarizeMediaIptvGroups(enabledUserCustomMediaRaw, 'series', hiddenSeriesGroupSet),
    [enabledUserCustomMediaRaw, hiddenSeriesGroupSet]
  );

  // Active user-imported media (Plex, IPTV VOD, Stremio) unified with the 7-level MediaMatchingEngine
  // + persistent manual overrides, then indexed in one O(N) pass.
  const { activeUserCustomMedia, localMediaIndex } = useMemo(() => {
    void indexRebuildNonce;
    const filtered: MediaItem[] = [];
    const hasMovieGroupFilter = hiddenMovieGroupSet.size > 0;
    const hasSeriesGroupFilter = hiddenSeriesGroupSet.size > 0;

    for (let i = 0; i < enabledUserCustomMediaRaw.length; i++) {
      const item = enabledUserCustomMediaRaw[i];
      const hasPlex = item.sources.some((s) => s.sourceType === 'plex');
      // IPTV country/group filters must NEVER accidentally hide Plex libraries
      if (!hasPlex && item.kind === 'movie' && hasMovieGroupFilter) {
        const grp = getMediaItemIptvGroup(item);
        if (grp && hiddenMovieGroupSet.has(grp)) continue;
      } else if (!hasPlex && item.kind === 'series' && hasSeriesGroupFilter) {
        const grp = getMediaItemIptvGroup(item);
        if (grp && hiddenSeriesGroupSet.has(grp)) continue;
      }
      filtered.push(item);
    }

    const unified = unifyCatalogWithMatchingEngine(filtered, {
      manualOverrides: prefs.manualMatchOverrides || [],
      decisionContext: decisionContextBase,
      enableFuzzy: filtered.length <= 15000,
    });
    const index = buildLocalMediaIndex(unified);
    return { activeUserCustomMedia: unified, localMediaIndex: index };
  }, [
    enabledUserCustomMediaRaw,
    hiddenMovieGroupSet,
    hiddenSeriesGroupSet,
    prefs.manualMatchOverrides,
    decisionContextBase,
    indexRebuildNonce,
  ]);

  const matchItemSources = useCallback(
    (item: MediaItem) => {
      const matched = matchLocalSourcesForItem(item, localMediaIndex, STRICT_PROVIDER_ORDER as unknown as SourceConfig['type'][]);
      return rankSourcesStrictHierarchy(matched, {
        ...decisionContextBase,
        itemTitle: item.title,
        iptvGroup: item.iptvGroup,
      });
    },
    [localMediaIndex, decisionContextBase]
  );

  const attachLocalAvailability = useCallback(
    (items: MediaItem[]): MediaItem[] => {
      const mapped = items.map((item) => {
        const cached = sessionKnownMedia[item.id];
        const mergedItem = cached ? { ...item, ...cached, sources: item.sources } : item;
        const matchedLocalItems = matchLocalItemsForTarget(mergedItem, localMediaIndex);
        const matchedSources = matchLocalSourcesForItem(
          mergedItem,
          localMediaIndex,
          prefs.settings.sourcePriority
        );

        let mergedEpisodes = mergedItem.episodes;
        let xtreamSeriesMeta = mergedItem.xtreamSeriesMeta;
        let plexSeriesMeta = mergedItem.plexSeriesMeta;
        let plexCompositeKey = mergedItem.plexCompositeKey;
        let plexSectionKey = mergedItem.plexSectionKey;
        let plexSectionTitle = mergedItem.plexSectionTitle;
        let iptvGroup = mergedItem.iptvGroup;

        for (const cand of matchedLocalItems) {
          if (!xtreamSeriesMeta && cand.xtreamSeriesMeta) {
            xtreamSeriesMeta = cand.xtreamSeriesMeta;
          }
          if (!plexSeriesMeta && cand.plexSeriesMeta) {
            plexSeriesMeta = cand.plexSeriesMeta;
          }
          if (!plexCompositeKey && cand.plexCompositeKey) {
            plexCompositeKey = cand.plexCompositeKey;
          }
          if (!plexSectionKey && cand.plexSectionKey) {
            plexSectionKey = cand.plexSectionKey;
          }
          if (!plexSectionTitle && cand.plexSectionTitle) {
            plexSectionTitle = cand.plexSectionTitle;
          }
          if (!iptvGroup && cand.iptvGroup) {
            iptvGroup = cand.iptvGroup;
          }
          if (cand.episodes && cand.episodes.length > 0) {
            mergedEpisodes = mergeEpisodesAcrossSources(
              mergedEpisodes,
              cand.episodes,
              prefs.settings.sourcePriority
            );
          }
        }

        return {
          ...mergedItem,
          xtreamSeriesMeta,
          plexSeriesMeta,
          plexCompositeKey,
          plexSectionKey,
          plexSectionTitle,
          iptvGroup,
          episodes: mergedEpisodes,
          sources: matchedSources,
        };
      });
      return activeProfile.isKids ? mapped.filter((m) => m.isKidsFriendly) : mapped;
    },
    [localMediaIndex, prefs.settings.sourcePriority, activeProfile.isKids, sessionKnownMedia]
  );

  const trendingMovies = useMemo(
    () => attachLocalAvailability(discoverBundle?.trendingMovies || []),
    [discoverBundle, attachLocalAvailability]
  );

  const trendingSeries = useMemo(
    () => attachLocalAvailability(discoverBundle?.trendingSeries || []),
    [discoverBundle, attachLocalAvailability]
  );

  const nowPlayingMovies = useMemo(
    () => attachLocalAvailability(discoverBundle?.nowPlayingMovies || []),
    [discoverBundle, attachLocalAvailability]
  );

  const topRatedMedia = useMemo(
    () => attachLocalAvailability(discoverBundle?.topRatedMedia || []),
    [discoverBundle, attachLocalAvailability]
  );

  const upcomingMedia = useMemo(
    () => attachLocalAvailability(discoverBundle?.upcomingMedia || []),
    [discoverBundle, attachLocalAvailability]
  );

  // Unified real catalog + any unmatched user-owned Plex/IPTV/NAS titles + session-opened search items
  const allMedia = useMemo(() => {
    const discoverMatched = attachLocalAvailability(discoverBundle?.allItems || []);
    const matchedUrls = new Set<string>();
    const knownIds = new Set<string>();
    const matchedImdbKeys = new Set<string>();
    const matchedTmdbKeys = new Set<string>();

    for (const item of discoverMatched) {
      knownIds.add(item.id);
      const imdb = normalizeImdbId(item.imdbId || item.id);
      if (imdb) {
        knownIds.add(imdb);
        matchedImdbKeys.add(`${item.kind}:${imdb}`);
      }
      if (item.tmdbId && item.tmdbId > 0) {
        matchedTmdbKeys.add(`${item.kind}:${item.tmdbId}`);
      }
      for (const s of item.sources) matchedUrls.add(`${s.sourceId}::${s.url}`);
    }

    // Include session-opened search items (e.g. if user searched and added to Watchlist)
    const extraSession: MediaItem[] = [];
    for (const item of Object.values(sessionKnownMedia)) {
      if (knownIds.has(item.id) || (item.imdbId && knownIds.has(item.imdbId))) continue;
      if (activeProfile.isKids && !item.isKidsFriendly) continue;
      knownIds.add(item.id);
      const enrichedSession = attachLocalAvailability([item])[0];
      if (!enrichedSession) continue;
      const imdb = normalizeImdbId(enrichedSession.imdbId || enrichedSession.id);
      if (imdb) matchedImdbKeys.add(`${enrichedSession.kind}:${imdb}`);
      if (enrichedSession.tmdbId && enrichedSession.tmdbId > 0) {
        matchedTmdbKeys.add(`${enrichedSession.kind}:${enrichedSession.tmdbId}`);
      }
      for (const s of enrichedSession.sources) matchedUrls.add(`${s.sourceId}::${s.url}`);
      extraSession.push(enrichedSession);
    }

    // Include user-owned Plex/IPTV/Stremio items that didn't already have ALL of their sources unified
    // into a Discover/session card (guarantees zero silent source drops during unification!)
    const unmatchedUser: MediaItem[] = [];
    for (const userItem of activeUserCustomMedia) {
      const userImdb = normalizeImdbId(userItem.imdbId || userItem.id);
      const matchedById =
        (userImdb && matchedImdbKeys.has(`${userItem.kind}:${userImdb}`)) ||
        (userItem.tmdbId && userItem.tmdbId > 0 && matchedTmdbKeys.has(`${userItem.kind}:${userItem.tmdbId}`));
      const matchedByUrls =
        matchedUrls.size > 0 &&
        userItem.sources.length > 0 &&
        userItem.sources.every((s) => matchedUrls.has(`${s.sourceId}::${s.url}`));
      // Only omit userItem if every source it owns was actually attached to an existing card
      // (or if it had no sources and its external ID already exists).
      if (matchedByUrls || (matchedById && userItem.sources.length === 0)) continue;
      if (activeProfile.isKids && !userItem.isKidsFriendly) continue;
      unmatchedUser.push(userItem);
    }

    return [...discoverMatched, ...extraSession, ...unmatchedUser];
  }, [
    discoverBundle,
    attachLocalAvailability,
    sessionKnownMedia,
    activeUserCustomMedia,
    activeProfile.isKids,
  ]);

  const movies = useMemo(() => allMedia.filter((m) => m.kind === 'movie'), [allMedia]);
  const series = useMemo(() => allMedia.filter((m) => m.kind === 'series'), [allMedia]);

  const registerCatalogItem = useCallback((item: MediaItem) => {
    setSessionKnownMedia((prev) => ({
      ...prev,
      [item.id]: {
        ...(prev[item.id] || {}),
        ...item,
      },
    }));
  }, []);

  const rawActiveChannels = useMemo(() => {
    const hideAdult = prefs.settings.hideAdultIptv !== false;
    const demo = prefs.settings.showDemoCatalog
      ? DEMO_CHANNELS.filter((c) => activeGuideSourceIds.has(c.sourceId))
      : [];
    const custom = catalog.customChannels.filter(
      (c) => activeGuideSourceIds.has(c.sourceId) && (!hideAdult || (!c.isAdult && !isAdultIptvCategory(c.group, c.name)))
    );
    const combined = [...demo, ...custom];
    return prefs.settings.groupChannelVersions !== false
      ? groupLiveChannelVersions(combined)
      : combined;
  }, [
    prefs.settings.showDemoCatalog,
    prefs.settings.hideAdultIptv,
    prefs.settings.groupChannelVersions,
    catalog.customChannels,
    activeGuideSourceIds,
  ]);

  const allChannelsIncludingHidden = useMemo(
    () =>
      resolveLiveChannels(rawActiveChannels, {
        channelOrder: prefs.channelOrder,
        channelCustomizations: prefs.channelCustomizations,
        groupCustomizations: prefs.groupCustomizations,
        sortMode: prefs.settings.channelSortMode,
        hideDuplicates: false,
        includeHidden: true,
        isKidsProfile: activeProfile.isKids,
      }),
    [
      rawActiveChannels,
      prefs.channelOrder,
      prefs.channelCustomizations,
      prefs.groupCustomizations,
      prefs.settings.channelSortMode,
      activeProfile.isKids,
    ]
  );

  // Derive visible liveChannels directly from already-mapped & sorted allChannelsIncludingHidden
  const liveChannels = useMemo(() => {
    const visible = allChannelsIncludingHidden.filter((ch) => !ch.isHidden);
    if (!prefs.settings.hideDuplicateChannels) return visible;
    const seen = new Set<string>();
    const deduped: ResolvedChannel[] = [];
    for (let i = 0; i < visible.length; i++) {
      const ch = visible[i];
      const key = ch.effectiveName.toLowerCase().trim();
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(ch);
    }
    return deduped;
  }, [allChannelsIncludingHidden, prefs.settings.hideDuplicateChannels]);

  const previousChannel = useMemo(() => {
    if (!prefs.previousChannelId) return undefined;
    return liveChannels.find((c) => c.id === prefs.previousChannelId);
  }, [liveChannels, prefs.previousChannelId]);

  const allGroups = useMemo(() => {
    const counts = new Map<string, number>();
    const groupKeys = new Set<string>(prefs.groupOrder);
    for (const ch of allChannelsIncludingHidden) {
      const baseGroup = prefs.channelCustomizations[ch.id]?.customGroup || ch.group;
      groupKeys.add(baseGroup);
      if (!ch.isHidden) {
        counts.set(baseGroup, (counts.get(baseGroup) || 0) + 1);
      }
    }

    const orderIdx = new Map(prefs.groupOrder.map((g, i) => [g, i]));
    const list = Array.from(groupKeys).map((key) => {
      const custom = prefs.groupCustomizations[key] || {};
      return {
        key,
        name: custom.customName || key,
        hidden: Boolean(custom.hidden),
        count: counts.get(key) || 0,
      };
    });

    if (prefs.settings.groupSortMode === 'alpha_asc') {
      list.sort((a, b) => a.name.localeCompare(b.name, 'es'));
    } else if (prefs.settings.groupSortMode === 'alpha_desc') {
      list.sort((a, b) => b.name.localeCompare(a.name, 'es'));
    } else {
      list.sort((a, b) => {
        const ia = orderIdx.has(a.key) ? orderIdx.get(a.key)! : 9999;
        const ib = orderIdx.has(b.key) ? orderIdx.get(b.key)! : 9999;
        return ia - ib || a.name.localeCompare(b.name, 'es');
      });
    }

    return list;
  }, [
    allChannelsIncludingHidden,
    prefs.groupOrder,
    prefs.groupCustomizations,
    prefs.channelCustomizations,
    prefs.settings.groupSortMode,
  ]);

  // Keep in-memory EPG strictly within -12h to +48h window (Europe/Madrid) + manual EPG bindings
  const epgPrograms = useMemo(() => {
    const visibleKeys = new Set<string>();
    const manualBindings = prefs.epgManualBindings || {};
    for (const ch of liveChannels) {
      visibleKeys.add(ch.id);
      if (ch.epgId) visibleKeys.add(ch.epgId);
      const bound = manualBindings[ch.id] || prefs.channelCustomizations[ch.id]?.customEpgId;
      if (bound) visibleKeys.add(bound);
    }
    const base = prefs.settings.showDemoCatalog ? demoEpg : [];
    const combined = [...base, ...catalog.customEpg];
    return filterEpgWindowSpain(combined, visibleKeys, epgClockTick, 12, 48);
  }, [
    prefs.settings.showDemoCatalog,
    prefs.epgManualBindings,
    prefs.channelCustomizations,
    demoEpg,
    catalog.customEpg,
    liveChannels,
    epgClockTick,
  ]);

  const epgByChannel = useMemo(() => {
    const map = new Map<string, EpgProgram[]>();
    for (const p of epgPrograms) {
      const list = map.get(p.channelId);
      if (list) list.push(p);
      else map.set(p.channelId, [p]);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.startTime - b.startTime);
    }
    // Expose manual EPG bindings directly under channel.id as well
    const manualBindings = prefs.epgManualBindings || {};
    for (const [channelId, boundEpgId] of Object.entries(manualBindings)) {
      const boundList = map.get(boundEpgId);
      if (boundList && !map.has(channelId)) {
        map.set(channelId, boundList);
      }
    }
    return map;
  }, [epgPrograms, prefs.epgManualBindings]);

  const recentlyWatchedChannels = useMemo(() => {
    const withTimestamps = liveChannels
      .map((ch) => ({ ch, ts: prefs.channelCustomizations[ch.id]?.lastWatchedAt || 0 }))
      .filter((x) => x.ts > 0)
      .sort((a, b) => b.ts - a.ts);
    return withTimestamps.slice(0, 18).map((x) => x.ch);
  }, [liveChannels, prefs.channelCustomizations]);

  const favoriteChannels = useMemo(() => {
    const favIds = new Set<string>();
    for (const list of prefs.favoriteChannelLists) {
      for (const id of list.channelIds) favIds.add(id);
    }
    if (favIds.size === 0) return [];
    return liveChannels.filter((ch) => favIds.has(ch.id)).slice(0, 24);
  }, [liveChannels, prefs.favoriteChannelLists]);

  const updateActiveProfile = useCallback((updater: (p: UserProfile) => UserProfile) => {
    setPrefs((prev) => ({
      ...prev,
      profiles: prev.profiles.map((p) => (p.id === prev.activeProfileId ? updater(p) : p)),
    }));
  }, []);

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    const sanitizedPatch: Partial<AppSettings> = { ...patch };
    if (typeof sanitizedPatch.tmdbApiKey === 'string') {
      sanitizedPatch.tmdbApiKey = cleanTmdbKey(sanitizedPatch.tmdbApiKey);
    }
    setPrefs((prev) => ({ ...prev, settings: { ...prev.settings, ...sanitizedPatch } }));
  }, []);

  const updateHomeRowOrder = useCallback((order: string[]) => {
    setPrefs((prev) => ({
      ...prev,
      settings: { ...prev.settings, homeRowOrder: order },
    }));
  }, []);

  const toggleHomeRowHidden = useCallback((rowId: string) => {
    setPrefs((prev) => {
      const current = new Set(prev.settings.hiddenHomeRows || []);
      if (current.has(rowId)) current.delete(rowId);
      else current.add(rowId);
      return {
        ...prev,
        settings: { ...prev.settings, hiddenHomeRows: Array.from(current) },
      };
    });
  }, []);

  const restoreDefaultHomeLayout = useCallback(() => {
    setPrefs((prev) => ({
      ...prev,
      settings: {
        ...prev.settings,
        homeRowOrder: [...DEFAULT_HOME_ROW_ORDER],
        hiddenHomeRows: [],
      },
    }));
  }, []);

  const switchProfile = useCallback((profileId: string) => {
    setPrefs((prev) => ({ ...prev, activeProfileId: profileId }));
  }, []);

  const addProfile = useCallback((name: string, isKids: boolean) => {
    const clean = name.trim();
    if (!clean) return;
    const colors = ['#38bdf8', '#f59e0b', '#10b981', '#a855f7', '#fb7185'];
    const newProfile: UserProfile = {
      id: `profile-${Date.now()}`,
      name: clean,
      isKids,
      avatarColor: colors[Math.floor(Math.random() * colors.length)],
      watchlistIds: [],
      watchedMediaIds: [],
      watchedEpisodeIds: [],
      progress: {},
      collections: [],
      history: [],
    };
    setPrefs((prev) => ({
      ...prev,
      profiles: [...prev.profiles, newProfile],
      activeProfileId: newProfile.id,
    }));
  }, []);

  const toggleWatchlist = useCallback(
    (mediaId: string) => {
      updateActiveProfile((p) => {
        const exists = p.watchlistIds.includes(mediaId);
        return {
          ...p,
          watchlistIds: exists ? p.watchlistIds.filter((id) => id !== mediaId) : [mediaId, ...p.watchlistIds],
        };
      });
    },
    [updateActiveProfile]
  );

  const toggleWatchedMedia = useCallback(
    (mediaId: string) => {
      updateActiveProfile((p) => {
        const exists = p.watchedMediaIds.includes(mediaId);
        const nextProgress = { ...p.progress };
        if (!exists && nextProgress[mediaId]) {
          nextProgress[mediaId] = { ...nextProgress[mediaId], completed: true };
        }
        return {
          ...p,
          watchedMediaIds: exists ? p.watchedMediaIds.filter((id) => id !== mediaId) : [...p.watchedMediaIds, mediaId],
          progress: nextProgress,
        };
      });
    },
    [updateActiveProfile]
  );

  const toggleWatchedEpisode = useCallback(
    (mediaId: string, episodeId: string, allSeriesEpisodeIds?: string[]) => {
      updateActiveProfile((p) => {
        const exists = p.watchedEpisodeIds.includes(episodeId);
        const nextEpIds = exists
          ? p.watchedEpisodeIds.filter((id) => id !== episodeId)
          : [...p.watchedEpisodeIds, episodeId];
        let nextWatchedMediaIds = p.watchedMediaIds;
        if (allSeriesEpisodeIds && allSeriesEpisodeIds.length > 0) {
          const epSet = new Set(nextEpIds);
          const allDone = allSeriesEpisodeIds.every((id) => epSet.has(id));
          if (allDone && !nextWatchedMediaIds.includes(mediaId)) {
            nextWatchedMediaIds = [...nextWatchedMediaIds, mediaId];
          } else if (!allDone && exists && nextWatchedMediaIds.includes(mediaId)) {
            nextWatchedMediaIds = nextWatchedMediaIds.filter((id) => id !== mediaId);
          }
        }
        return {
          ...p,
          watchedMediaIds: nextWatchedMediaIds,
          watchedEpisodeIds: nextEpIds,
          history: exists ? p.history : [{ mediaId, episodeId, watchedAt: Date.now() }, ...p.history.slice(0, 40)],
        };
      });
    },
    [updateActiveProfile]
  );

  const markItemWatched = useCallback(
    (mediaId: string, episodeId?: string, allSeriesEpisodeIds?: string[]) => {
      updateActiveProfile((p) => {
        const nextEpIds =
          episodeId && !p.watchedEpisodeIds.includes(episodeId)
            ? [...p.watchedEpisodeIds, episodeId]
            : p.watchedEpisodeIds;

        let shouldMarkMedia = !episodeId;
        if (episodeId && allSeriesEpisodeIds && allSeriesEpisodeIds.length > 0) {
          const epSet = new Set(nextEpIds);
          shouldMarkMedia = allSeriesEpisodeIds.every((id) => epSet.has(id));
        }

        const nextMediaIds =
          shouldMarkMedia && !p.watchedMediaIds.includes(mediaId)
            ? [...p.watchedMediaIds, mediaId]
            : p.watchedMediaIds;

        const nextProgress = { ...p.progress };
        if (nextProgress[mediaId] && (!episodeId || nextProgress[mediaId].episodeId === episodeId)) {
          nextProgress[mediaId] = { ...nextProgress[mediaId], completed: true };
        }

        const filteredHistory = p.history.filter(
          (h) => !(h.mediaId === mediaId && h.episodeId === episodeId)
        );

        return {
          ...p,
          watchedMediaIds: nextMediaIds,
          watchedEpisodeIds: nextEpIds,
          progress: nextProgress,
          history: [{ mediaId, episodeId, watchedAt: Date.now() }, ...filteredHistory.slice(0, 40)],
        };
      });
    },
    [updateActiveProfile]
  );

  const markSeasonWatched = useCallback(
    (mediaId: string, seasonEpisodeIds: string[], allSeriesEpisodeIds?: string[]) => {
      if (seasonEpisodeIds.length === 0) return;
      updateActiveProfile((p) => {
        const epSet = new Set(p.watchedEpisodeIds);
        const allSeasonAlreadyWatched = seasonEpisodeIds.every((id) => epSet.has(id));
        if (allSeasonAlreadyWatched) {
          for (const id of seasonEpisodeIds) epSet.delete(id);
        } else {
          for (const id of seasonEpisodeIds) epSet.add(id);
        }
        const nextEpIds = Array.from(epSet);
        let nextMediaIds = p.watchedMediaIds;
        if (allSeriesEpisodeIds && allSeriesEpisodeIds.length > 0) {
          const allDone = allSeriesEpisodeIds.every((id) => epSet.has(id));
          if (allDone && !nextMediaIds.includes(mediaId)) {
            nextMediaIds = [...nextMediaIds, mediaId];
          } else if (!allDone && allSeasonAlreadyWatched && nextMediaIds.includes(mediaId)) {
            nextMediaIds = nextMediaIds.filter((id) => id !== mediaId);
          }
        }
        return {
          ...p,
          watchedMediaIds: nextMediaIds,
          watchedEpisodeIds: nextEpIds,
        };
      });
    },
    [updateActiveProfile]
  );

  const markSeriesWatched = useCallback(
    (mediaId: string, allSeriesEpisodeIds: string[], watched: boolean) => {
      updateActiveProfile((p) => {
        const epSet = new Set(p.watchedEpisodeIds);
        if (watched) {
          for (const id of allSeriesEpisodeIds) epSet.add(id);
        } else {
          for (const id of allSeriesEpisodeIds) epSet.delete(id);
        }
        const nextMediaIds = watched
          ? Array.from(new Set([...p.watchedMediaIds, mediaId]))
          : p.watchedMediaIds.filter((id) => id !== mediaId);
        const nextProgress = { ...p.progress };
        if (watched && nextProgress[mediaId]) {
          nextProgress[mediaId] = { ...nextProgress[mediaId], completed: true };
        }
        return {
          ...p,
          watchedMediaIds: nextMediaIds,
          watchedEpisodeIds: Array.from(epSet),
          progress: nextProgress,
        };
      });
    },
    [updateActiveProfile]
  );

  const saveProgress = useCallback(
    (prog: WatchProgress, allSeriesEpisodeIds?: string[]) => {
      const thresholdRatio = (latestPrefsRef.current.settings.completionThresholdPct || 90) / 100;
      updateActiveProfile((p) => {
        const isFinished =
          Boolean(prog.completed) ||
          (prog.durationSec > 0 && prog.currentTimeSec / prog.durationSec >= thresholdRatio);
        const nextEpWatched =
          isFinished && prog.episodeId && !p.watchedEpisodeIds.includes(prog.episodeId)
            ? [...p.watchedEpisodeIds, prog.episodeId]
            : p.watchedEpisodeIds;

        // For movies, mark watched when finished; for series, mark parent watched only when all episodes are watched
        let shouldMarkParentWatched = isFinished && !prog.episodeId;
        if (isFinished && prog.episodeId && allSeriesEpisodeIds && allSeriesEpisodeIds.length > 0) {
          const epSet = new Set(nextEpWatched);
          shouldMarkParentWatched = allSeriesEpisodeIds.every((id) => epSet.has(id));
        }

        const nextWatched =
          shouldMarkParentWatched && !p.watchedMediaIds.includes(prog.mediaId)
            ? [...p.watchedMediaIds, prog.mediaId]
            : p.watchedMediaIds;

        const filteredHistory = p.history.filter(
          (h) => !(h.mediaId === prog.mediaId && h.episodeId === prog.episodeId)
        );

        return {
          ...p,
          watchedMediaIds: nextWatched,
          watchedEpisodeIds: nextEpWatched,
          progress: {
            ...p.progress,
            [prog.mediaId]: { ...prog, completed: isFinished },
          },
          history: [{ mediaId: prog.mediaId, episodeId: prog.episodeId, watchedAt: Date.now() }, ...filteredHistory.slice(0, 40)],
        };
      });
    },
    [updateActiveProfile]
  );

  const clearProgress = useCallback(
    (mediaId: string) => {
      updateActiveProfile((p) => {
        const next = { ...p.progress };
        delete next[mediaId];
        return { ...p, progress: next };
      });
    },
    [updateActiveProfile]
  );

  const addTvReminder = useCallback((reminder: Omit<TvReminder, 'id' | 'createdAt'>) => {
    const entry: TvReminder = {
      ...reminder,
      id: `rem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      createdAt: Date.now(),
    };
    setPrefs((prev) => {
      const filtered = (prev.tvReminders || []).filter(
        (r) => !(r.channelId === entry.channelId && r.programId === entry.programId)
      );
      return {
        ...prev,
        tvReminders: [...filtered, entry].slice(-40),
      };
    });
  }, []);

  const removeTvReminder = useCallback((reminderId: string) => {
    setPrefs((prev) => ({
      ...prev,
      tvReminders: (prev.tvReminders || []).filter((r) => r.id !== reminderId),
    }));
  }, []);

  const setPreferredChannelVersion = useCallback((channelId: string, versionChannelId: string) => {
    setPrefs((prev) => ({
      ...prev,
      preferredChannelVersion: {
        ...(prev.preferredChannelVersion || {}),
        [channelId]: versionChannelId,
      },
    }));
  }, []);

  const addSearchHistory = useCallback((term: string) => {
    const clean = term.trim();
    if (clean.length < 2) return;
    setPrefs((prev) => {
      const filtered = (prev.searchHistory || []).filter(
        (t) => t.toLowerCase() !== clean.toLowerCase()
      );
      return {
        ...prev,
        searchHistory: [clean, ...filtered].slice(0, 12),
      };
    });
  }, []);

  const clearSearchHistory = useCallback(() => {
    setPrefs((prev) => ({ ...prev, searchHistory: [] }));
  }, []);

  const createCollection = useCallback(
    (name: string): string => {
      const id = `col-${Date.now()}`;
      const clean = name.trim();
      if (!clean) return '';
      updateActiveProfile((p) => ({
        ...p,
        collections: [...p.collections, { id, name: clean, mediaIds: [], createdAt: Date.now() }],
      }));
      return id;
    },
    [updateActiveProfile]
  );

  const deleteCollection = useCallback(
    (collectionId: string) => {
      updateActiveProfile((p) => ({
        ...p,
        collections: p.collections.filter((c) => c.id !== collectionId),
      }));
    },
    [updateActiveProfile]
  );

  const toggleMediaInCollection = useCallback(
    (collectionId: string, mediaId: string) => {
      updateActiveProfile((p) => ({
        ...p,
        collections: p.collections.map((c) => {
          if (c.id !== collectionId) return c;
          const exists = c.mediaIds.includes(mediaId);
          return {
            ...c,
            mediaIds: exists ? c.mediaIds.filter((id) => id !== mediaId) : [...c.mediaIds, mediaId],
          };
        }),
      }));
    },
    [updateActiveProfile]
  );

  // Batch lazy TMDB poster enrichments so scrolling through large IPTV VOD grids
  // flushes once every 650ms instead of cloning a 50k+ array on every single card.
  const pendingEnrichmentsRef = useRef<Map<string, Partial<MediaItem>>>(new Map());
  const enrichFlushTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (enrichFlushTimerRef.current !== null) {
        window.clearTimeout(enrichFlushTimerRef.current);
      }
    };
  }, []);

  const enrichMediaItem = useCallback((mediaId: string, patch: Partial<MediaItem>) => {
    const existing = pendingEnrichmentsRef.current.get(mediaId);
    pendingEnrichmentsRef.current.set(mediaId, existing ? { ...existing, ...patch } : patch);
    if (enrichFlushTimerRef.current !== null) return;
    enrichFlushTimerRef.current = window.setTimeout(() => {
      enrichFlushTimerRef.current = null;
      const batch = pendingEnrichmentsRef.current;
      if (batch.size === 0) return;
      const snapshot = new Map(batch);
      batch.clear();
      setCatalog((prev) => {
        let changed = false;
        const nextMedia = prev.customMedia.map((m) => {
          const p = snapshot.get(m.id);
          if (!p) return m;
          changed = true;
          return { ...m, ...p };
        });
        return changed ? { ...prev, customMedia: nextMedia } : prev;
      });
    }, 650);
  }, []);

  const upsertSource = useCallback((source: SourceConfig) => {
    setPrefs((prev) => {
      const exists = prev.sources.some((s) => s.id === source.id);
      return {
        ...prev,
        sources: exists ? prev.sources.map((s) => (s.id === source.id ? source : s)) : [...prev.sources, source],
      };
    });
  }, []);

  const deleteSource = useCallback((sourceId: string) => {
    setPrefs((prev) => ({
      ...prev,
      sources: prev.sources.filter((s) => s.id !== sourceId),
    }));
    setCatalog((prev) => ({
      ...prev,
      customMedia: prev.customMedia.filter((m) => !m.sources.every((s) => s.sourceId === sourceId)),
      customChannels: prev.customChannels.filter((c) => c.sourceId !== sourceId),
    }));
  }, []);

  const toggleSourceEnabled = useCallback((sourceId: string) => {
    setPrefs((prev) => ({
      ...prev,
      sources: prev.sources.map((s) => (s.id === sourceId ? { ...s, enabled: !s.enabled } : s)),
    }));
  }, []);

  const toggleSourceActiveInGuide = useCallback((sourceId: string) => {
    setPrefs((prev) => ({
      ...prev,
      sources: prev.sources.map((s) =>
        s.id === sourceId ? { ...s, activeInGuide: s.activeInGuide === false ? true : false } : s
      ),
    }));
  }, []);

  const importSourceData = useCallback(
    (
      sourceId: string,
      payload: {
        media?: MediaItem[];
        channels?: LiveChannel[];
        epg?: EpgProgram[];
        statusMessage?: string;
        status?: 'ok' | 'warning' | 'error';
        supportsStream?: boolean;
        hiddenGroups?: string[];
        visibleGroups?: string[];
        hasHttpStreams?: boolean;
      }
    ) => {
      if (payload.media || payload.channels || payload.epg) {
        setCatalog((prev) => ({
          customMedia: payload.media
            ? [...prev.customMedia.filter((m) => !m.sources.every((s) => s.sourceId === sourceId)), ...payload.media]
            : prev.customMedia,
          customChannels: payload.channels
            ? [...prev.customChannels.filter((c) => c.sourceId !== sourceId), ...payload.channels]
            : prev.customChannels,
          customEpg: payload.epg && payload.epg.length ? [...prev.customEpg, ...payload.epg] : prev.customEpg,
        }));
      }

      setPrefs((prev) => {
        // CRITICAL: Never push thousands of bulk imported channel IDs or redundant default
        // group entries into localStorage prefs (Android WebView has a strict ~5 MB quota).
        // `resolveLiveChannels` preserves natural channel numbers & groups automatically!
        const nextGroupCustomizations = compactGroupCustomizations(prev.groupCustomizations);
        if (payload.hiddenGroups) {
          for (const g of payload.hiddenGroups) {
            nextGroupCustomizations[g] = { ...(nextGroupCustomizations[g] || {}), hidden: true };
          }
        }
        if (payload.visibleGroups) {
          for (const g of payload.visibleGroups) {
            if (nextGroupCustomizations[g]?.hidden) {
              if (nextGroupCustomizations[g]?.customName) {
                nextGroupCustomizations[g] = { customName: nextGroupCustomizations[g].customName };
              } else {
                delete nextGroupCustomizations[g];
              }
            }
          }
        }

        const isRealIptvImport =
          !sourceId.startsWith('demo-') && Boolean(payload.channels && payload.channels.length > 0);
        const firstImportedChannelId = payload.channels?.[0]?.id;
        const shouldSwitchLastChannel =
          isRealIptvImport &&
          firstImportedChannelId &&
          (!prev.lastChannelId || prev.lastChannelId.startsWith('ch-'));

        const cleanedFavoriteLists = isRealIptvImport
          ? prev.favoriteChannelLists.map((list) => ({
              ...list,
              channelIds: list.channelIds.filter((id) => !id.startsWith('ch-')),
            }))
          : prev.favoriteChannelLists;

        return {
          ...prev,
          settings: isRealIptvImport
            ? { ...prev.settings, showDemoCatalog: false }
            : prev.settings,
          lastChannelId: shouldSwitchLastChannel ? firstImportedChannelId : prev.lastChannelId,
          channelOrder: prev.channelOrder.length <= 500 ? prev.channelOrder : [],
          groupOrder: prev.groupOrder.length <= 300 ? prev.groupOrder : [],
          groupCustomizations: nextGroupCustomizations,
          favoriteChannelLists: cleanedFavoriteLists,
          sources: prev.sources.map((s) => {
            if (s.id === sourceId) {
              return {
                ...s,
                lastSyncedAt: Date.now(),
                itemCount: (payload.media?.length || 0) + (payload.channels?.length || 0) || s.itemCount,
                status: payload.status || 'ok',
                statusMessage: payload.statusMessage || s.statusMessage,
                supportsStream:
                  payload.supportsStream !== undefined ? payload.supportsStream : s.supportsStream,
                hasHttpStreams:
                  payload.hasHttpStreams !== undefined ? payload.hasHttpStreams : s.hasHttpStreams,
              };
            }
            if (isRealIptvImport && s.id.startsWith('demo-')) {
              return { ...s, activeInGuide: false };
            }
            return s;
          }),
        };
      });
    },
    []
  );

  const addCustomMediaItems = useCallback((items: MediaItem[]) => {
    setCatalog((prev) => ({
      ...prev,
      customMedia: [...items, ...prev.customMedia],
    }));
  }, []);

  const applyPlexSyncResults = useCallback(
    (
      account: PlexAccountState,
      serverConfigs: SourceConfig[],
      mediaItems: MediaItem[],
      syncResults?: SyncPlexServerFullResult[]
    ) => {
      const scope =
        account.accountScope ||
        buildPlexAccountScope(
          account.username || String(account.userId || 'default'),
          account.activeHomeUserUuid || 'primary'
        );
      const normalizedAccount: PlexAccountState = { ...account, accountScope: scope };

      setPrefs((prev) => {
        // Preserve enabled toggle & user's per-library selection preferences for existing servers
        const existingById = new Map(
          prev.sources.filter((s) => s.id.startsWith('plex-srv-')).map((s) => [s.id, s])
        );
        const nonAutoPlex = prev.sources.filter((s) => !s.id.startsWith('plex-srv-'));
        const mergedServers = serverConfigs.map((cfg) => {
          const prevSrv = existingById.get(cfg.id);
          return {
            ...cfg,
            plexAccountScope: scope,
            enabled: prevSrv ? Boolean(prevSrv.enabled) : cfg.enabled,
            plexLibraries: cfg.plexLibraries || prevSrv?.plexLibraries,
          };
        });

        const nextDiagnostics: Record<string, PlexServerSyncReport> = {
          ...(prev.plexDiagnostics || {}),
        };
        if (syncResults && syncResults.length > 0) {
          for (const res of syncResults) {
            nextDiagnostics[res.report.serverId] = res.report;
          }
        }

        return {
          ...prev,
          plexAccount: normalizedAccount,
          plexDiagnostics: nextDiagnostics,
          sources: [...nonAutoPlex, ...mergedServers],
        };
      });

      setCatalog((prev) => {
        if (syncResults && syncResults.length > 0) {
          // Staged per-server/per-section commit: NEVER wipes offline/failed servers!
          let nextMedia = prev.customMedia;
          for (const res of syncResults) {
            nextMedia = reconcilePlexCatalogGeneration(nextMedia, res);
          }
          return { ...prev, customMedia: nextMedia };
        }
        return {
          ...prev,
          customMedia: [
            ...prev.customMedia.filter((m) => !m.sources.every((s) => s.sourceId.startsWith('plex-srv-'))),
            ...mediaItems,
          ],
        };
      });
    },
    []
  );

  const togglePlexSectionSelection = useCallback((sourceId: string, sectionKey: string) => {
    setPrefs((prev) => ({
      ...prev,
      sources: prev.sources.map((s) => {
        if (s.id !== sourceId || !s.plexLibraries) return s;
        return {
          ...s,
          plexLibraries: s.plexLibraries.map((lib) =>
            lib.sectionKey === sectionKey
              ? {
                  ...lib,
                  selected: !lib.selected,
                  explicitlyExcluded: lib.selected ? true : false,
                }
              : lib
          ),
        };
      }),
    }));
  }, []);

  const clearImageCacheOnly = useCallback(async () => {
    await Promise.all([clearTmdbCache(), clearDiscoverCache()]);
    setSessionKnownMedia({});
  }, []);

  const disconnectPlexAccount = useCallback(() => {
    setPrefs((prev) => ({
      ...prev,
      plexAccount: undefined,
      plexDiagnostics: undefined,
      sources: prev.sources.filter((s) => !s.id.startsWith('plex-srv-')),
    }));
    setCatalog((prev) => ({
      ...prev,
      customMedia: prev.customMedia.filter((m) => !m.sources.every((s) => s.sourceId.startsWith('plex-srv-'))),
    }));
  }, []);

  const applyStremioSyncResults = useCallback(
    (
      account: StremioAccountState,
      addonConfigs: SourceConfig[],
      libraryMerge?: StremioLibraryMergePayload
    ) => {
      setPrefs((prev) => {
        const existingEnabled = new Map(
          prev.sources.filter((s) => s.fromStremioAccount).map((s) => [s.manifestUrl || s.id, s.enabled])
        );
        const nonAccountAddons = prev.sources.filter((s) => !s.fromStremioAccount);
        const mergedAddons = addonConfigs.map((cfg) => ({
          ...cfg,
          enabled: existingEnabled.has(cfg.manifestUrl || cfg.id)
            ? Boolean(existingEnabled.get(cfg.manifestUrl || cfg.id))
            : cfg.enabled,
        }));

        const nextProfiles = libraryMerge
          ? prev.profiles.map((p) => {
              if (p.id !== prev.activeProfileId) return p;
              const mergedWatchlist = Array.from(
                new Set([...libraryMerge.watchlistIds, ...p.watchlistIds])
              );
              const mergedWatched = Array.from(
                new Set([...libraryMerge.watchedMediaIds, ...p.watchedMediaIds])
              );
              const mergedProgress = mergeContinueWatchingProgress(p.progress, libraryMerge.progress);
              return {
                ...p,
                watchlistIds: mergedWatchlist,
                watchedMediaIds: mergedWatched,
                progress: mergedProgress,
              };
            })
          : prev.profiles;

        return {
          ...prev,
          stremioAccount: account,
          profiles: nextProfiles,
          sources: [...nonAccountAddons, ...mergedAddons],
        };
      });

      if (libraryMerge && libraryMerge.catalogStubs.length > 0) {
        setSessionKnownMedia((prev) => {
          const next = { ...prev };
          for (const stub of libraryMerge.catalogStubs) {
            if (!next[stub.id]) {
              next[stub.id] = stub;
            }
          }
          return next;
        });
      }
    },
    []
  );

  const disconnectStremioAccount = useCallback(() => {
    setPrefs((prev) => ({
      ...prev,
      stremioAccount: undefined,
      sources: prev.sources.filter((s) => !s.fromStremioAccount),
    }));
  }, []);

  const setChannelOrder = useCallback((order: string[]) => {
    setPrefs((prev) => ({
      ...prev,
      // Guard against dumping thousands of IPTV channel IDs into localStorage
      channelOrder: order.slice(0, 500),
      settings: { ...prev.settings, channelSortMode: 'default' },
    }));
  }, []);

  const setGroupOrder = useCallback((order: string[]) => {
    setPrefs((prev) => ({
      ...prev,
      groupOrder: order.slice(0, 300),
      settings: { ...prev.settings, groupSortMode: 'default' },
    }));
  }, []);

  const updateChannelCustomization = useCallback((channelId: string, patch: Partial<ChannelCustomization>) => {
    setPrefs((prev) => {
      const merged = { ...(prev.channelCustomizations[channelId] || {}), ...patch };
      const nextMap = { ...prev.channelCustomizations };
      const isMeaningful =
        merged.hidden === true ||
        (typeof merged.customName === 'string' && merged.customName.trim().length > 0) ||
        typeof merged.customNumber === 'number' ||
        (typeof merged.customGroup === 'string' && merged.customGroup.trim().length > 0) ||
        (typeof merged.watchCount === 'number' && merged.watchCount > 0);
      if (isMeaningful) {
        nextMap[channelId] = merged;
      } else {
        delete nextMap[channelId];
      }
      return {
        ...prev,
        channelCustomizations: nextMap,
      };
    });
  }, []);

  const updateGroupCustomization = useCallback((groupKey: string, patch: Partial<GroupCustomization>) => {
    setPrefs((prev) => ({
      ...prev,
      groupCustomizations: compactGroupCustomizations({
        ...prev.groupCustomizations,
        [groupKey]: { ...(prev.groupCustomizations[groupKey] || {}), ...patch },
      }),
    }));
  }, []);

  const batchUpdateGroupVisibility = useCallback((updates: Record<string, boolean>) => {
    setPrefs((prev) => {
      const next = { ...prev.groupCustomizations };
      for (const [groupKey, hidden] of Object.entries(updates)) {
        next[groupKey] = { ...(next[groupKey] || {}), hidden };
      }
      return {
        ...prev,
        groupCustomizations: compactGroupCustomizations(next),
      };
    });
  }, []);

  const batchUpdateChannelVisibility = useCallback((updates: Record<string, boolean>) => {
    setPrefs((prev) => {
      const next = { ...prev.channelCustomizations };
      for (const [channelId, hidden] of Object.entries(updates)) {
        const merged = { ...(next[channelId] || {}), hidden };
        const isMeaningful =
          merged.hidden === true ||
          (typeof merged.customName === 'string' && merged.customName.trim().length > 0) ||
          typeof merged.customNumber === 'number' ||
          (typeof merged.customGroup === 'string' && merged.customGroup.trim().length > 0) ||
          (typeof merged.watchCount === 'number' && merged.watchCount > 0);
        if (isMeaningful) {
          next[channelId] = merged;
        } else {
          delete next[channelId];
        }
      }
      return {
        ...prev,
        channelCustomizations: next,
      };
    });
  }, []);

  const batchUpdateMovieGroupVisibility = useCallback((updates: Record<string, boolean>) => {
    setPrefs((prev) => {
      const hiddenSet = new Set(prev.hiddenMovieGroups || []);
      for (const [groupKey, hidden] of Object.entries(updates)) {
        if (hidden) {
          hiddenSet.add(groupKey);
        } else {
          hiddenSet.delete(groupKey);
        }
      }
      return {
        ...prev,
        hiddenMovieGroups: Array.from(hiddenSet),
      };
    });
  }, []);

  const batchUpdateSeriesGroupVisibility = useCallback((updates: Record<string, boolean>) => {
    setPrefs((prev) => {
      const hiddenSet = new Set(prev.hiddenSeriesGroups || []);
      for (const [groupKey, hidden] of Object.entries(updates)) {
        if (hidden) {
          hiddenSet.add(groupKey);
        } else {
          hiddenSet.delete(groupKey);
        }
      }
      return {
        ...prev,
        hiddenSeriesGroups: Array.from(hiddenSet),
      };
    });
  }, []);

  const recordChannelWatch = useCallback((channelId: string) => {
    setPrefs((prev) => {
      const current = prev.channelCustomizations[channelId] || {};
      const switched = prev.lastChannelId && prev.lastChannelId !== channelId;
      return {
        ...prev,
        previousChannelId: switched ? prev.lastChannelId : prev.previousChannelId,
        lastChannelId: channelId,
        channelCustomizations: {
          ...prev.channelCustomizations,
          [channelId]: {
            ...current,
            watchCount: (current.watchCount || 0) + 1,
            lastWatchedAt: Date.now(),
          },
        },
      };
    });
  }, []);

  const toggleFavoriteChannel = useCallback((channelId: string, listId?: string) => {
    setPrefs((prev) => {
      const targetId = listId || prev.favoriteChannelLists[0]?.id;
      if (!targetId) return prev;
      return {
        ...prev,
        favoriteChannelLists: prev.favoriteChannelLists.map((list) => {
          if (list.id !== targetId) return list;
          const exists = list.channelIds.includes(channelId);
          return {
            ...list,
            channelIds: exists ? list.channelIds.filter((id) => id !== channelId) : [...list.channelIds, channelId],
          };
        }),
      };
    });
  }, []);

  const createFavoriteList = useCallback((name: string) => {
    const clean = name.trim();
    if (!clean) return;
    setPrefs((prev) => ({
      ...prev,
      favoriteChannelLists: [
        ...prev.favoriteChannelLists,
        { id: `fav-${Date.now()}`, name: clean, channelIds: [] },
      ],
    }));
  }, []);

  const renameFavoriteList = useCallback((listId: string, name: string) => {
    const clean = name.trim();
    if (!clean) return;
    setPrefs((prev) => ({
      ...prev,
      favoriteChannelLists: prev.favoriteChannelLists.map((l) =>
        l.id === listId ? { ...l, name: clean } : l
      ),
    }));
  }, []);

  const deleteFavoriteList = useCallback((listId: string) => {
    setPrefs((prev) => ({
      ...prev,
      favoriteChannelLists: prev.favoriteChannelLists.filter((l) => l.id !== listId),
    }));
  }, []);

  const exportConfigJson = useCallback(() => JSON.stringify(state, null, 2), [state]);

  const exportSafeLayoutJson = useCallback(
    () => JSON.stringify(buildCredentialFreeBackup(state), null, 2),
    [state]
  );

  const applyRemoteVault = useCallback((remote: SyncedVaultPayload) => {
    setPrefs((prevPrefs) => {
      let mergedFull: PersistedState | null = null;
      setCatalog((prevCatalog) => {
        const currentFull: PersistedState = {
          ...prevPrefs,
          customMedia: prevCatalog.customMedia,
          customChannels: prevCatalog.customChannels,
          customEpg: prevCatalog.customEpg,
        };
        mergedFull = mergeRemoteVaultIntoLocal(currentFull, remote);
        return {
          customMedia: mergedFull.customMedia,
          customChannels: prevCatalog.customChannels,
          customEpg: prevCatalog.customEpg,
        };
      });

      const merged =
        mergedFull ||
        mergeRemoteVaultIntoLocal(
          {
            ...prevPrefs,
            customMedia: [],
            customChannels: [],
            customEpg: [],
          },
          remote
        );

      return {
        version: 3,
        settings: { ...DEFAULT_SETTINGS, ...merged.settings },
        activeProfileId: merged.activeProfileId,
        profiles: merged.profiles,
        sources: merged.sources,
        channelOrder: merged.channelOrder,
        groupOrder: merged.groupOrder,
        channelCustomizations: merged.channelCustomizations,
        groupCustomizations: merged.groupCustomizations,
        hiddenMovieGroups: Array.isArray(merged.hiddenMovieGroups) ? merged.hiddenMovieGroups : prevPrefs.hiddenMovieGroups || [],
        hiddenSeriesGroups: Array.isArray(merged.hiddenSeriesGroups) ? merged.hiddenSeriesGroups : prevPrefs.hiddenSeriesGroups || [],
        favoriteChannelLists: merged.favoriteChannelLists,
        lastChannelId: merged.lastChannelId,
        previousChannelId: merged.previousChannelId,
        plexAccount: merged.plexAccount,
        stremioAccount: merged.stremioAccount,
      };
    });
  }, []);

  const importConfigJson = useCallback((jsonText: string) => {
    const res = validateBackupPayload(jsonText);
    if (!res.ok) return { ok: false, error: res.error };
    const { customMedia = [], customChannels = [], customEpg = [], ...rest } = res.data;
    setPrefs({
      ...createDefaultPrefs(),
      ...rest,
      version: 3,
      settings: { ...DEFAULT_SETTINGS, ...res.data.settings },
    });
    setCatalog({ customMedia, customChannels, customEpg });
    return { ok: true };
  }, []);

  const resetAllData = useCallback(() => {
    const fresh = createDefaultPrefs();
    setPrefs(fresh);
    setCatalog({ customMedia: [], customChannels: [], customEpg: [] });
    setSessionKnownMedia({});
    void clearCatalogDb();
    try {
      localStorage.removeItem(PREFS_STORAGE_KEY);
      localStorage.removeItem(LEGACY_V2_STORAGE_KEY);
      localStorage.removeItem(LEGACY_V1_STORAGE_KEY);
    } catch {
      // ignore
    }
  }, []);

  const addManualMatchOverride = useCallback(
    (override: Omit<ManualMatchOverride, 'id' | 'createdAt'>) => {
      const entry: ManualMatchOverride = {
        ...override,
        id: `ov-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: Date.now(),
      };
      setPrefs((prev) => ({
        ...prev,
        manualMatchOverrides: [
          ...(prev.manualMatchOverrides || []).filter(
            (o) => !(o.sourceKey === entry.sourceKey && o.action === entry.action)
          ),
          entry,
        ],
      }));
    },
    []
  );

  const removeManualMatchOverride = useCallback((overrideId: string) => {
    setPrefs((prev) => ({
      ...prev,
      manualMatchOverrides: (prev.manualMatchOverrides || []).filter((o) => o.id !== overrideId),
    }));
  }, []);

  const setManualEpgBinding = useCallback((channelId: string, epgChannelId: string | null) => {
    setPrefs((prev) => {
      const next = { ...(prev.epgManualBindings || {}) };
      if (!epgChannelId) delete next[channelId];
      else next[channelId] = epgChannelId;
      return { ...prev, epgManualBindings: next };
    });
  }, []);

  const toggleCastilianIptvCategory = useCallback((categoryName: string) => {
    const clean = categoryName.trim();
    if (!clean) return;
    setPrefs((prev) => {
      const current = prev.settings.castilianIptvCategories || [];
      const exists = current.some((c) => c.toLowerCase() === clean.toLowerCase());
      const next = exists
        ? current.filter((c) => c.toLowerCase() !== clean.toLowerCase())
        : [...current, clean];
      return {
        ...prev,
        settings: { ...prev.settings, castilianIptvCategories: next },
      };
    });
  }, []);

  const rebuildUnifiedIndex = useCallback(() => {
    setIndexRebuildNonce((n) => n + 1);
  }, []);

  // Automatic non-blocking incremental sync on startup & app resume + manual trigger
  const latestPrefsRef = useRef(prefs);
  latestPrefsRef.current = prefs;
  const latestCatalogRef = useRef(catalog);
  latestCatalogRef.current = catalog;

  const triggerIncrementalSync = useCallback(async (force = false) => {
    const activeRealSources = latestPrefsRef.current.sources.filter(
      (s) => s.enabled && !s.id.startsWith('demo-') && (s.type === 'plex' || s.type === 'iptv' || s.type === 'stremio')
    );
    if (activeRealSources.length === 0) return;

    setIsBackgroundSyncing(true);
    try {
      const summary = await catalogSyncManager.syncSources({
        sources: activeRealSources,
        existingMedia: latestCatalogRef.current.customMedia,
        existingChannels: latestCatalogRef.current.customChannels,
        existingEpg: latestCatalogRef.current.customEpg,
        corsProxyUrl: latestPrefsRef.current.settings.corsProxyUrl,
        force,
        onProviderStateChange: (pState) => {
          setProviderSyncState((prev) => ({ ...prev, [pState.sourceId]: pState }));
        },
        onProviderDataReady: (outcome) => {
          if (outcome.skipped) return;
          if (outcome.plexSyncResult) {
            const pRes = outcome.plexSyncResult;
            setCatalog((prev) => ({
              ...prev,
              customMedia: reconcilePlexCatalogGeneration(prev.customMedia, pRes),
            }));
            setPrefs((prev) => ({
              ...prev,
              plexDiagnostics: {
                ...(prev.plexDiagnostics || {}),
                [pRes.report.serverId]: pRes.report,
              },
              sources: prev.sources.map((s) =>
                s.id === outcome.sourceId
                  ? {
                      ...s,
                      lastSyncedAt: outcome.syncedAt,
                      plexLibraries:
                        pRes.updatedLibraryPrefs.length > 0 ? pRes.updatedLibraryPrefs : s.plexLibraries,
                      plexOnline: !pRes.serverOffline && !pRes.serverRevoked,
                      status: pRes.serverRevoked ? 'error' : pRes.serverOffline ? 'warning' : 'ok',
                      statusMessage: pRes.serverRevoked
                        ? 'Permisos revocados (HTTP 401/403)'
                        : `Sincronizado (${outcome.addedCount} nuevos, ${outcome.updatedCount} actualizados)`,
                    }
                  : s
              ),
            }));
            return;
          }
          if (!outcome.ok) return;
          setCatalog((prev) => ({
            customMedia: outcome.media
              ? computeIncrementalMediaDiff(prev.customMedia, outcome.media, outcome.sourceId).merged
              : prev.customMedia,
            customChannels: outcome.channels
              ? computeIncrementalChannelDiff(prev.customChannels, outcome.channels, outcome.sourceId).merged
              : prev.customChannels,
            customEpg:
              outcome.epg && outcome.epg.length > 0
                ? filterEpgWindowSpain([...prev.customEpg, ...outcome.epg], undefined, Date.now(), 12, 48)
                : prev.customEpg,
          }));
          setPrefs((prev) => ({
            ...prev,
            sources: prev.sources.map((s) =>
              s.id === outcome.sourceId
                ? {
                    ...s,
                    lastSyncedAt: outcome.syncedAt,
                    status: 'ok',
                    statusMessage: `Sincronizado (${outcome.addedCount} nuevos, ${outcome.updatedCount} actualizados)`,
                  }
                : s
            ),
          }));
        },
      });
      setLastCatalogSyncAt(summary.finishedAt);
      setPrefs((prev) => ({
        ...prev,
        providerSyncState: { ...(prev.providerSyncState || {}), ...summary.providerStates },
      }));
    } finally {
      setIsBackgroundSyncing(false);
    }
  }, []);

  // Auto-sync right after local catalog hydration (non-blocking) and on tab/app resume
  const initialAutoSyncDoneRef = useRef(false);
  useEffect(() => {
    if (!catalogReady || initialAutoSyncDoneRef.current) return;
    initialAutoSyncDoneRef.current = true;
    const timer = window.setTimeout(() => {
      void triggerIncrementalSync(false);
    }, 600);
    return () => window.clearTimeout(timer);
  }, [catalogReady, triggerIncrementalSync]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void triggerIncrementalSync(false);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [triggerIncrementalSync]);

  const plexAuditRows = useMemo(() => {
    const reports = Object.values(prefs.plexDiagnostics || {});
    return computePlexLibraryAudit({
      reports,
      savedCustomMedia: catalog.customMedia,
      unifiedAllMedia: allMedia,
      activeFilters: {
        hideWatched: Boolean(prefs.settings.hideWatchedInHome),
        watchedIds: new Set(activeProfile.watchedMediaIds),
        onlyPlayable: Boolean(prefs.settings.onlyAvailableContent),
      },
    });
  }, [
    prefs.plexDiagnostics,
    catalog.customMedia,
    allMedia,
    prefs.settings.hideWatchedInHome,
    prefs.settings.onlyAvailableContent,
    activeProfile.watchedMediaIds,
  ]);

  const locateTitleInPlex = useCallback(
    (query: string): TitlePipelineTrace => {
      return locateTitleAcrossPipeline({
        query,
        reports: Object.values(prefs.plexDiagnostics || {}),
        savedCustomMedia: catalog.customMedia,
        unifiedAllMedia: allMedia,
        activeFilters: {
          hideWatched: Boolean(prefs.settings.hideWatchedInHome),
          watchedIds: new Set(activeProfile.watchedMediaIds),
          onlyAvailable: Boolean(prefs.settings.onlyAvailableContent),
        },
      });
    },
    [
      prefs.plexDiagnostics,
      catalog.customMedia,
      allMedia,
      prefs.settings.hideWatchedInHome,
      prefs.settings.onlyAvailableContent,
      activeProfile.watchedMediaIds,
    ]
  );

  const value: MediaStoreValue = {
    state,
    catalogReady,
    discoverLoading,
    discoverEngine: discoverBundle?.engine || (hasTmdbKey ? 'tmdb' : 'cinemeta'),
    hasTmdbKey,
    discoverError,
    discoverNotice: discoverBundle?.tmdbFallbackNotice || null,
    refreshDiscoverCatalog,
    activeProfile,
    allMedia,
    movies,
    series,
    trendingMovies,
    trendingSeries,
    nowPlayingMovies,
    topRatedMedia,
    upcomingMedia,
    liveChannels,
    recentlyWatchedChannels,
    favoriteChannels,
    allChannelsIncludingHidden,
    allGroups,
    allMovieGroups,
    allSeriesGroups,
    epgPrograms,
    epgByChannel,
    previousChannel,
    isBackgroundSyncing,
    lastCatalogSyncAt,
    providerSyncState,
    triggerIncrementalSync,
    getSmartOrderedSources,
    decidePlaybackForMedia,
    getUnifiedProgress,
    addManualMatchOverride,
    removeManualMatchOverride,
    setManualEpgBinding,
    toggleCastilianIptvCategory,
    rebuildUnifiedIndex,
    matchItemSources,
    registerCatalogItem,
    updateSettings,
    updateHomeRowOrder,
    toggleHomeRowHidden,
    restoreDefaultHomeLayout,
    switchProfile,
    addProfile,
    toggleWatchlist,
    toggleWatchedMedia,
    toggleWatchedEpisode,
    markItemWatched,
    markSeasonWatched,
    markSeriesWatched,
    saveProgress,
    clearProgress,
    addTvReminder,
    removeTvReminder,
    setPreferredChannelVersion,
    addSearchHistory,
    clearSearchHistory,
    createCollection,
    deleteCollection,
    toggleMediaInCollection,
    enrichMediaItem,
    upsertSource,
    deleteSource,
    toggleSourceEnabled,
    toggleSourceActiveInGuide,
    importSourceData,
    addCustomMediaItems,
    plexAuditRows,
    togglePlexSectionSelection,
    locateTitleInPlex,
    clearImageCacheOnly,
    applyPlexSyncResults,
    disconnectPlexAccount,
    applyStremioSyncResults,
    disconnectStremioAccount,
    setChannelOrder,
    setGroupOrder,
    updateChannelCustomization,
    updateGroupCustomization,
    batchUpdateGroupVisibility,
    batchUpdateChannelVisibility,
    batchUpdateMovieGroupVisibility,
    batchUpdateSeriesGroupVisibility,
    recordChannelWatch,
    toggleFavoriteChannel,
    createFavoriteList,
    renameFavoriteList,
    deleteFavoriteList,
    exportConfigJson,
    exportSafeLayoutJson,
    importConfigJson,
    applyRemoteVault,
    resetAllData,
  };

  return <MediaStoreContext.Provider value={value}>{children}</MediaStoreContext.Provider>;
};

export function useMediaStore(): MediaStoreValue {
  const ctx = useContext(MediaStoreContext);
  if (!ctx) throw new Error('useMediaStore debe usarse dentro de MediaStoreProvider');
  return ctx;
}
