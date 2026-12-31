export type SourceType = 'plex' | 'iptv' | 'stremio' | 'catalog';

export type MediaKind = 'movie' | 'series';

export type VideoQuality =
  | '4K DV/HDR10+'
  | '4K HDR'
  | '4K'
  | '1080p HDR'
  | '1080p'
  | '720p'
  | 'SD'
  | 'Desconocida'
  | 'CAM/TS';

export type NavTab = 'home' | 'movies' | 'series' | 'live' | 'mylist' | 'upcoming';

export type AspectRatioMode = 'contain' | 'cover' | '16:9';

export type GridDensity = 'sm' | 'md' | 'lg';

export type LibraryViewMode = 'grid' | 'list';

export type LibrarySortBy =
  | 'added'
  | 'title_asc'
  | 'title_desc'
  | 'year_desc'
  | 'rating_desc'
  | 'duration_desc'
  | 'popularity';

export type ChannelSortMode =
  | 'default'
  | 'alpha_asc'
  | 'alpha_desc'
  | 'number'
  | 'most_watched'
  | 'recent';

export type MediaEditionType =
  | 'theatrical'
  | 'extended'
  | 'directors_cut'
  | 'unrated'
  | 'remastered'
  | 'special'
  | 'unknown';

export type CastilianStatus =
  | 'confirmed_castilian'
  | 'ambiguous_spanish'
  | 'latam'
  | 'foreign'
  | 'unknown';

export type ProviderAvailabilityLabel =
  | 'Disponible'
  | 'Disponible en otro idioma'
  | 'No disponible'
  | 'Proveedor desconectado'
  | 'No verificado';

export interface ManualMatchOverride {
  id: string;
  action: 'relink' | 'merge' | 'split' | 'custom_poster';
  sourceKey: string;
  targetCanonicalId?: string;
  excludedCanonicalId?: string;
  tmdbId?: number;
  imdbId?: string;
  tvdbId?: number;
  customPoster?: string;
  note?: string;
  createdAt: number;
}

export interface CatalogSyncProviderState {
  sourceId: string;
  sourceType: SourceType;
  name: string;
  status: 'idle' | 'syncing' | 'ok' | 'offline' | 'error';
  lastSyncedAt?: number;
  lastError?: string;
  itemCount?: number;
  etag?: string;
  lastModified?: string;
  fingerprint?: string;
}

export interface SourceHealthMetric {
  sourceId: string;
  online: boolean;
  errorCount: number;
  lastErrorAt?: number;
  avgStartupMs?: number;
  stabilityScore?: number; // 0-100
}

export interface ArtworkPalette {
  from: string;
  via: string;
  to: string;
  accent: string;
  motif: 'orbit' | 'noir' | 'glacier' | 'beacon' | 'prism' | 'horizon' | 'waves' | 'cinema';
}

export interface WatchProvider {
  providerId: number;
  providerName: string;
  logoUrl: string;
}

export interface WatchProvidersByRegion {
  region: string;
  link?: string;
  flatrate: WatchProvider[];
  rent: WatchProvider[];
  buy: WatchProvider[];
}

