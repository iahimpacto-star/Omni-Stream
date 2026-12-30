import type {
  Episode,
  MediaItem,
  MediaKind,
  SeasonSummary,
  WatchProvider,
  WatchProvidersByRegion,
} from '../types/media';
import { pickPaletteForTitle } from '../utils/mediaParsers';

export const DEFAULT_LANGUAGE = 'es-ES';
export const DEFAULT_REGION = 'ES';
export const DEFAULT_IMAGE_LANGUAGES = 'es-ES,es,null';

export const TMDB_BASE = 'https://api.themoviedb.org/3';
export const TMDB_IMG_POSTER = 'https://image.tmdb.org/t/p/w500';
export const TMDB_IMG_BACKDROP = 'https://image.tmdb.org/t/p/w1280';
export const TMDB_IMG_STILL = 'https://image.tmdb.org/t/p/w500';
export const TMDB_IMG_LOGO = 'https://image.tmdb.org/t/p/w92';

export type TmdbKeyType = 'v4_bearer' | 'v3_api_key' | 'invalid';

export interface TmdbKeyTestResult {
  ok: boolean;
  keyType: TmdbKeyType;
  sampleTitle?: string;
  message: string;
}

export const GENRE_EN_TO_ES: Record<string, string> = {
  action: 'Acción',
  adventure: 'Aventura',
  animation: 'Animación',
  anime: 'Animación',
  biography: 'Biografía',
  comedy: 'Comedia',
  crime: 'Crimen',
  documentary: 'Documental',
  drama: 'Drama',
  family: 'Familia',
  fantasy: 'Fantasía',
  'film-noir': 'Cine negro',
  'game-show': 'Concurso',
  history: 'Historia',
  horror: 'Terror',
  kids: 'Infantil',
  music: 'Música',
  musical: 'Musical',
  mystery: 'Misterio',
  news: 'Noticias',
  reality: 'Reality',
  'reality-tv': 'Reality',
  romance: 'Romance',
  'sci-fi': 'Ciencia Ficción',
  'science fiction': 'Ciencia Ficción',
  short: 'Cortometraje',
  soap: 'Telenovela',
  sport: 'Deporte',
  sports: 'Deporte',
  talk: 'Talk Show',
  'talk-show': 'Talk Show',
  thriller: 'Suspense',
  'tv movie': 'Película de TV',
  war: 'Bélica',
  western: 'Western',
  'action & adventure': 'Acción y Aventura',
  'sci-fi & fantasy': 'Ciencia Ficción y Fantasía',
  'war & politics': 'Bélica y Política',
  supernatural: 'Sobrenatural',
  espionage: 'Espionaje',
  medical: 'Drama médico',
  legal: 'Drama legal',
  food: 'Gastronomía',
  travel: 'Viajes',
  nature: 'Naturaleza',
};

export const TMDB_MOVIE_GENRES_ES: Record<number, string> = {
  28: 'Acción',
  12: 'Aventura',
  16: 'Animación',
  35: 'Comedia',
  80: 'Crimen',
  99: 'Documental',
  18: 'Drama',
  10751: 'Familia',
  14: 'Fantasía',
  36: 'Historia',
  27: 'Terror',
  10402: 'Música',
  9648: 'Misterio',
  10749: 'Romance',
  878: 'Ciencia Ficción',
  10770: 'Película de TV',
  53: 'Suspense',
  10752: 'Bélica',
  37: 'Western',
};

export const TMDB_TV_GENRES_ES: Record<number, string> = {
  10759: 'Acción y Aventura',
  16: 'Animación',
  35: 'Comedia',
  80: 'Crimen',
  99: 'Documental',
  18: 'Drama',
  10751: 'Familia',
  10762: 'Infantil',
  9648: 'Misterio',
  10763: 'Noticias',
  10764: 'Reality',
  10765: 'Ciencia Ficción y Fantasía',
  10766: 'Telenovela',
  10767: 'Talk Show',
  10768: 'Bélica y Política',
  37: 'Western',
};

