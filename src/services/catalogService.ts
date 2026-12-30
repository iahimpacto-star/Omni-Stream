import type { Episode, MediaItem, MediaKind } from '../types/media';
import { normalizeIptvTitle, pickPaletteForTitle } from '../utils/mediaParsers';
import { getReleaseState } from '../utils/qualityRanker';
import { mergeEpisodesAcrossSources, normalizeTitleForMatch } from './availabilityMatcher';
import { buildCatalogCacheKey, getDiscoverCache, setDiscoverCache } from './catalogDb';
import {
  DEFAULT_IMAGE_LANGUAGES,
  DEFAULT_LANGUAGE,
  DEFAULT_REGION,
  fetchLocalizedTmdbSeason,
  fetchTmdb,
  normalizeSpanishEpisodeName,
  resolveEffectiveTmdbKey,
  resolveLocalizedMedia,
  translateGenreToSpanish,
  type TmdbRawResult,
} from './tmdbService';

export { resolveEffectiveTmdbKey };

export const CATALOG_LIST_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
export const CATALOG_DETAIL_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const CATALOG_SEARCH_TTL_MS = 15 * 60 * 1000; // 15 minutes

const CINEMETA_BASE = 'https://v3-cinemeta.strem.io';

export interface CatalogEngineSettings {
  tmdbApiKey?: string;
  region?: string;
  language?: string;
}

export interface DiscoverCatalogBundle {
  engine: 'tmdb' | 'cinemeta';
  updatedAt: number;
  trendingMovies: MediaItem[];
  trendingSeries: MediaItem[];
  nowPlayingMovies: MediaItem[];
  popularMovies: MediaItem[];
  popularSeries: MediaItem[];
  topRatedMedia: MediaItem[];
  upcomingMedia: MediaItem[];
  allItems: MediaItem[];
  tmdbFallbackNotice?: string;
}

function parseRuntimeMinutes(raw?: string | number): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return Math.round(raw);
  if (typeof raw === 'string') {
    const m = raw.match(/(\d+)/);
    if (m) return parseInt(m[1], 10);
  }
  return 0;
}

function extractIsoDate(raw?: string): string | undefined {
  if (!raw) return undefined;
  const m = String(raw).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : undefined;
}