export interface StreamSource {
  id: string;
  sourceId: string;
  sourceType: SourceType;
  serverName: string;
  url: string;
  format: 'hls' | 'mp4';
  quality: VideoQuality;
  qualityScore?: number;
  qualityLabel?: string;
  isLowQuality?: boolean;
  fileSize?: string;
  addonName?: string;
  language?: string;
  castilianStatus?: CastilianStatus;
  confirmedCastilianAudio?: boolean;
  iptvCategory?: string;
  edition?: MediaEditionType;
  editionLabel?: string;
  directPlay?: boolean;
  compatible?: boolean;
  available?: boolean;
  providerOnline?: boolean;
  stabilityScore?: number;
  avgStartMs?: number;
  errorCount?: number;
  externalItemId?: string;
  durationSec?: number;
  codec?: string;
  subtitles?: Array<{ lang: string; label: string; url?: string }>;
  audioTracks?: Array<{ lang: string; label: string }>;
  bitrateMbps?: number;
  // Stremio P2P / Torrent streams (never passed directly to <video>)
  isP2p?: boolean;
  infoHash?: string;
  fileIdx?: number;
  magnetUrl?: string;
  stremioDeepLink?: string;
  streamTitle?: string;
  /** Plex account + Plex Home user isolation key (never contains token) */
  plexAccountScope?: string;
  /** Plex server machineIdentifier */
  plexMachineId?: string;
  /** Plex item ratingKey */
  plexRatingKey?: string;
  /** Plex library section key & display title */
  plexSectionKey?: string;
  plexSectionTitle?: string;
  /** Parent/grandparent keys for episodes & seasons */
  plexParentRatingKey?: string;
  plexGrandparentRatingKey?: string;
  /** Specific Media.id + Part.id so multiple versions/editions coexist cleanly */
  plexMediaId?: string;
  plexPartId?: string;
  /** Whether /all omitted Stream tracks and on-demand metadata check is pending */
  tracksPendingHydration?: boolean;
  /** Whether access to this source/section was revoked (401/403) */
  revoked?: boolean;
}

export interface PlexSeriesMeta {
  serverUrl: string;
  plexToken: string;
  machineId: string;
  ratingKey: string;
  sectionKey?: string;
  sectionTitle?: string;
  sourceId: string;
  accountScope?: string;
  serverName?: string;
  episodesHydrated?: boolean;
  episodesPending?: boolean;
}

export type PlexSectionStatus =
  | 'ok'
  | 'no_permissions'
  | 'unselected'
  | 'unsupported'
  | 'empty'
  | 'offline'
  | 'incomplete';

export interface PlexDiscardedRecord {
  key: string;
  title?: string;
  reason: string;
}

export interface PlexLibraryDiagnostic {
  accountScope: string;
  serverId: string;
  serverName: string;
  machineIdentifier: string;
  sectionKey: string;
  sectionTitle: string;
  sectionType: 'movie' | 'show' | 'artist' | 'photo' | 'home_video' | 'other';
  /** Separate reporting units: never mix movies, series, seasons, episodes */
  unit: 'películas' | 'series' | 'temporadas' | 'episodios' | 'vídeos personales' | 'no soportado';
  owned: boolean;
  serverReachable: boolean;
  selected: boolean;
  status: PlexSectionStatus;
  statusDetail?: string;
  reportedTotal?: number;
  receivedRaw: number;
  uniqueKeysCount: number;
  pageDuplicates: number;
  discarded: PlexDiscardedRecord[];
  savedCount: number;
  seasonsCount?: number;
  episodesCount?: number;
  pendingCount: number;
  errors: string[];
  receivedKeys: string[];
  mappedKeys: string[];
  savedKeys: string[];
  receivedTitlesByKey?: Record<string, string>;
  pagesFetched: number;
  incomplete: boolean;
  lastSyncedAt?: number;
}

export interface PlexServerLibraryPref {
  sectionKey: string;
  title: string;
  type: 'movie' | 'show' | 'artist' | 'photo' | 'home_video' | 'other';
  selected: boolean;
  explicitlyExcluded?: boolean;
  lastStatus?: PlexSectionStatus;
}

export interface PlexServerSyncReport {
  accountScope: string;
  serverId: string;
  machineIdentifier: string;
  serverName: string;
  owned: boolean;
  connectionType: 'https_direct' | 'https_relay' | 'http_local' | 'offline';
  reachable: boolean;
  revoked?: boolean;
  libraries: PlexLibraryDiagnostic[];
  lastSyncedAt: number;
  errors: string[];
}