const TMDB_STATUS_ES: Record<string, string> = {
  released: 'Estrenada',
  'returning series': 'En emisión',
  'in production': 'En producción',
  planned: 'Próximamente',
  'post production': 'Próximamente',
  rumored: 'Próximamente',
  pilot: 'Piloto',
  ended: 'Finalizada',
  canceled: 'Cancelada',
  cancelled: 'Cancelada',
};

const DATE_FMT_ES_LONG = new Intl.DateTimeFormat('es-ES', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

export function formatDateEs(isoDate?: string): string {
  if (!isoDate) return '';
  const m = isoDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return isoDate;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(dt.getTime())) return isoDate;
  return DATE_FMT_ES_LONG.format(dt);
}

export function translateGenreToSpanish(genre: string): string {
  const cleaned = (genre || '').trim();
  if (!cleaned) return '';
  return GENRE_EN_TO_ES[cleaned.toLowerCase()] || cleaned;
}

export function translateStatusToSpanish(rawStatus?: string): string | undefined {
  if (!rawStatus) return undefined;
  const key = rawStatus.trim().toLowerCase();
  if (!key) return undefined;
  return TMDB_STATUS_ES[key] || rawStatus.trim();
}

/**
 * Removes accidental whitespace/newlines and strips optional "Bearer " prefix if pasted by the user.
 */
export function cleanTmdbKey(raw?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim().replace(/^Bearer\s+/i, '').trim();
  return trimmed.replace(/\s+/g, '');
}

/**
 * Detects whether a TMDB key is a v4 JWT Read Access Token (eyJ...) or a v3 API key (~32 hex/alnum chars).
 */
export function detectTmdbKeyType(raw?: string): TmdbKeyType {
  const key = cleanTmdbKey(raw);
  if (!key) return 'invalid';
  if (key.startsWith('eyJ') || (key.split('.').length === 3 && key.length > 60)) {
    return 'v4_bearer';
  }
  if (/^[a-zA-Z0-9_-]{20,64}$/.test(key)) {
    return 'v3_api_key';
  }
  return 'invalid';
}

export function resolveEffectiveTmdbKey(userKey?: string): string {
  const cleanedUser = cleanTmdbKey(userKey);
  if (cleanedUser) return cleanedUser;
  try {
    const envVal = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_TMDB_API_KEY;
    return cleanTmdbKey(envVal);
  } catch {
    return '';
  }
}

export class TmdbHttpError extends Error {
  status: number;
  statusMessage?: string;

  constructor(status: number, message: string, statusMessage?: string) {
    super(message);
    this.name = 'TmdbHttpError';
    this.status = status;
    this.statusMessage = statusMessage;
  }
}

export interface TmdbRequestOptions {
  language?: string;
  region?: string;
  timeoutMs?: number;
  /** Skip auto-injecting language/region for non-localized endpoints like /configuration */
  skipLocaleDefaults?: boolean;
}

/**
 * Builds a strict HTTPS TMDB v3 URL and headers with automatic v3 API key vs v4 Bearer Token detection.
 * Enforces `language=es-ES` and `region=ES` by default on every localized request.
 */
export function buildTmdbRequest(
  path: string,
  params: Record<string, string | number | undefined>,
  rawKey: string,
  options: TmdbRequestOptions = {}
): { url: string; headers: Record<string, string>; keyType: TmdbKeyType } {
  const apiKey = cleanTmdbKey(rawKey);
  const keyType = detectTmdbKeyType(apiKey);
  if (!apiKey || keyType === 'invalid') {
    throw new TmdbHttpError(401, 'La clave de TMDB no tiene un formato válido (v3 API Key o Token v4 eyJ...).');
  }

  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const url = new URL(`${TMDB_BASE}${normalizedPath}`);

  if (!options.skipLocaleDefaults) {
    const lang = (params.language as string) || options.language || DEFAULT_LANGUAGE;
    const reg = (params.region as string) || options.region || DEFAULT_REGION;
    url.searchParams.set('language', lang);
    url.searchParams.set('region', reg.toUpperCase());
  }

  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') {
      url.searchParams.set(k, String(v));
    }
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

  if (keyType === 'v4_bearer') {
    headers.Authorization = `Bearer ${apiKey}`;
  } else {
    url.searchParams.set('api_key', apiKey);
  }

  return { url: url.toString(), headers, keyType };
}

