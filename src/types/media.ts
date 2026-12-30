export type SourceType = 'plex' | 'stremio' | 'iptv' | 'catalog';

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

export type NavTab = 'home' | 'movies' | 'series' | 'upcoming' | 'live' | 'mylist';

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
}

export interface Episode {
  id: string;
  seasonNumber: number;
  seasonName?: string;
  episodeNumber: number;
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

export interface MediaItem {
  id: string;
  imdbId?: string;
  tmdbId?: number;
  kind: MediaKind;
  title: string;
  originalTitle?: string;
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
  xtreamSeriesMeta?: XtreamSeriesMeta;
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
  isDemo?: boolean;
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
  // Own catalog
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
  episodeId?: string;
  sourceId: string;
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

export interface AppSettings {
  appName: string;
  corsProxyUrl: string;
  tmdbApiKey: string;
  region: string;
  language: string;
  showDemoCatalog: boolean;
  hideEmptyGroups: boolean;
  hideDuplicateChannels: boolean;
  channelSortMode: ChannelSortMode;
  groupSortMode: 'default' | 'alpha_asc' | 'alpha_desc';
  sourcePriority: SourceType[];
  preferredStreamFormat: PreferredStreamFormat;
  defaultEpgOffsetHours: number;
  autoPlayNextEpisode?: boolean;
  autoSkipIntro?: boolean;
  hideWatchedInHome?: boolean;
}

export interface PlaybackSession {
  mode: 'vod' | 'live';
  mediaItem?: MediaItem;
  episode?: Episode;
  streamSource?: StreamSource;
  channel?: LiveChannel;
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
  plexAccount?: PlexAccountState;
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