export interface Episode {
  id: string;
  seasonNumber: number;
  seasonName?: string;
  episodeNumber: number;
  endEpisodeNumber?: number; // For double episodes (e.g. S01E01-E02)
  isSpecial?: boolean;
  title: string;
  synopsis: string;
  synopsisMissingEs?: boolean;
  durationMinutes: number;
  releaseDate?: string;
  thumbnail?: string;
  artworkPalette?: ArtworkPalette;
  sources: StreamSource[];
  introStartSec?: number;
  introEndSec?: number;
  edition?: MediaEditionType;
  editionLabel?: string;
  plexCompositeKey?: string;
}

export interface SeasonSummary {
  seasonNumber: number;
  name: string;
  episodeCount: number;
  airDate?: string;
  poster?: string;
  overview?: string;
}

export interface XtreamSeriesMeta {
  sourceId: string;
  server: string;
  username: string;
  password: string;
  seriesId: string;
  playlistName: string;
}

export interface MediaEditionGroup {
  edition: MediaEditionType;
  label: string;
  sources: StreamSource[];
}

export interface MediaItem {
  id: string;
  imdbId?: string;
  tmdbId?: number;
  tvdbId?: number;
  kind: MediaKind;
  title: string;
  originalTitle?: string;
  alternativeTitles?: string[];
  year: number;
  releaseDate?: string; // ISO YYYY-MM-DD
  statusLabel?: string; // Castellano: Estrenada, En emisión, Finalizada, Próximamente
  durationMinutes: number;
  rating: number;
  popularity: number;
  genres: string[];
  synopsis: string;
  synopsisMissingEs?: boolean;
  cast: string[];
  director?: string;
  ageRating: 'TP' | '+7' | '+12' | '+16' | '+18';
  isKidsFriendly: boolean;
  poster?: string;
  backdrop?: string;
  logoUrl?: string;
  trailerUrl?: string;
  watchProviders?: WatchProvidersByRegion;
  ambientColor: string;
  artworkPalette: ArtworkPalette;
  addedAt: number;
  catalogOrigin?: 'cinemeta' | 'tmdb' | 'tvmaze' | 'user';
  detailLoaded?: boolean;
  isDemo?: boolean;
  language?: string;
  codec?: string;
  tmdbEnriched?: boolean;
  iptvGroup?: string;
  edition?: MediaEditionType;
  editionLabel?: string;
  editions?: MediaEditionGroup[];
  matchConfidence?: number;
  matchLevel?: number;
  needsVerification?: boolean;
  xtreamSeriesMeta?: XtreamSeriesMeta;
  plexSeriesMeta?: PlexSeriesMeta;
  /** Account-scoped composite Plex key: accountScope::machineId::ratingKey */
  plexCompositeKey?: string;
  plexAccountScope?: string;
  plexMachineId?: string;
  plexRatingKey?: string;
  plexSectionKey?: string;
  plexSectionTitle?: string;
  isPersonalVideo?: boolean;
  pendingRepairReason?: string;
  sources: StreamSource[];
  seasons?: SeasonSummary[];
  loadedSeasonNumbers?: number[];
  episodes?: Episode[];
}

export interface EpgProgram {
  id: string;
  channelId: string;
  title: string;
  description: string;
  category: string;
  startTime: number; // epoch ms
  endTime: number; // epoch ms
  hasCatchup?: boolean;
  poster?: string;
  episodeLabel?: string;
}

export interface ChannelAlternativeVersion {
  channelId: string;
  sourceId: string;
  name: string;
  streamUrl: string;
  format: 'hls' | 'mp4';
  quality: VideoQuality;
  codec?: string;
  language?: string;
  epgId?: string;
}

export interface LiveChannel {
  id: string;
  sourceId: string;
  playlistName: string;
  number: number;
  name: string;
  rawName?: string;
  group: string;
  logo?: string;
  logoColor: string;
  streamUrl: string;
  format: 'hls' | 'mp4';
  quality: VideoQuality;
  language?: string;
  codec?: string;
  epgId?: string;
  hasCatchup?: boolean;
  isKidsFriendly: boolean;
  isAdult?: boolean;
  isDemo?: boolean;
  alternativeVersions?: ChannelAlternativeVersion[];
}