export async function fetchTmdb<T>(
  path: string,
  params: Record<string, string | number | undefined>,
  rawKey: string,
  options: TmdbRequestOptions = {}
): Promise<T> {
  const { url, headers } = buildTmdbRequest(path, params, rawKey, options);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 11_000);

  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    if (!res.ok) {
      let tmdbMsg: string | undefined;
      try {
        const errBody = (await res.json()) as { status_message?: string };
        tmdbMsg = errBody?.status_message;
      } catch {
        // ignore JSON parse failure
      }
      throw new TmdbHttpError(
        res.status,
        res.status === 401
          ? 'Clave de TMDB rechazada (HTTP 401). Verifica que copiaste bien tu API Key v3 o Token v4.'
          : res.status === 429
          ? 'Límite temporal de peticiones en TMDB alcanzado (HTTP 429). Inténtalo en unos segundos.'
          : `Error HTTP ${res.status} al consultar TMDB${tmdbMsg ? `: ${tmdbMsg}` : ''}.`,
        tmdbMsg
      );
    }
    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof TmdbHttpError) throw err;
    if (err instanceof Error && err.name === 'AbortError') {
      throw new TmdbHttpError(408, 'Tiempo de espera agotado al conectar con TMDB.');
    }
    throw new TmdbHttpError(0, 'Error de red al conectar con api.themoviedb.org.');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Validates a user-provided TMDB v3 API Key or v4 Read Access Token by calling both
 * `/configuration` and `/movie/popular?language=es-ES&region=ES`.
 */
export async function testTmdbApiKey(rawKey: string): Promise<TmdbKeyTestResult> {
  const cleaned = cleanTmdbKey(rawKey);
  if (!cleaned) {
    return {
      ok: false,
      keyType: 'invalid',
      message: 'Introduce primero tu API Key (v3) o Token de acceso de lectura (v4) de TMDB.',
    };
  }

  const keyType = detectTmdbKeyType(cleaned);
  if (keyType === 'invalid') {
    return {
      ok: false,
      keyType,
      message:
        'Formato de clave no reconocido. Debe ser una API Key v3 (~32 caracteres) o un Token v4 JWT que empieza por "eyJ...".',
    };
  }

  try {
    await fetchTmdb<{ images?: { secure_base_url?: string } }>(
      '/configuration',
      {},
      cleaned,
      { skipLocaleDefaults: true, timeoutMs: 9000 }
    );

    const popular = await fetchTmdb<{ results?: Array<{ title?: string }> }>(
      '/movie/popular',
      { language: DEFAULT_LANGUAGE, region: DEFAULT_REGION, page: 1 },
      cleaned,
      { timeoutMs: 9000 }
    );

    const sampleTitle = popular.results?.[0]?.title?.trim();
    const typeLabel = keyType === 'v4_bearer' ? 'Token v4 (Bearer)' : 'API Key v3';
    return {
      ok: true,
      keyType,
      sampleTitle,
      message: sampleTitle
        ? `Conexión verificada (${typeLabel}) · Catálogo en castellano (es-ES) activo. Ejemplo: «${sampleTitle}».`
        : `Conexión verificada (${typeLabel}) · Catálogo en castellano (es-ES) activo.`,
    };
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : 'No se pudo validar la clave con TMDB.';
    return {
      ok: false,
      keyType,
      message,
    };
  }
}

export interface TmdbImageEntry {
  file_path?: string;
  iso_639_1?: string | null;
  iso_3166_1?: string | null;
  vote_average?: number;
  vote_count?: number;
  width?: number;
  height?: number;
}

export interface TmdbImagesPayload {
  posters?: TmdbImageEntry[];
  backdrops?: TmdbImageEntry[];
}

export interface TmdbTranslationEntry {
  iso_639_1?: string;
  iso_3166_1?: string;
  data?: {
    title?: string;
    name?: string;
    overview?: string;
  };
}