function stripHtmlTags(raw?: string): string {
  if (!raw) return '';
  return raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function isKidsGenres(genres: string[]): boolean {
  return genres.some((g) => /familia|infantil|animaci|family|kids|animation/i.test(g));
}

async function fetchJson<T>(url: string, init?: RequestInit, timeoutMs = 10_000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

interface CinemetaRawMeta {
  id?: string;
  imdb_id?: string;
  moviedb_id?: number;
  type?: string;
  name?: string;
  description?: string;
  poster?: string;
  background?: string;
  imdbRating?: string | number;
  released?: string;
  releaseInfo?: string;
  year?: string | number;
  runtime?: string;
  genres?: string[];
  genre?: string[];
  cast?: string[];
  director?: string[] | string;
  popularity?: number;
  trailers?: Array<{ source?: string; type?: string }>;
  trailerStreams?: Array<{ ytId?: string }>;
  videos?: Array<{
    id?: string;
    name?: string;
    title?: string;
    season?: number;
    episode?: number;
    number?: number;
    overview?: string;
    description?: string;
    thumbnail?: string;
    released?: string;
    firstAired?: string;
  }>;
}

function mapCinemetaToMediaItem(raw: CinemetaRawMeta, fallbackKind: MediaKind, rankIndex = 0): MediaItem | null {
  const imdbId = raw.imdb_id || (raw.id && /^tt\d+/.test(raw.id) ? raw.id : undefined);
  const id = imdbId || raw.id;
  const title = (raw.name || '').trim();
  if (!id || !title) return null;

  const kind: MediaKind = raw.type === 'series' ? 'series' : raw.type === 'movie' ? 'movie' : fallbackKind;
  const releaseDate = extractIsoDate(raw.released);
  const yearMatch = String(raw.year || raw.releaseInfo || releaseDate || '').match(/\d{4}/);
  const year = yearMatch ? parseInt(yearMatch[0], 10) : new Date().getFullYear();

  const rawGenres =
    Array.isArray(raw.genres) && raw.genres.length
      ? raw.genres
      : Array.isArray(raw.genre)
      ? raw.genre
      : [];
  const genres = rawGenres.map(translateGenreToSpanish).filter(Boolean).slice(0, 4);

  const ratingNum = Number(raw.imdbRating);
  const rating = Number.isFinite(ratingNum) && ratingNum > 0 ? Number(ratingNum.toFixed(1)) : 0;

  const palette = pickPaletteForTitle(title);
  const poster = raw.poster
    ? raw.poster.replace('/poster/small/', '/poster/medium/')
    : imdbId
    ? `https://images.metahub.space/poster/medium/${imdbId}/img`
    : undefined;
  const backdrop =
    raw.background ||
    (imdbId ? `https://images.metahub.space/background/medium/${imdbId}/img` : poster);

  const ytId = raw.trailers?.[0]?.source || raw.trailerStreams?.[0]?.ytId;
  const trailerUrl = ytId ? `https://www.youtube.com/watch?v=${ytId}` : undefined;

  const director = Array.isArray(raw.director)
    ? raw.director.filter(Boolean).join(', ')
    : typeof raw.director === 'string'
    ? raw.director
    : undefined;

  let episodes: Episode[] | undefined;
  if (kind === 'series' && Array.isArray(raw.videos) && raw.videos.length > 0) {
    const filteredVideos = raw.videos
      .filter((v) => typeof v.season === 'number' && v.season > 0)
      .sort((a, b) => a.season! - b.season! || (a.episode || a.number || 0) - (b.episode || b.number || 0));

    episodes = filteredVideos.slice(0, 120).map((v, idx) => {
      const seasonNumber = v.season || 1;
      const episodeNumber = v.episode || v.number || idx + 1;
      return {
        id: v.id || `${id}:${seasonNumber}:${episodeNumber}`,
        seasonNumber,
        seasonName: `Temporada ${seasonNumber}`,
        episodeNumber,
        title: normalizeSpanishEpisodeName(v.name || v.title, episodeNumber),
        synopsis: v.overview || v.description || '',
        durationMinutes: parseRuntimeMinutes(raw.runtime) || 45,
        releaseDate: extractIsoDate(v.released || v.firstAired),
        thumbnail: v.thumbnail || backdrop,
        sources: [],
      };
    });
  }

  const kids = isKidsGenres(genres);
  const popularity =
    typeof raw.popularity === 'number' && raw.popularity > 0
      ? Math.min(100, Math.round(60 + raw.popularity * 5))
      : Math.max(50, 99 - rankIndex);

  return {
    id,
    imdbId,
    tmdbId: typeof raw.moviedb_id === 'number' ? raw.moviedb_id : undefined,
    kind,
    title,
    originalTitle: title,
    year,
    releaseDate,
    durationMinutes: parseRuntimeMinutes(raw.runtime) || (kind === 'series' ? 48 : 115),
    rating,
    popularity,
    genres: genres.length ? genres : [kind === 'series' ? 'Serie' : 'Cine'],
    synopsis: (raw.description || '').trim(),
    cast: Array.isArray(raw.cast) ? raw.cast.slice(0, 8) : [],
    director: director || undefined,
    ageRating: kids ? 'TP' : '+12',
    isKidsFriendly: kids,
    poster,
    backdrop,
    trailerUrl,
    ambientColor: palette.accent,
    artworkPalette: palette,
    addedAt: Date.now() - rankIndex * 60_000,
    catalogOrigin: 'cinemeta',
    sources: [],
    episodes,
  };
}

interface TvMazeShow {
  id: number;
  name?: string;
  language?: string | null;
  weight?: number;
  premiered?: string;
  summary?: string;
  genres?: string[];
  runtime?: number;
  averageRuntime?: number;
  rating?: { average?: number | null };
  image?: { medium?: string; original?: string };
  externals?: { imdb?: string | null };
}

interface TvMazeWebEntry {
  airdate?: string;
  show?: TvMazeShow;
  _embedded?: {
    show?: TvMazeShow;
  };
}

function scoreTvMazeShow(show: TvMazeShow): number {
  let score = (show.weight || 0) + (show.rating?.average || 0) * 8;
  const lang = (show.language || '').toLowerCase();
  if (lang === 'spanish') score += 60;
  else if (lang === 'english') score += 45;
  else if (lang === 'french' || lang === 'german' || lang === 'italian' || lang === 'portuguese') score += 20;
  if (show.name && /^[A-Za-z0-9À-ÿ\s:'"&!?,.\-()]+$/.test(show.name)) score += 35;
  if (show.externals?.imdb) score += 25;
  return score;
}

async function fetchKeylessUpcomingFromTvMaze(nowMs = Date.now()): Promise<MediaItem[]> {
  const dayOffsets = [1, 3, 7, 14, 21, 30];
  const dateStrings = dayOffsets.map((offset) => {
    const d = new Date(nowMs + offset * 86_400_000);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  });

  const perDateResults = await Promise.all(
    dateStrings.map(async (dateStr) => {
      const [usRes, webRes] = await Promise.allSettled([
        fetchJson<TvMazeWebEntry[]>(`https://api.tvmaze.com/schedule?country=US&date=${dateStr}`, undefined, 6000),
        fetchJson<TvMazeWebEntry[]>(`https://api.tvmaze.com/schedule/web?date=${dateStr}`, undefined, 6000),
      ]);
      const combined: TvMazeWebEntry[] = [];
      if (usRes.status === 'fulfilled' && Array.isArray(usRes.value)) combined.push(...usRes.value);
      if (webRes.status === 'fulfilled' && Array.isArray(webRes.value)) combined.push(...webRes.value);
      return { dateStr, entries: combined };
    })
  );

  const seen = new Set<string>();
  const items: MediaItem[] = [];
  const MAX_PER_DATE = 5;

  for (const bucket of perDateResults) {
    const rankedCandidates = bucket.entries
      .map((entry) => ({ entry, show: entry.show || entry._embedded?.show }))
      .filter((pair): pair is { entry: TvMazeWebEntry; show: TvMazeShow } =>
        Boolean(pair.show?.name && pair.entry.airdate && (pair.show.image?.medium || pair.show.image?.original))
      )
      .sort((a, b) => scoreTvMazeShow(b.show) - scoreTvMazeShow(a.show));

    let addedForDate = 0;
    for (const { entry, show } of rankedCandidates) {
      if (addedForDate >= MAX_PER_DATE) break;
      const imdbId = show.externals?.imdb || undefined;
      const uniqueKey = imdbId || `tvmaze-${show.id}`;
      if (seen.has(uniqueKey)) continue;

      const airdate = entry.airdate || bucket.dateStr;
      const releaseState = getReleaseState(airdate, nowMs);
      if (!releaseState.isUpcoming) continue;

      seen.add(uniqueKey);
      addedForDate += 1;
      const title = show.name || 'Estreno';
      const genres = (show.genres || []).map(translateGenreToSpanish).filter(Boolean).slice(0, 3);
      const palette = pickPaletteForTitle(title);
      const kids = isKidsGenres(genres);

      items.push({
        id: imdbId || `tvmaze-${show.id}`,
        imdbId,
        kind: 'series',
        title,
        originalTitle: title,
        year: parseInt(airdate.slice(0, 4), 10) || new Date(nowMs).getFullYear(),
        releaseDate: airdate,
        statusLabel: 'Próximamente',
        durationMinutes: show.averageRuntime || show.runtime || 45,
        rating: show.rating?.average ? Number(show.rating.average.toFixed(1)) : 0,
        popularity: Math.min(98, Math.max(60, Math.round(show.weight || 78))),
        genres: genres.length ? genres : ['Serie'],
        synopsis: stripHtmlTags(show.summary) || 'Próximo estreno programado en plataformas digitales.',
        cast: [],
        ageRating: kids ? 'TP' : '+12',
        isKidsFriendly: kids,
        poster: show.image?.original || show.image?.medium,
        backdrop: show.image?.original || show.image?.medium,
        ambientColor: palette.accent,
        artworkPalette: palette,
        addedAt: nowMs,
        catalogOrigin: 'tvmaze',
        sources: [],
      });
    }
  }

  return items
    .sort((a, b) => (a.releaseDate || '').localeCompare(b.releaseDate || ''))
    .slice(0, 30);
}

function dedupeMediaList(lists: MediaItem[][]): MediaItem[] {
  const map = new Map<string, MediaItem>();
  for (const list of lists) {
    for (const item of list) {
      const key = item.imdbId
        ? `${item.kind}::${item.imdbId}`
        : item.tmdbId
        ? `${item.kind}::tmdb-${item.tmdbId}`
        : `${item.kind}::${item.id}`;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, item);
      } else {
        map.set(key, {
          ...existing,
          imdbId: existing.imdbId || item.imdbId,
          tmdbId: existing.tmdbId || item.tmdbId,
          releaseDate: existing.releaseDate || item.releaseDate,
          statusLabel: existing.statusLabel || item.statusLabel,
          poster: existing.poster || item.poster,
          backdrop: existing.backdrop || item.backdrop,
          synopsis: existing.synopsis || item.synopsis,
          rating: existing.rating || item.rating,
        });
      }
    }
  }
  return Array.from(map.values());
}

async function loadCinemetaBundle(nowMs = Date.now()): Promise<DiscoverCatalogBundle> {
  const [topMoviesRes, topSeriesRes, ratedMoviesRes, ratedSeriesRes, upcomingTvRes] =
    await Promise.allSettled([
      fetchJson<{ metas?: CinemetaRawMeta[] }>(`${CINEMETA_BASE}/catalog/movie/top.json`),
      fetchJson<{ metas?: CinemetaRawMeta[] }>(`${CINEMETA_BASE}/catalog/series/top.json`),
      fetchJson<{ metas?: CinemetaRawMeta[] }>(`${CINEMETA_BASE}/catalog/movie/imdbRating.json`),
      fetchJson<{ metas?: CinemetaRawMeta[] }>(`${CINEMETA_BASE}/catalog/series/imdbRating.json`),
      fetchKeylessUpcomingFromTvMaze(nowMs),
    ]);

  const mapMetas = (res: PromiseSettledResult<{ metas?: CinemetaRawMeta[] }>, kind: MediaKind) => {
    if (res.status !== 'fulfilled' || !Array.isArray(res.value.metas)) return [];
    return res.value.metas
      .slice(0, 48)
      .map((m, idx) => mapCinemetaToMediaItem(m, kind, idx))
      .filter((x): x is MediaItem => Boolean(x));
  };

  const popularMovies = mapMetas(topMoviesRes, 'movie');
  const popularSeries = mapMetas(topSeriesRes, 'series');
  const ratedMovies = mapMetas(ratedMoviesRes, 'movie');
  const ratedSeries = mapMetas(ratedSeriesRes, 'series');
  const tvmazeUpcoming = upcomingTvRes.status === 'fulfilled' ? upcomingTvRes.value : [];

  const allCinemeta = dedupeMediaList([popularMovies, popularSeries, ratedMovies, ratedSeries]);
  const cinemetaUpcoming = allCinemeta.filter(
    (item) => item.releaseDate && getReleaseState(item.releaseDate, nowMs).isUpcoming
  );

  const upcomingMedia = dedupeMediaList([cinemetaUpcoming, tvmazeUpcoming]).sort((a, b) =>
    (a.releaseDate || '9999-12-31').localeCompare(b.releaseDate || '9999-12-31')
  );

  const topRatedMedia = dedupeMediaList([ratedMovies.slice(0, 15), ratedSeries.slice(0, 15)])
    .sort((a, b) => b.rating - a.rating)
    .slice(0, 24);

  const allItems = dedupeMediaList([
    popularMovies,
    popularSeries,
    ratedMovies,
    ratedSeries,
    upcomingMedia,
  ]);

  return {
    engine: 'cinemeta',
    updatedAt: nowMs,
    trendingMovies: popularMovies.slice(0, 20),
    trendingSeries: popularSeries.slice(0, 20),
    nowPlayingMovies: popularMovies.slice(0, 16),
    popularMovies,
    popularSeries,
    topRatedMedia,
    upcomingMedia,
    allItems,
  };
}

async function loadTmdbBundle(
  apiKey: string,
  region: string,
  language: string,
  nowMs = Date.now()
): Promise<DiscoverCatalogBundle> {
  const tomorrowDate = new Date(nowMs + 86_400_000);
  const tomorrowIso = `${tomorrowDate.getFullYear()}-${String(tomorrowDate.getMonth() + 1).padStart(2, '0')}-${String(
    tomorrowDate.getDate()
  ).padStart(2, '0')}`;

  const localeParams = {
    language,
    region,
    include_image_language: DEFAULT_IMAGE_LANGUAGES,
  };

  const [
    trendMovRes,
    trendTvRes,
    nowPlayingRes,
    popMovRes,
    popTvRes,
    topMovRes,
    topTvRes,
    upcomingMovRes,
    discoverUpMovRes,
    discoverUpTvRes,
  ] = await Promise.all([
    fetchTmdb<{ results: TmdbRawResult[] }>('/trending/movie/week', localeParams, apiKey),
    fetchTmdb<{ results: TmdbRawResult[] }>('/trending/tv/week', localeParams, apiKey),
    fetchTmdb<{ results: TmdbRawResult[] }>('/movie/now_playing', localeParams, apiKey),
    fetchTmdb<{ results: TmdbRawResult[] }>('/movie/popular', localeParams, apiKey),
    fetchTmdb<{ results: TmdbRawResult[] }>('/tv/popular', localeParams, apiKey),
    fetchTmdb<{ results: TmdbRawResult[] }>('/movie/top_rated', localeParams, apiKey),
    fetchTmdb<{ results: TmdbRawResult[] }>('/tv/top_rated', localeParams, apiKey),
    fetchTmdb<{ results: TmdbRawResult[] }>('/movie/upcoming', localeParams, apiKey),
    fetchTmdb<{ results: TmdbRawResult[] }>(
      '/discover/movie',
      {
        ...localeParams,
        sort_by: 'popularity.desc',
        'primary_release_date.gte': tomorrowIso,
      },
      apiKey
    ),
    fetchTmdb<{ results: TmdbRawResult[] }>(
      '/discover/tv',
      {
        ...localeParams,
        sort_by: 'popularity.desc',
        'first_air_date.gte': tomorrowIso,
      },
      apiKey
    ),
  ]);

  const mapList = (res: { results?: TmdbRawResult[] }, kind: MediaKind) =>
    (res.results || [])
      .map((r, idx) => resolveLocalizedMedia(r, kind, region, idx))
      .filter((x): x is MediaItem => Boolean(x));

  const trendingMovies = mapList(trendMovRes, 'movie');
  const trendingSeries = mapList(trendTvRes, 'series');
  const nowPlayingMovies = mapList(nowPlayingRes, 'movie');
  const popularMovies = dedupeMediaList([trendingMovies, nowPlayingMovies, mapList(popMovRes, 'movie')]);
  const popularSeries = dedupeMediaList([trendingSeries, mapList(popTvRes, 'series')]);
  const topRatedMovies = mapList(topMovRes, 'movie');
  const topRatedSeries = mapList(topTvRes, 'series');

  const topRatedMedia = dedupeMediaList([topRatedMovies.slice(0, 14), topRatedSeries.slice(0, 14)])
    .sort((a, b) => b.rating - a.rating)
    .slice(0, 24);

  const upcomingCandidates = dedupeMediaList([
    mapList(upcomingMovRes, 'movie'),
    mapList(discoverUpMovRes, 'movie'),
    mapList(discoverUpTvRes, 'series'),
  ]);

  const upcomingMedia = upcomingCandidates
    .filter((item) => item.releaseDate && getReleaseState(item.releaseDate, nowMs).isUpcoming)
    .sort((a, b) => (a.releaseDate || '9999-12-31').localeCompare(b.releaseDate || '9999-12-31'));

  const allItems = dedupeMediaList([
    trendingMovies,
    trendingSeries,
    nowPlayingMovies,
    popularMovies,
    popularSeries,
    topRatedMovies,
    topRatedSeries,
    upcomingMedia,
  ]);

  return {
    engine: 'tmdb',
    updatedAt: nowMs,
    trendingMovies,
    trendingSeries,
    nowPlayingMovies,
    popularMovies,
    popularSeries,
    topRatedMedia,
    upcomingMedia,
    allItems,
  };
}

/**
 * Loads the real auto-updating Discover catalog using versioned IndexedDB 6h TTL cache (`catalog_v2_es-ES:...`).
 * Automatically uses TMDB (es-ES / ES) when an API key/token is configured, or Cinemeta keyless fallback otherwise.
 */
export async function loadDiscoverCatalog(
  settings: CatalogEngineSettings,
  forceRefresh = false
): Promise<DiscoverCatalogBundle> {
  const apiKey = resolveEffectiveTmdbKey(settings.tmdbApiKey);
  const region = (settings.region || DEFAULT_REGION).toUpperCase();
  const language = settings.language || DEFAULT_LANGUAGE;
  const cacheKey = buildCatalogCacheKey(
    language,
    'discover_bundle',
    apiKey ? `tmdb:${region}` : 'cinemeta'
  );

  if (!forceRefresh) {
    const cached = await getDiscoverCache<DiscoverCatalogBundle>(cacheKey, CATALOG_LIST_TTL_MS);
    if (cached && cached.allItems && cached.allItems.length > 0) {
      return cached;
    }
  }

  if (apiKey) {
    try {
      const bundle = await loadTmdbBundle(apiKey, region, language);
      if (bundle.allItems.length > 0) {
        await setDiscoverCache(cacheKey, bundle);
        return bundle;
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Error al conectar con TMDB.';
      const fallback = await loadCinemetaBundle();
      return {
        ...fallback,
        tmdbFallbackNotice: `${reason} Mostrando catálogo de respaldo de Cinemeta.`,
      };
    }
  }

  const cinemetaBundle = await loadCinemetaBundle();
  if (cinemetaBundle.allItems.length > 0) {
    await setDiscoverCache(cacheKey, cinemetaBundle);
  }
  return cinemetaBundle;
}

/**
 * Loads a single TMDB series season in Castellano (with automatic selective es-MX backfill
 * for missing synopses or generic "Episode X" names) with 24h IndexedDB caching.
 */
export async function fetchSeriesSeasonEpisodes(
  tvId: number,
  seasonNumber: number,
  seriesId: string,
  settings: CatalogEngineSettings,
  seriesCleanBackdrop?: string,
  fallbackRuntime = 45,
  forceRefresh = false
): Promise<{ seasonName: string; episodes: Episode[] } | null> {
  const apiKey = resolveEffectiveTmdbKey(settings.tmdbApiKey);
  if (!apiKey || !tvId) return null;

  const region = (settings.region || DEFAULT_REGION).toUpperCase();
  const language = settings.language || DEFAULT_LANGUAGE;
  const seasonCacheKey = buildCatalogCacheKey(
    language,
    'season',
    `${region}:tv-${tvId}:s${seasonNumber}`
  );

  if (!forceRefresh) {
    const cached = await getDiscoverCache<{ seasonName: string; episodes: Episode[] }>(
      seasonCacheKey,
      CATALOG_DETAIL_TTL_MS
    );
    if (cached && Array.isArray(cached.episodes)) {
      return cached;
    }
  }

  try {
    const result = await fetchLocalizedTmdbSeason(
      tvId,
      seasonNumber,
      apiKey,
      seriesId,
      seriesCleanBackdrop,
      fallbackRuntime,
      language,
      region
    );
    if (result.episodes.length > 0) {
      await setDiscoverCache(seasonCacheKey, result);
    }
    return result;
  } catch {
    return null;
  }
}

/**
 * Fetches full detail metadata (24h versioned IndexedDB cache) for a movie or series:
 * - With TMDB: `language=es-ES&region=ES&append_to_response=external_ids,watch/providers,credits,release_dates,videos,images,translations&include_image_language=es-ES,es,null`,
 *   runs `resolveLocalizedMedia` cascade + `selectSpanishArtwork`, and for series loads full localized TMDB Season 1 episodes.
 * - Without TMDB: Cinemeta /meta/{type}/{imdbId}.json fallback.
 */
export async function fetchMediaDetail(
  item: MediaItem,
  settings: CatalogEngineSettings,
  forceRefresh = false
): Promise<MediaItem> {
  const apiKey = resolveEffectiveTmdbKey(settings.tmdbApiKey);
  const region = (settings.region || DEFAULT_REGION).toUpperCase();
  const language = settings.language || DEFAULT_LANGUAGE;
  const detailCacheKey = buildCatalogCacheKey(
    language,
    'detail',
    `${apiKey ? 'tmdb' : 'cinemeta'}:${region}:${item.kind}:${item.imdbId || item.tmdbId || item.id}`
  );

  if (!forceRefresh) {
    const cached = await getDiscoverCache<MediaItem>(detailCacheKey, CATALOG_DETAIL_TTL_MS);
    if (cached) {
      return {
        ...item,
        ...cached,
        sources: item.sources,
        detailLoaded: true,
      };
    }
  }

  let enriched: MediaItem = { ...item, detailLoaded: true };
  let tmdbSucceeded = false;

  // 1) Full Spanish TMDB detail + translations + images + localized first season
  if (apiKey) {
    try {
      let tmdbId = item.tmdbId;
      if (!tmdbId && item.imdbId) {
        const found = await fetchTmdb<{
          movie_results?: Array<{ id: number }>;
          tv_results?: Array<{ id: number }>;
        }>(
          `/find/${encodeURIComponent(item.imdbId)}`,
          { external_source: 'imdb_id', language, region },
          apiKey
        );
        tmdbId =
          item.kind === 'series'
            ? found.tv_results?.[0]?.id || found.movie_results?.[0]?.id
            : found.movie_results?.[0]?.id || found.tv_results?.[0]?.id;
      }

      if (!tmdbId) {
        const searchEndpoint = item.kind === 'series' ? '/search/tv' : '/search/movie';
        const searchRes = await fetchTmdb<{ results?: Array<{ id: number }> }>(
          searchEndpoint,
          { query: item.originalTitle || item.title, language, region },
          apiKey
        );
        tmdbId = searchRes.results?.[0]?.id;
      }

      if (tmdbId) {
        const endpoint = item.kind === 'series' ? `/tv/${tmdbId}` : `/movie/${tmdbId}`;
        const rawDetail = await fetchTmdb<TmdbRawResult>(
          endpoint,
          {
            language,
            region,
            append_to_response: 'external_ids,watch/providers,credits,release_dates,videos,images,translations',
            include_image_language: DEFAULT_IMAGE_LANGUAGES,
          },
          apiKey
        );

        const mapped = resolveLocalizedMedia(rawDetail, item.kind, region, 0);
        if (mapped) {
          tmdbSucceeded = true;
          enriched = {
            ...item,
            ...mapped,
            id: item.id,
            imdbId: mapped.imdbId || item.imdbId,
            tmdbId: mapped.tmdbId || item.tmdbId,
            poster: mapped.poster || item.poster,
            backdrop: mapped.backdrop || item.backdrop,
            synopsis: mapped.synopsis || item.synopsis,
            sources: item.sources,
            episodes: item.episodes,
            detailLoaded: true,
          };

          // Fetch localized TMDB episodes for the first available season (additional seasons load lazily in DetailModal)
          if (item.kind === 'series' && mapped.tmdbId) {
            const firstSeasonNum = mapped.seasons?.[0]?.seasonNumber ?? 1;
            const seasonRes = await fetchSeriesSeasonEpisodes(
              mapped.tmdbId,
              firstSeasonNum,
              item.id,
              settings,
              enriched.backdrop,
              enriched.durationMinutes || 45,
              forceRefresh
            );
            if (seasonRes && seasonRes.episodes.length > 0) {
              enriched = {
                ...enriched,
                episodes: mergeEpisodesAcrossSources(seasonRes.episodes, item.episodes),
                loadedSeasonNumbers: [firstSeasonNum],
                seasons: enriched.seasons?.map((s) =>
                  s.seasonNumber === firstSeasonNum ? { ...s, name: seasonRes.seasonName } : s
                ),
              };
            }
          }
        }
      }
    } catch {
      // Fall through to Cinemeta below
    }
  }

  // 2) Keyless Cinemeta IMDb discovery + enrichment:
  // Even without a TMDB key, resolve the real IMDb ID for IPTV VOD / Plex titles so Stremio addons
  // and cross-platform availability (Plex + Stremio + IPTV) always link up automatically.
  let imdbForCinemeta =
    enriched.imdbId || (/^tt\d{5,}$/i.test(item.id) ? item.id : undefined);

  if (!imdbForCinemeta) {
    try {
      const cType = item.kind === 'series' ? 'series' : 'movie';
      const cleanedQuery = normalizeIptvTitle(enriched.originalTitle || enriched.title).cleanTitle;
      if (cleanedQuery && cleanedQuery.length >= 2) {
        const searchRes = await fetchJson<{ metas?: CinemetaRawMeta[] }>(
          `${CINEMETA_BASE}/catalog/${cType}/top/search=${encodeURIComponent(cleanedQuery)}.json`,
          undefined,
          6500
        );
        const candidates = Array.isArray(searchRes.metas) ? searchRes.metas : [];
        if (candidates.length > 0) {
          const targetKey = normalizeTitleForMatch(cleanedQuery);
          const best =
            candidates.find((c) => {
              const candKey = normalizeTitleForMatch(c.name || '');
              const yearMatch = String(c.releaseInfo || c.year || '').match(/\b(19|20)\d{2}\b/);
              const candYear = yearMatch ? Number(yearMatch[0]) : 0;
              const yearOk = !enriched.year || !candYear || Math.abs(enriched.year - candYear) <= 2;
              return candKey === targetKey && yearOk;
            }) ||
            candidates.find((c) => normalizeTitleForMatch(c.name || '') === targetKey) ||
            candidates[0];

          const foundImdb = best?.imdb_id || (best?.id?.startsWith('tt') ? best.id : undefined);
          if (foundImdb) {
            imdbForCinemeta = foundImdb;
            enriched = {
              ...enriched,
              imdbId: foundImdb,
              originalTitle: enriched.originalTitle || best?.name || undefined,
              poster: enriched.poster || best?.poster,
              backdrop: enriched.backdrop || best?.background,
            };
          }
        }
      }
    } catch {
      // Ignore search failure and proceed with existing metadata
    }
  }

  if (
    imdbForCinemeta &&
    (!tmdbSucceeded || (item.kind === 'series' && (!enriched.episodes || enriched.episodes.length === 0)))
  ) {
    try {
      const cType = item.kind === 'series' ? 'series' : 'movie';
      const metaRes = await fetchJson<{ meta?: CinemetaRawMeta }>(
        `${CINEMETA_BASE}/meta/${cType}/${encodeURIComponent(imdbForCinemeta)}.json`,
        undefined,
        8500
      );
      if (metaRes.meta) {
        const mapped = mapCinemetaToMediaItem(metaRes.meta, item.kind, 0);
        if (mapped) {
          const mergedEpisodes =
            item.kind === 'series' && (enriched.episodes?.length || mapped.episodes?.length)
              ? mergeEpisodesAcrossSources(mapped.episodes, enriched.episodes)
              : enriched.episodes;
          enriched = {
            ...enriched,
            imdbId: enriched.imdbId || mapped.imdbId,
            tmdbId: enriched.tmdbId || mapped.tmdbId,
            title: tmdbSucceeded && enriched.title ? enriched.title : enriched.title || mapped.title,
            originalTitle: enriched.originalTitle || mapped.originalTitle || mapped.title,
            releaseDate: enriched.releaseDate || mapped.releaseDate,
            synopsis:
              enriched.synopsis && !/^disponible en /i.test(enriched.synopsis)
                ? enriched.synopsis
                : mapped.synopsis || enriched.synopsis,
            cast: enriched.cast.length ? enriched.cast : mapped.cast,
            director: enriched.director || mapped.director,
            durationMinutes: enriched.durationMinutes || mapped.durationMinutes,
            rating: enriched.rating || mapped.rating,
            poster: enriched.poster || mapped.poster,
            backdrop: enriched.backdrop || mapped.backdrop,
            trailerUrl: enriched.trailerUrl || mapped.trailerUrl,
            episodes: mergedEpisodes,
            detailLoaded: true,
          };
        }
      }
    } catch {
      // Keep existing item data
    }
  }

  await setDiscoverCache(detailCacheKey, enriched);
  return enriched;
}

/**
 * Real-time global search using TMDB `/search/multi?language=es-ES&region=ES` (when configured)
 * so both Spanish titles ("La jungla de cristal") and original titles ("Die Hard") return
 * localized Spanish titles with `originalTitle` preserved for source matching.
 */
export async function searchRealCatalog(
  query: string,
  settings: CatalogEngineSettings
): Promise<{ movies: MediaItem[]; series: MediaItem[]; engine: 'tmdb' | 'cinemeta' }> {
  const clean = query.trim();
  const apiKey = resolveEffectiveTmdbKey(settings.tmdbApiKey);
  if (clean.length < 2) {
    return { movies: [], series: [], engine: apiKey ? 'tmdb' : 'cinemeta' };
  }

  const region = (settings.region || DEFAULT_REGION).toUpperCase();
  const language = settings.language || DEFAULT_LANGUAGE;
  const cacheKey = buildCatalogCacheKey(
    language,
    'search',
    `${apiKey ? `tmdb:${region}` : 'cinemeta'}:${clean.toLowerCase()}`
  );

  const cached = await getDiscoverCache<{ movies: MediaItem[]; series: MediaItem[]; engine: 'tmdb' | 'cinemeta' }>(
    cacheKey,
    CATALOG_SEARCH_TTL_MS
  );
  if (cached) return cached;

  if (apiKey) {
    try {
      const multiRes = await fetchTmdb<{ results: TmdbRawResult[] }>(
        '/search/multi',
        { query: clean, language, region, include_adult: 'false' },
        apiKey
      );

      let movies = (multiRes.results || [])
        .filter((r) => r.media_type === 'movie')
        .slice(0, 14)
        .map((r, i) => resolveLocalizedMedia(r, 'movie', region, i))
        .filter((x): x is MediaItem => Boolean(x));

      let series = (multiRes.results || [])
        .filter((r) => r.media_type === 'tv')
        .slice(0, 14)
        .map((r, i) => resolveLocalizedMedia(r, 'series', region, i))
        .filter((x): x is MediaItem => Boolean(x));

      // If /search/multi returned sparse results for one category, top up with dedicated endpoints in es-ES
      if (movies.length === 0 || series.length === 0) {
        const [movFallback, tvFallback] = await Promise.allSettled([
          movies.length === 0
            ? fetchTmdb<{ results: TmdbRawResult[] }>('/search/movie', { query: clean, language, region }, apiKey)
            : Promise.resolve({ results: [] as TmdbRawResult[] }),
          series.length === 0
            ? fetchTmdb<{ results: TmdbRawResult[] }>('/search/tv', { query: clean, language, region }, apiKey)
            : Promise.resolve({ results: [] as TmdbRawResult[] }),
        ]);

        if (movies.length === 0 && movFallback.status === 'fulfilled') {
          movies = (movFallback.value.results || [])
            .slice(0, 14)
            .map((r, i) => resolveLocalizedMedia(r, 'movie', region, i))
            .filter((x): x is MediaItem => Boolean(x));
        }
        if (series.length === 0 && tvFallback.status === 'fulfilled') {
          series = (tvFallback.value.results || [])
            .slice(0, 14)
            .map((r, i) => resolveLocalizedMedia(r, 'series', region, i))
            .filter((x): x is MediaItem => Boolean(x));
        }
      }

      const result = { engine: 'tmdb' as const, movies, series };
      await setDiscoverCache(cacheKey, result);
      return result;
    } catch {
      // Fall back to Cinemeta search
    }
  }

  const encoded = encodeURIComponent(clean);
  const [movRes, serRes] = await Promise.allSettled([
    fetchJson<{ metas?: CinemetaRawMeta[] }>(`${CINEMETA_BASE}/catalog/movie/top/search=${encoded}.json`, undefined, 8000),
    fetchJson<{ metas?: CinemetaRawMeta[] }>(`${CINEMETA_BASE}/catalog/series/top/search=${encoded}.json`, undefined, 8000),
  ]);

  const movies =
    movRes.status === 'fulfilled' && Array.isArray(movRes.value.metas)
      ? movRes.value.metas
          .slice(0, 14)
          .map((m, i) => mapCinemetaToMediaItem(m, 'movie', i))
          .filter((x): x is MediaItem => Boolean(x))
      : [];

  const series =
    serRes.status === 'fulfilled' && Array.isArray(serRes.value.metas)
      ? serRes.value.metas
          .slice(0, 14)
          .map((m, i) => mapCinemetaToMediaItem(m, 'series', i))
          .filter((x): x is MediaItem => Boolean(x))
      : [];

  const result = { engine: 'cinemeta' as const, movies, series };
  await setDiscoverCache(cacheKey, result);
  return result;
}