export interface SourceConfig {
  id: string;
  type: SourceType;
  name: string;
  enabled: boolean;
  createdAt: number;
  lastSyncedAt?: number;
  itemCount?: number;
  status?: 'ok' | 'warning' | 'error';
  statusMessage?: string;
  // Plex
  serverUrl?: string;
  plexToken?: string;
  plexServerMachineId?: string;
  plexOwned?: boolean;
  plexOnline?: boolean;
  plexMovieCount?: number;
  plexSeriesCount?: number;
  plexConnectionKind?: 'https_direct' | 'https_relay' | 'http_local';
  plexAccountScope?: string;
  plexLibraries?: PlexServerLibraryPref[];
  // Stremio
  manifestUrl?: string;
  supportsStream?: boolean;
  stremioResources?: Array<'catalog' | 'meta' | 'stream'>;
  stremioAddonId?: string;
  fromStremioAccount?: boolean;
  // IPTV
  iptvMode?: 'm3u_url' | 'm3u_file' | 'xtream';
  m3uUrl?: string;
  xtreamServer?: string;
  xtreamUser?: string;
  xtreamPass?: string;
  epgUrl?: string;
  epgOffsetHours?: number;
  activeInGuide?: boolean;
  hasHttpStreams?: boolean;
  etag?: string;
  lastModified?: string;
  // Own catalog (legacy compatibility only)
  catalogMode?: 'direct' | 'local' | 'webdav' | 'import';
  webdavUrl?: string;
}

export interface PlexHomeUserSummary {
  id: number;
  uuid: string;
  title: string;
  username?: string;
  thumb?: string;
  protected: boolean;
  admin: boolean;
  restricted: boolean;
}

export interface PlexAccountState {
  authToken: string;
  userId?: number;
  userUuid?: string;
  username: string;
  email?: string;
  thumb?: string;
  clientIdentifier?: string;
  activeHomeUserUuid?: string;
  activeHomeUserTitle?: string;
  homeUsers?: PlexHomeUserSummary[];
  accountScope?: string;
  connectedAt: number;
  lastSyncedAt?: number;
}

export interface StremioAccountState {
  authKey: string;
  email: string;
  userId?: string;
  fullname?: string;
  connectedAt: number;
  lastSyncedAt?: number;
  syncedAddonCount?: number;
  syncedLibraryCount?: number;
}

export interface WatchProgress {
  mediaId: string;
  canonicalKey?: string; // Stable cross-provider ID (imdbId/tmdbId/canonical)
  episodeId?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  sourceId: string;
  providerType?: SourceType;
  edition?: MediaEditionType;
  currentTimeSec: number;
  durationSec: number;
  updatedAt: number;
  completed?: boolean;
}

export interface UserCollection {
  id: string;
  name: string;
  mediaIds: string[];
  createdAt: number;
}

export interface FavoriteChannelList {
  id: string;
  name: string;
  channelIds: string[];
}

export interface ChannelCustomization {
  customName?: string;
  customNumber?: number;
  customGroup?: string;
  customLogo?: string;
  customEpgId?: string;
  hidden?: boolean;
  watchCount?: number;
  lastWatchedAt?: number;
}

export interface GroupCustomization {
  customName?: string;
  hidden?: boolean;
}

export interface UserProfile {
  id: string;
  name: string;
  isKids: boolean;
  avatarColor: string;
  watchlistIds: string[];
  watchedMediaIds: string[];
  watchedEpisodeIds: string[];
  progress: Record<string, WatchProgress>;
  collections: UserCollection[];
  history: Array<{ mediaId: string; episodeId?: string; watchedAt: number }>;
}

export type PreferredStreamFormat = 'auto' | 'hls' | 'mp4';

export type BufferProfile = 'auto' | 'fast_start' | 'balanced' | 'unstable';
export type PerformanceMode = 'auto' | 'normal' | 'performance';
export type StartScreenOption = 'home' | 'movies' | 'series' | 'live' | 'last_tab' | 'last_channel';