export interface TmdbRawSeasonSummary {
  id?: number;
  season_number?: number;
  name?: string;
  episode_count?: number;
  air_date?: string;
  poster_path?: string | null;
  overview?: string;
}

export interface TmdbRawResult {
  id: number;
  media_type?: 'movie' | 'tv' | 'person' | string;
  title?: string;
  original_title?: string;
  name?: string;
  original_name?: string;
  overview?: string;
  status?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  release_date?: string;
  first_air_date?: string;
  vote_average?: number;
  popularity?: number;
  genre_ids?: number[];
  genres?: Array<{ id: number; name: string }>;
  runtime?: number;
  episode_run_time?: number[];
  adult?: boolean;
  external_ids?: { imdb_id?: string | null };
  credits?: {
    cast?: Array<{ name: string }>;
    crew?: Array<{ name: string; job: string }>;
  };
  videos?: {
    results?: Array<{ key: string; site: string; type: string; iso_639_1?: string }>;
  };
  release_dates?: {
    results?: Array<{
      iso_3166_1: string;
      release_dates: Array<{ release_date: string; type: number; certification?: string }>;
    }>;
  };
  'watch/providers'?: {
    results?: Record<
      string,
      {
        link?: string;
        flatrate?: Array<{ provider_id: number; provider_name: string; logo_path: string }>;
        rent?: Array<{ provider_id: number; provider_name: string; logo_path: string }>;
        buy?: Array<{ provider_id: number; provider_name: string; logo_path: string }>;
      }
    >;
  };
  images?: TmdbImagesPayload;
  translations?: {
    translations?: TmdbTranslationEntry[];
  };
  number_of_seasons?: number;
  seasons?: TmdbRawSeasonSummary[];
}

function rankArtworkCandidate(entry: TmdbImageEntry, preferSpain: boolean): number {
  const vote = typeof entry.vote_average === 'number' ? entry.vote_average : 0;
  const countBoost = Math.min(2, Math.log10((entry.vote_count || 0) + 1));
  const area = (entry.width || 0) * (entry.height || 0);
  const resScore = area > 0 ? Math.min(3, area / 1_000_000) : 0;
  const spainBonus = preferSpain && entry.iso_3166_1?.toUpperCase() === 'ES' ? 1.5 : 0;
  return vote + countBoost + resScore + spainBonus;
}

function pickBestImage(
  list: TmdbImageEntry[] | undefined,
  predicate: (img: TmdbImageEntry) => boolean,
  preferSpain: boolean
): string | undefined {
  if (!Array.isArray(list) || list.length === 0) return undefined;
  const matches = list.filter((img) => Boolean(img.file_path) && predicate(img));
  if (matches.length === 0) return undefined;
  matches.sort((a, b) => rankArtworkCandidate(b, preferSpain) - rankArtworkCandidate(a, preferSpain));
  return matches[0].file_path;
}

/**
 * Selects optimal Spanish / textless posters and backdrops from TMDB `images` payload:
 * - Posters: (1) `iso_639_1 === 'es'` (preferring ES + highest vote & resolution), (2) textless `null`, (3) fallback.
 * - Backdrops: (1) clean textless `iso_639_1 === null`, (2) Spanish `iso_639_1 === 'es'`, (3) fallback (avoiding English text banners).
 */
export function selectSpanishArtwork(
  images?: TmdbImagesPayload,
  fallbackPosterPath?: string | null,
  fallbackBackdropPath?: string | null
): { poster?: string; backdrop?: string } {
  const bestEsPoster = pickBestImage(images?.posters, (img) => img.iso_639_1 === 'es', true);
  const bestCleanPoster = pickBestImage(images?.posters, (img) => img.iso_639_1 === null || img.iso_639_1 === '', false);
  const posterPath = bestEsPoster || bestCleanPoster || fallbackPosterPath || undefined;

  const bestCleanBackdrop = pickBestImage(
    images?.backdrops,
    (img) => img.iso_639_1 === null || img.iso_639_1 === '',
    false
  );
  const bestEsBackdrop = pickBestImage(images?.backdrops, (img) => img.iso_639_1 === 'es', true);
  const backdropPath = bestCleanBackdrop || bestEsBackdrop || fallbackBackdropPath || undefined;

  const poster = posterPath ? `${TMDB_IMG_POSTER}${posterPath}` : undefined;
  const backdrop = backdropPath ? `${TMDB_IMG_BACKDROP}${backdropPath}` : poster;
  return { poster, backdrop };
}

function extractIsoDate(raw?: string): string | undefined {
  if (!raw) return undefined;
  const m = String(raw).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : undefined;
}

function isKidsGenres(genres: string[]): boolean {
  return genres.some((g) => /familia|infantil|animaci|family|kids|animation/i.test(g));
}

function mapTmdbProviders(
  rawProviders: TmdbRawResult['watch/providers'],
  region: string
): WatchProvidersByRegion | undefined {
  const results = rawProviders?.results;
  if (!results) return undefined;
  const reg = results[region.toUpperCase()] || results.ES || results.US;
  if (!reg) {
    return {
      region: region.toUpperCase(),
      flatrate: [],
      rent: [],
      buy: [],
    };
  }

  const mapList = (
    list?: Array<{ provider_id: number; provider_name: string; logo_path: string }>
  ): WatchProvider[] =>
    (list || [])
      .filter((p) => p && p.provider_name)
      .map((p) => ({
        providerId: p.provider_id,
        providerName: p.provider_name,
        logoUrl: p.logo_path ? `${TMDB_IMG_LOGO}${p.logo_path}` : '',
      }));

  return {
    region: region.toUpperCase(),
    link: reg.link,
    flatrate: mapList(reg.flatrate),
    rent: mapList(reg.rent),
    buy: mapList(reg.buy),
  };
}

/**
 * Normalizes generic English season names ("Season 1") into Spanish ("Temporada 1").
 */
export function normalizeSpanishSeasonName(name: string | undefined, seasonNumber: number): string {
  const trimmed = (name || '').trim();
  if (!trimmed || /^season\s+\d+$/i.test(trimmed)) {
    return seasonNumber === 0 ? 'Especiales' : `Temporada ${seasonNumber}`;
  }
  if (/^specials$/i.test(trimmed)) {
    return 'Especiales';
  }
  return trimmed.replace(/^season\s+(\d+)\b/i, 'Temporada $1');
}

/**
 * Checks whether an episode name is missing or a generic English placeholder ("Episode 1", "Episode 12").
 */
export function isGenericEnglishEpisodeName(name?: string): boolean {
  const trimmed = (name || '').trim();
  if (!trimmed) return true;
  return /^episode\s+\d+(\s*[:\-–—]?.*)?$/i.test(trimmed) && /^episode\s+\d+\s*$/i.test(trimmed);
}

/**
 * Normalizes generic English episode titles ("Episode 3", "Episode 12: Finale") into Spanish ("Episodio 3", "Episodio 12: Finale").
 */
export function normalizeSpanishEpisodeName(name: string | undefined, episodeNumber: number): string {
  const trimmed = (name || '').trim();
  if (!trimmed) return `Episodio ${episodeNumber}`;
  return trimmed.replace(/^episode\s+(\d+)\b/i, 'Episodio $1');
}

/**
 * Smart Spanish Localization Cascade for any TMDB movie or TV payload (listing or detail):
 * 1) Primary es-ES fields (`title`/`name` & `overview`)
 * 2) `translations` entry for `es-ES` (`iso_639_1 === 'es' && iso_3166_1 === 'ES'`)
 * 3) `translations` entry for any Spanish variant (`iso_639_1 === 'es'`, e.g., `es-MX`)
 * 4) Original text fallback with `synopsisMissingEs: true` when no Spanish synopsis exists.
 * Always preserves `originalTitle` internally for Plex/Stremio/IPTV cross-matching.
 */