export interface SubtitleStyleSettings {
  size: 'sm' | 'md' | 'lg';
  color: 'white' | 'yellow' | 'cyan';
  background: 'none' | 'semi' | 'solid';
  offsetSec: number;
}

export interface TvReminder {
  id: string;
  channelId: string;
  channelName: string;
  programId: string;
  programTitle: string;
  startTime: number;
  endTime: number;
  leadMinutes: 0 | 5 | 10 | 15;
  createdAt: number;
}

export interface AppSettings {
  appName: string;
  corsProxyUrl: string;
  tmdbApiKey: string;
  region: string;
  language: string;
  showDemoCatalog: boolean;
  hideEmptyGroups: boolean;
  hideDuplicateChannels: boolean;
  groupChannelVersions?: boolean;
  hideAdultIptv?: boolean;
  subtitlesEnabledByDefault?: boolean;
  castilianIptvCategories?: string[];
  homeRowOrder?: string[];
  hiddenHomeRows?: string[];
  channelSortMode: ChannelSortMode;
  groupSortMode: 'default' | 'alpha_asc' | 'alpha_desc';
  sourcePriority: SourceType[];
  preferredStreamFormat: PreferredStreamFormat;
  defaultEpgOffsetHours: number;
  autoPlayNextEpisode?: boolean;
  autoSkipIntro?: boolean;
  hideWatchedInHome?: boolean;
  /** Complementary UX, playback & performance settings */
  startScreen?: StartScreenOption;
  lastActiveTab?: NavTab;
  onlyAvailableContent?: boolean;
  bufferProfile?: BufferProfile;
  performanceMode?: PerformanceMode;
  mobileDataSaver?: boolean;
  seekStepSeconds?: 10 | 15 | 30 | 60;
  upNextCountdownSeconds?: 5 | 10 | 15;
  completionThresholdPct?: 90 | 92 | 95;
  hideEpisodeSpoilers?: boolean;
  subtitleStyle?: SubtitleStyleSettings;
}

export interface PlaybackSession {
  mode: 'vod' | 'live';
  mediaItem?: MediaItem;
  episode?: Episode;
  streamSource?: StreamSource;
  channel?: LiveChannel;
  startTimeSec?: number;
  failoverCandidates?: StreamSource[];
}

export interface PersistedState {
  version: number;
  settings: AppSettings;
  activeProfileId: string;
  profiles: UserProfile[];
  sources: SourceConfig[];
  customMedia: MediaItem[];
  customChannels: LiveChannel[];
  customEpg: EpgProgram[];
  channelOrder: string[];
  groupOrder: string[];
  channelCustomizations: Record<string, ChannelCustomization>;
  groupCustomizations: Record<string, GroupCustomization>;
  hiddenMovieGroups?: string[];
  hiddenSeriesGroups?: string[];
  favoriteChannelLists: FavoriteChannelList[];
  manualMatchOverrides?: ManualMatchOverride[];
  epgManualBindings?: Record<string, string>;
  providerSyncState?: Record<string, CatalogSyncProviderState>;
  tvReminders?: TvReminder[];
  preferredChannelVersion?: Record<string, string>;
  searchHistory?: string[];
  plexAccount?: PlexAccountState;
  plexDiagnostics?: Record<string, PlexServerSyncReport>;
  stremioAccount?: StremioAccountState;
  lastChannelId?: string;
  previousChannelId?: string;
}

/** Lightweight state slice stored synchronously in localStorage */
export type LightweightPrefsState = Omit<PersistedState, 'customMedia' | 'customChannels' | 'customEpg'>;

/** Heavy imported catalog payload stored asynchronously in IndexedDB */
export interface CatalogDbPayload {
  customMedia: MediaItem[];
  customChannels: LiveChannel[];
  customEpg: EpgProgram[];
}