export function resolveLocalizedMedia(
  raw: TmdbRawResult,
  kind: MediaKind,
  region = DEFAULT_REGION,
  rankIndex = 0
): MediaItem | null {
  if (!raw || !raw.id) return null;

  const originalTitle = ((kind === 'series' ? raw.original_name : raw.original_title) || '').trim();
  const primaryTitle = ((kind === 'series' ? raw.name : raw.title) || raw.name || raw.title || '').trim();
  const primaryOverview = (raw.overview || '').trim();

  const translations = raw.translations?.translations || [];
  const esEsTrans = translations.find(
    (t) => t.iso_639_1?.toLowerCase() === 'es' && t.iso_3166_1?.toUpperCase() === 'ES'
  );
  const esAnyTrans = translations.find(
    (t) =>
      t.iso_639_1?.toLowerCase() === 'es' &&
      (Boolean(t.data?.overview?.trim()) || Boolean((kind === 'series' ? t.data?.name : t.data?.title)?.trim()))
  );
  const enTrans = translations.find((t) => t.iso_639_1?.toLowerCase() === 'en');

  const getTransTitle = (entry?: TmdbTranslationEntry) =>
    ((kind === 'series' ? entry?.data?.name : entry?.data?.title) || entry?.data?.title || entry?.data?.name || '').trim();

  // Title cascade: primary es-ES -> translations es-ES -> translations any es -> originalTitle
  const resolvedTitle =
    primaryTitle ||
    getTransTitle(esEsTrans) ||
    getTransTitle(esAnyTrans) ||
    originalTitle;

  if (!resolvedTitle) return null;

  // Overview cascade: primary es-ES -> translations es-ES -> translations any es -> original/en with flag
  let resolvedOverview = primaryOverview;
  let synopsisMissingEs = false;

  if (!resolvedOverview) {
    const esEsOverview = (esEsTrans?.data?.overview || '').trim();
    const esAnyOverview = (esAnyTrans?.data?.overview || '').trim();
    if (esEsOverview) {
      resolvedOverview = esEsOverview;
    } else if (esAnyOverview) {
      resolvedOverview = esAnyOverview;
    } else {
      const enOverview = (enTrans?.data?.overview || '').trim();
      if (enOverview) {
        resolvedOverview = enOverview;
        synopsisMissingEs = true;
      } else if (translations.length > 0) {
        // Detail had translations payload and none in Spanish
        synopsisMissingEs = true;
      }
    }
  }

  const imdbId = raw.external_ids?.imdb_id || undefined;
  const id = imdbId || `tmdb-${kind}-${raw.id}`;

  // Prefer regional theatrical/digital release date when available in detail payload
  let releaseDate = extractIsoDate(kind === 'series' ? raw.first_air_date : raw.release_date);
  if (kind === 'movie' && raw.release_dates?.results) {
    const regionalEntry = raw.release_dates.results.find(
      (r) => r.iso_3166_1.toUpperCase() === region.toUpperCase()
    );
    const theatrical =
      regionalEntry?.release_dates?.find((d) => d.type === 3 || d.type === 4) ||
      regionalEntry?.release_dates?.[0];
    const regIso = extractIsoDate(theatrical?.release_date);
    if (regIso) releaseDate = regIso;
  }

  const year = releaseDate ? parseInt(releaseDate.slice(0, 4), 10) : new Date().getFullYear();

  const genreMap = kind === 'series' ? TMDB_TV_GENRES_ES : TMDB_MOVIE_GENRES_ES;
  const genres =
    Array.isArray(raw.genres) && raw.genres.length
      ? raw.genres
          .map((g) => genreMap[g.id] || translateGenreToSpanish(g.name))
          .filter(Boolean)
          .slice(0, 4)
      : Array.isArray(raw.genre_ids)
      ? raw.genre_ids
          .map((gid) => genreMap[gid])
          .filter(Boolean)
          .slice(0, 4)
      : [];

  const rating =
    typeof raw.vote_average === 'number' && raw.vote_average > 0
      ? Number(raw.vote_average.toFixed(1))
      : 0;

  const palette = pickPaletteForTitle(resolvedTitle);
  const artwork = selectSpanishArtwork(raw.images, raw.poster_path, raw.backdrop_path);

  const cast = raw.credits?.cast?.slice(0, 8).map((c) => c.name) || [];
  const director = raw.credits?.crew?.find((c) => c.job === 'Director')?.name;

  // Prefer Spanish trailer on YouTube if available, else first YouTube trailer/teaser
  const ytResults = (raw.videos?.results || []).filter(
    (v) => v.site === 'YouTube' && (v.type === 'Trailer' || v.type === 'Teaser')
  );
  const ytVideo = ytResults.find((v) => v.iso_639_1 === 'es') || ytResults[0];
  const trailerUrl = ytVideo ? `https://www.youtube.com/watch?v=${ytVideo.key}` : undefined;

  const watchProviders = raw['watch/providers']
    ? mapTmdbProviders(raw['watch/providers'], region)
    : undefined;

  const durationMinutes =
    raw.runtime ||
    (Array.isArray(raw.episode_run_time) && raw.episode_run_time[0]) ||
    (kind === 'series' ? 48 : 115);

  const kids = !raw.adult && isKidsGenres(genres);

  // Extract localized season summaries for series (excluding season 0 specials unless only season 0 exists)
  let seasons: SeasonSummary[] | undefined;
  if (kind === 'series' && Array.isArray(raw.seasons) && raw.seasons.length > 0) {
    const regularSeasons = raw.seasons.filter((s) => typeof s.season_number === 'number' && s.season_number > 0);
    const chosen = regularSeasons.length > 0 ? regularSeasons : raw.seasons;
    seasons = chosen
      .map((s) => {
        const sNum = s.season_number ?? 1;
        return {
          seasonNumber: sNum,
          name: normalizeSpanishSeasonName(s.name, sNum),
          episodeCount: s.episode_count || 0,
          airDate: extractIsoDate(s.air_date),
          poster: s.poster_path ? `${TMDB_IMG_POSTER}${s.poster_path}` : undefined,
          overview: (s.overview || '').trim() || undefined,
        };
      })
      .sort((a, b) => a.seasonNumber - b.seasonNumber);
  }

  return {
    id,
    imdbId,
    tmdbId: raw.id,
    kind,
    title: resolvedTitle,
    originalTitle: originalTitle || resolvedTitle,
    year,
    releaseDate,
    statusLabel: translateStatusToSpanish(raw.status),
    durationMinutes,
    rating,
    popularity: Math.min(100, Math.round(raw.popularity || Math.max(50, 99 - rankIndex))),
    genres: genres.length ? genres : [kind === 'series' ? 'Serie' : 'Cine'],
    synopsis: resolvedOverview,
    synopsisMissingEs: synopsisMissingEs || undefined,
    cast,
    director,
    ageRating: raw.adult ? '+18' : kids ? 'TP' : '+12',
    isKidsFriendly: kids,
    poster: artwork.poster,
    backdrop: artwork.backdrop,
    trailerUrl,
    watchProviders,
    ambientColor: palette.accent,
    artworkPalette: palette,
    addedAt: Date.now() - rankIndex * 60_000,
    catalogOrigin: 'tmdb',
    tmdbEnriched: true,
    sources: [],
    seasons,
  };
}

export interface TmdbRawEpisode {
  id?: number;
  season_number?: number;
  episode_number?: number;
  name?: string;
  overview?: string;
  runtime?: number | null;
  air_date?: string;
  still_path?: string | null;
}

export interface TmdbRawSeasonPayload {
  id?: number;
  season_number?: number;
  name?: string;
  overview?: string;
  episodes?: TmdbRawEpisode[];
}

/**
 * Pure merger that takes a primary `es-ES` TMDB season payload and an optional `es-MX` fallback payload,
 * backfilling ONLY missing or generic English fields without ever overwriting valid `es-ES` texts.
 */
export function mergeLocalizedTmdbSeason(
  primaryEs: TmdbRawSeasonPayload,
  fallbackMx: TmdbRawSeasonPayload | null,
  seriesId: string,
  seasonNumber: number,
  seriesCleanBackdrop?: string,
  fallbackRuntime = 45
): { seasonName: string; episodes: Episode[] } {
  const primarySeasonRaw = (primaryEs.name || '').trim();
  const isPrimarySeasonGeneric = !primarySeasonRaw || /^season\s+\d+$/i.test(primarySeasonRaw);
  const mxSeasonRaw = (fallbackMx?.name || '').trim();
  const chosenSeasonRaw =
    !isPrimarySeasonGeneric
      ? primarySeasonRaw
      : mxSeasonRaw && !/^season\s+\d+$/i.test(mxSeasonRaw)
      ? mxSeasonRaw
      : primarySeasonRaw;
  const seasonName = normalizeSpanishSeasonName(chosenSeasonRaw, seasonNumber);

  const mxByEpisode = new Map<number, TmdbRawEpisode>();
  for (const ep of fallbackMx?.episodes || []) {
    if (typeof ep.episode_number === 'number') {
      mxByEpisode.set(ep.episode_number, ep);
    }
  }

  const episodes: Episode[] = (primaryEs.episodes || [])
    .slice()
    .sort((a, b) => (a.episode_number || 0) - (b.episode_number || 0))
    .map((ep, idx) => {
      const epNum = ep.episode_number ?? idx + 1;
      const mxEp = mxByEpisode.get(epNum);

      const esTitle = (ep.name || '').trim();
      const mxTitle = (mxEp?.name || '').trim();
      const chosenRawTitle =
        esTitle && !isGenericEnglishEpisodeName(esTitle)
          ? esTitle
          : mxTitle && !isGenericEnglishEpisodeName(mxTitle)
          ? mxTitle
          : esTitle;

      const esOverview = (ep.overview || '').trim();
      const mxOverview = (mxEp?.overview || '').trim();
      const finalSynopsis = esOverview || mxOverview || '';
      const stillPath = ep.still_path || mxEp?.still_path;

      return {
        id: `${seriesId}:${seasonNumber}:${epNum}`,
        seasonNumber,
        seasonName,
        episodeNumber: epNum,
        title: normalizeSpanishEpisodeName(chosenRawTitle, epNum),
        synopsis: finalSynopsis,
        synopsisMissingEs: !finalSynopsis ? true : undefined,
        durationMinutes: ep.runtime && ep.runtime > 0 ? ep.runtime : fallbackRuntime,
        releaseDate: extractIsoDate(ep.air_date || mxEp?.air_date),
        thumbnail: stillPath ? `${TMDB_IMG_STILL}${stillPath}` : seriesCleanBackdrop,
        sources: [],
      };
    });

  return { seasonName, episodes };
}

/**
 * Fetches a full TMDB series season in `es-ES`, automatically issuing a secondary `es-MX` call
 * ONLY if the season name or any episode title/synopsis is missing or generic `"Episode X"`,
 * without overwriting valid `es-ES` fields.
 */
export async function fetchLocalizedTmdbSeason(
  tvId: number,
  seasonNumber: number,
  apiKey: string,
  seriesId: string,
  seriesCleanBackdrop?: string,
  fallbackRuntime = 45,
  primaryLanguage = DEFAULT_LANGUAGE,
  region = DEFAULT_REGION
): Promise<{ seasonName: string; episodes: Episode[] }> {
  const primary = await fetchTmdb<TmdbRawSeasonPayload>(
    `/tv/${tvId}/season/${seasonNumber}`,
    { language: primaryLanguage, region },
    apiKey
  );

  const eps = primary.episodes || [];
  const needsMxBackfill =
    primaryLanguage.toLowerCase() === 'es-es' &&
    (
      !primary.name?.trim() ||
      /^season\s+\d+$/i.test(primary.name.trim()) ||
      eps.some((ep) => !(ep.overview || '').trim() || isGenericEnglishEpisodeName(ep.name))
    );

  let fallbackMx: TmdbRawSeasonPayload | null = null;
  if (needsMxBackfill) {
    try {
      fallbackMx = await fetchTmdb<TmdbRawSeasonPayload>(
        `/tv/${tvId}/season/${seasonNumber}`,
        { language: 'es-MX', region: 'MX' },
        apiKey
      );
    } catch {
      fallbackMx = null;
    }
  }

  return mergeLocalizedTmdbSeason(
    primary,
    fallbackMx,
    seriesId,
    seasonNumber,
    seriesCleanBackdrop,
    fallbackRuntime
  );
}
