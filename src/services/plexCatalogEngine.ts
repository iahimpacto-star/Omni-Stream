/**
 * Complete, Paginated, Account-Isolated Plex Catalog Engine.
 *
 * Fixes every proven root cause of Plex catalog loss:
 * 1. Removes hard truncation (.slice(0, 4) libraries / .slice(0, 120) items).
 * 2. Implements full X-Plex-Container-Start & X-Plex-Container-Size pagination
 *    advancing strictly by raw received count BEFORE mapping/deduplication/filtering.
 * 3. Handles server-capped page sizes (e.g. 40 returned when 100 requested),
 *    missing/changing totalSize, repeated pages, stalled offsets, truncated payloads,
 *    and empty mid-stream pages with bounded retry & incomplete flag.
 * 4. Isolates indexes by (accountScope, machineIdentifier, ratingKey), preserves
 *    sectionKey, parent/grandparent keys, ALL Media & Part versions/editions,
 *    and imports items even without external Guid, poster, year, or regional audio.
 * 5. Extracts real audio tracks (Stream streamType=2) with strict Castilian es-ES
 *    verification (including secondary Castilian tracks; never assuming generic
 *    "spa"/"es"/"Spanish" guarantees Spain).
 * 6. Uses per-library staged generations: commits ONLY when complete, preserves
 *    last valid cache on failure/offline, and revokes immediately on 401/403.
 */

import type {
  CastilianStatus,
  Episode,
  MediaEditionType,
  MediaItem,
  PlexDiscardedRecord,
  PlexLibraryDiagnostic,
  PlexServerLibraryPref,
  PlexServerSyncReport,
  SeasonSummary,
  StreamSource,
} from '../types/media';
import {
  detectQualityFromText,
  detectStreamFormat,
  pickPaletteForTitle,
} from '../utils/mediaParsers';
import { detectDetailedQuality } from '../utils/qualityRanker';

export const DEFAULT_PLEX_PAGE_SIZE = 100;
const MAX_EMPTY_PAGE_RETRIES = 2;
const MAX_PAGE_FETCH_RETRIES = 3;
const DEFAULT_PLEX_PAGE_TIMEOUT_MS = 45_000;

/**
 * Fallback parser when a Plex server or reverse proxy ignores `Accept: application/json`
 * and returns XML (`<MediaContainer ...><Directory .../><Video .../></MediaContainer>`).
 */
export function parsePlexXmlToMediaContainer(xmlText: string): { MediaContainer?: Record<string, unknown> } | null {
  if (typeof xmlText !== 'string' || !xmlText.includes('<MediaContainer')) return null;
  const parseAttrs = (raw: string): Record<string, string> => {
    const attrs: Record<string, string> = {};
    const re = /([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(raw)) !== null) {
      attrs[m[1]] = m[2]
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>');
    }
    return attrs;
  };
  const mcMatch = xmlText.match(/<MediaContainer\b([^>]*)>/i);
  if (!mcMatch) return null;
  const mcAttrs = parseAttrs(mcMatch[1]);
  const container: Record<string, unknown> = {};
  if (mcAttrs.size !== undefined && /^\d+$/.test(mcAttrs.size)) container.size = Number(mcAttrs.size);
  if (mcAttrs.totalSize !== undefined && /^\d+$/.test(mcAttrs.totalSize)) container.totalSize = Number(mcAttrs.totalSize);
  if (mcAttrs.offset !== undefined && /^\d+$/.test(mcAttrs.offset)) container.offset = Number(mcAttrs.offset);

  const directories: Record<string, unknown>[] = [];
  const dirRe = /<Directory\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Directory>)/gi;
  let dm: RegExpExecArray | null;
  while ((dm = dirRe.exec(xmlText)) !== null) {
    const a = parseAttrs(dm[1]);
    directories.push({
      ...a,
      year: a.year && /^\d+$/.test(a.year) ? Number(a.year) : undefined,
      addedAt: a.addedAt && /^\d+$/.test(a.addedAt) ? Number(a.addedAt) : undefined,
      duration: a.duration && /^\d+$/.test(a.duration) ? Number(a.duration) : undefined,
      leafCount: a.leafCount && /^\d+$/.test(a.leafCount) ? Number(a.leafCount) : undefined,
      childCount: a.childCount && /^\d+$/.test(a.childCount) ? Number(a.childCount) : undefined,
    });
  }

  const videos: Record<string, unknown>[] = [];
  const vidRe = /<Video\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Video>)/gi;
  let vm: RegExpExecArray | null;
  while ((vm = vidRe.exec(xmlText)) !== null) {
    const a = parseAttrs(vm[1]);
    const body = vm[2] || '';
    const mediaList: Record<string, unknown>[] = [];
    const mediaRe = /<Media\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Media>)/gi;
    let mm: RegExpExecArray | null;
    while ((mm = mediaRe.exec(body)) !== null) {
      const ma = parseAttrs(mm[1]);
      const mBody = mm[2] || '';
      const partList: Record<string, unknown>[] = [];
      const partRe = /<Part\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Part>)/gi;
      let pm: RegExpExecArray | null;
      while ((pm = partRe.exec(mBody)) !== null) {
        const pa = parseAttrs(pm[1]);
        const pBody = pm[2] || '';
        const streamList: Record<string, unknown>[] = [];
        const streamRe = /<Stream\b([^>]*?)\/>/gi;
        let sm: RegExpExecArray | null;
        while ((sm = streamRe.exec(pBody)) !== null) {
          const sa = parseAttrs(sm[1]);
          streamList.push({
            ...sa,
            streamType: sa.streamType ? Number(sa.streamType) : undefined,
            channels: sa.channels ? Number(sa.channels) : undefined,
            DOVIPresent: sa.DOVIPresent === '1' || sa.DOVIPresent === 'true',
          });
        }
        partList.push({
          ...pa,
          size: pa.size && /^\d+$/.test(pa.size) ? Number(pa.size) : undefined,
          duration: pa.duration && /^\d+$/.test(pa.duration) ? Number(pa.duration) : undefined,
          Stream: streamList.length > 0 ? streamList : undefined,
        });
      }
      mediaList.push({
        ...ma,
        bitrate: ma.bitrate && /^\d+$/.test(ma.bitrate) ? Number(ma.bitrate) : undefined,
        duration: ma.duration && /^\d+$/.test(ma.duration) ? Number(ma.duration) : undefined,
        Part: partList.length > 0 ? partList : undefined,
      });
    }
    const guids: Array<{ id: string }> = [];
    const guidRe = /<Guid\b([^>]*?)\/>/gi;
    let gm: RegExpExecArray | null;
    while ((gm = guidRe.exec(body)) !== null) {
      const ga = parseAttrs(gm[1]);
      if (ga.id) guids.push({ id: ga.id });
    }
    const genres: Array<{ tag: string }> = [];
    const genreRe = /<Genre\b([^>]*?)\/>/gi;
    let genM: RegExpExecArray | null;
    while ((genM = genreRe.exec(body)) !== null) {
      const ga = parseAttrs(genM[1]);
      if (ga.tag) genres.push({ tag: ga.tag });
    }
    videos.push({
      ...a,
      year: a.year && /^\d+$/.test(a.year) ? Number(a.year) : undefined,
      addedAt: a.addedAt && /^\d+$/.test(a.addedAt) ? Number(a.addedAt) : undefined,
      duration: a.duration && /^\d+$/.test(a.duration) ? Number(a.duration) : undefined,
      rating: a.rating ? Number(a.rating) : undefined,
      audienceRating: a.audienceRating ? Number(a.audienceRating) : undefined,
      index: a.index && /^\d+$/.test(a.index) ? Number(a.index) : undefined,
      parentIndex: a.parentIndex && /^\d+$/.test(a.parentIndex) ? Number(a.parentIndex) : undefined,
      Media: mediaList.length > 0 ? mediaList : undefined,
      Guid: guids.length > 0 ? guids : undefined,
      Genre: genres.length > 0 ? genres : undefined,
    });
  }

  if (directories.length > 0) container.Directory = directories;
  if (videos.length > 0) {
    container.Metadata = videos;
  } else if (directories.length > 0 && directories.some((d) => d.ratingKey !== undefined)) {
    // Shows in /library/sections/{key}/all XML are encoded as <Directory type="show" ratingKey="..." />
    container.Metadata = directories;
  }
  return { MediaContainer: container };
}

function extractPlexContainer(rawData: unknown): Record<string, unknown> | undefined {
  if (!rawData) return undefined;
  if (typeof rawData === 'string') {
    const trimmed = rawData.trim();
    if (trimmed.startsWith('<')) {
      return parsePlexXmlToMediaContainer(trimmed)?.MediaContainer;
    }
    try {
      const parsed = JSON.parse(trimmed) as { MediaContainer?: Record<string, unknown> };
      if (parsed && typeof parsed === 'object' && parsed.MediaContainer && typeof parsed.MediaContainer === 'object') {
        return parsed.MediaContainer;
      }
    } catch {
      return undefined;
    }
    return undefined;
  }
  if (typeof rawData === 'object') {
    const mc = (rawData as { MediaContainer?: Record<string, unknown> }).MediaContainer;
    if (mc && typeof mc === 'object') return mc;
  }
  return undefined;
}

function normalizeMetadataArray(raw: unknown): PlexRawMetadataEntry[] {
  if (Array.isArray(raw)) return raw as PlexRawMetadataEntry[];
  if (raw && typeof raw === 'object') return [raw as PlexRawMetadataEntry];
  return [];
}

export interface PlexHttpResponse {
  ok: boolean;
  status: number;
  data?: unknown;
  error?: string;
}

export type PlexJsonFetcher = (url: string, timeoutMs?: number) => Promise<PlexHttpResponse>;

export interface PlexRawStream {
  id?: string | number;
  streamType?: number; // 1=video, 2=audio, 3=subtitle
  codec?: string;
  channels?: number;
  language?: string;
  languageTag?: string;
  languageCode?: string;
  displayTitle?: string;
  extendedDisplayTitle?: string;
  title?: string;
  colorTrc?: string;
  DOVIPresent?: boolean;
  selected?: boolean;
  default?: boolean;
}

export interface PlexRawPart {
  id?: string | number;
  key?: string;
  file?: string;
  container?: string;
  size?: number;
  duration?: number;
  Stream?: PlexRawStream[];
}

export interface PlexRawMedia {
  id?: string | number;
  videoResolution?: string;
  videoCodec?: string;
  audioCodec?: string;
  audioChannels?: number;
  bitrate?: number;
  duration?: number;
  container?: string;
  Part?: PlexRawPart[];
}

export interface PlexRawMetadataEntry {
  ratingKey?: string | number;
  key?: string;
  parentRatingKey?: string | number;
  grandparentRatingKey?: string | number;
  parentIndex?: number;
  index?: number;
  title?: string;
  originalTitle?: string;
  editionTitle?: string;
  type?: string;
  year?: number;
  rating?: number;
  audienceRating?: number;
  duration?: number;
  contentRating?: string;
  summary?: string;
  thumb?: string;
  art?: string;
  addedAt?: number;
  childCount?: number;
  leafCount?: number;
  originallyAvailableAt?: string;
  guid?: string;
  Guid?: Array<{ id?: string }>;
  Genre?: Array<{ tag?: string }>;
  Director?: Array<{ tag?: string }>;
  Role?: Array<{ tag?: string; role?: string; thumb?: string }>;
  Media?: PlexRawMedia[];
  [key: string]: unknown;
}

export interface PlexRawDirectory {
  key?: string | number;
  title?: string;
  type?: string;
  agent?: string;
  scanner?: string;
  uuid?: string;
  count?: number;
  hidden?: number | boolean;
}

export interface PlexServerDescriptor {
  accountScope: string;
  sourceId: string;
  serverName: string;
  machineIdentifier: string;
  serverUrl: string;
  accessToken: string;
  owned: boolean;
  connectionType?: 'https_direct' | 'https_relay' | 'http_local' | 'offline';
  libraryPrefs?: PlexServerLibraryPref[];
}

export function buildPlexAccountScope(usernameOrId?: string, homeUserId?: string): string {
  const acct = (usernameOrId || 'default').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '_');
  const home = (homeUserId || 'primary').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '_');
  return `${acct}::${home}`;
}

export function buildPlexCompositeKey(
  accountScope: string,
  machineIdentifier: string,
  ratingKey: string | number
): string {
  return `${accountScope}::${machineIdentifier}::${String(ratingKey)}`;
}

export function buildPlexUrl(
  baseUrl: string,
  path: string,
  token: string,
  params?: Record<string, string | number>
): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  const url = new URL(`${cleanBase}${cleanPath}`);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, String(v));
    }
  }
  if (token) {
    url.searchParams.set('X-Plex-Token', token);
  }
  return url.toString();
}

export function parsePlexExternalIds(entry: PlexRawMetadataEntry): {
  imdbId?: string;
  tmdbId?: number;
  tvdbId?: number;
} {
  let imdbId: string | undefined;
  let tmdbId: number | undefined;
  let tvdbId: number | undefined;

  const guidList: string[] = [];
  if (typeof entry.guid === 'string' && entry.guid) guidList.push(entry.guid);
  if (Array.isArray(entry.Guid)) {
    for (const g of entry.Guid) {
      if (g && typeof g.id === 'string') guidList.push(g.id);
    }
  }

  for (const raw of guidList) {
    const imdbMatch = raw.match(/tt\d{5,10}/i);
    if (imdbMatch && !imdbId) imdbId = imdbMatch[0].toLowerCase();
    const tmdbMatch = raw.match(/(?:tmdb|themoviedb):\/\/(\d+)/i);
    if (tmdbMatch && !tmdbId) tmdbId = Number(tmdbMatch[1]);
    const tvdbMatch = raw.match(/(?:tvdb|thetvdb):\/\/(\d+)/i);
    if (tvdbMatch && !tvdbId) tvdbId = Number(tvdbMatch[1]);
  }

  return { imdbId, tmdbId, tvdbId };
}

export function detectPlexEditionType(editionTitle?: string): MediaEditionType | undefined {
  if (!editionTitle) return undefined;
  const t = editionTitle.toLowerCase();
  if (/extend|extendid|extended/i.test(t)) return 'extended';
  if (/director|montaje del director/i.test(t)) return 'directors_cut';
  if (/unrated|sin censura/i.test(t)) return 'unrated';
  if (/remaster/i.test(t)) return 'remastered';
  if (/special|especial/i.test(t)) return 'special';
  if (/theatrical|cine|estreno/i.test(t)) return 'theatrical';
  return 'special';
}

function mapAgeRating(raw?: string): MediaItem['ageRating'] {
  const s = String(raw || '').toUpperCase();
  if (/\b(NC-17|18|\+18|TV-MA|X)\b/.test(s)) return '+18';
  if (/\b(R|16|\+16|15)\b/.test(s)) return '+16';
  if (/\b(PG-13|12|\+12|TV-14|13)\b/.test(s)) return '+12';
  if (/\b(PG|7|\+7|TV-PG|TV-Y7)\b/.test(s)) return '+7';
  return 'TP';
}

/**
 * Inspects real Plex audio streams (`streamType === 2`) across a Part.
 * Strictly separates:
 * - Confirmed Spain Castilian (`es-ES`, `castellano`, `español de españa`, `spanish (spain)`)
 *   including when Castilian is a SECONDARY audio track!
 * - Latin American Spanish (`es-419`, `es-MX`, `latino`)
 * - Ambiguous generic Spanish (`spa`, `es`, `Spanish`) — NEVER falsely promoted to es-ES!
 * - Other languages / missing stream metadata (`tracksPendingHydration: true`).
 */
export function extractPlexAudioAndSubtitleInfo(part?: PlexRawPart): {
  language?: string;
  castilianStatus: CastilianStatus;
  confirmedCastilianAudio: boolean;
  audioTracks: Array<{ lang: string; label: string }>;
  subtitles: Array<{ lang: string; label: string }>;
  tracksPendingHydration: boolean;
} {
  const streams = Array.isArray(part?.Stream) ? part.Stream : [];
  const audioStreams = streams.filter((s) => s && s.streamType === 2);
  const subStreams = streams.filter((s) => s && s.streamType === 3);

  const subtitles = subStreams
    .map((s) => ({
      lang: String(s.languageTag || s.languageCode || s.language || 'und'),
      label: String(s.extendedDisplayTitle || s.displayTitle || s.title || s.language || 'Subtítulos'),
    }))
    .filter((s) => Boolean(s.label));

  if (audioStreams.length === 0) {
    return {
      language: undefined,
      castilianStatus: 'unknown',
      confirmedCastilianAudio: false,
      audioTracks: [],
      subtitles,
      tracksPendingHydration: true,
    };
  }

  const audioTracks = audioStreams.map((s) => {
    const lang = String(s.languageTag || s.languageCode || s.language || 'und');
    const label = String(
      s.extendedDisplayTitle || s.displayTitle || s.title || s.language || lang
    );
    return { lang, label };
  });

  let hasConfirmedCastilian = false;
  let hasLatinSpanish = false;
  let hasGenericSpanish = false;
  let firstOtherLang: string | undefined;

  for (const track of audioStreams) {
    const tag = String(track.languageTag || '').trim().toLowerCase();
    const code = String(track.languageCode || '').trim().toLowerCase();
    const lang = String(track.language || '').trim().toLowerCase();
    const title = `${track.extendedDisplayTitle || ''} ${track.displayTitle || ''} ${track.title || ''}`.toLowerCase();
    const combined = `${tag} ${code} ${lang} ${title}`;

    const isLatin =
      /\b(es[-_](?:419|mx|ar|co|cl|pe|ve|la|us)|latino|latam|latin\s*american|hispanoam[eé]rica|espa[ñn]ol\s*latino)\b/i.test(
        combined
      );
    if (isLatin) {
      hasLatinSpanish = true;
      continue;
    }

    const isSpainCastilian =
      tag === 'es-es' ||
      tag === 'es_es' ||
      /\b(es[-_]es|castellano|espa[ñn]ol\s*(?:de\s*)?espa[ñn]a|spanish\s*\(spain\)|castilian|spain)\b/i.test(
        combined
      );
    if (isSpainCastilian) {
      hasConfirmedCastilian = true;
      continue;
    }

    if (
      tag === 'es' ||
      code === 'spa' ||
      code === 'es' ||
      /\b(spanish|espa[ñn]ol)\b/i.test(combined)
    ) {
      hasGenericSpanish = true;
      continue;
    }

    if (!firstOtherLang) {
      firstOtherLang = track.languageTag || track.languageCode || track.language || undefined;
    }
  }

  if (hasConfirmedCastilian) {
    return {
      language: 'Castellano (es-ES)',
      castilianStatus: 'confirmed_castilian',
      confirmedCastilianAudio: true,
      audioTracks,
      subtitles,
      tracksPendingHydration: false,
    };
  }

  if (hasGenericSpanish) {
    // Keep generic label so playbackDecisionEngine never auto-plays unverified generic Spanish
    return {
      language: 'spa',
      castilianStatus: 'ambiguous_spanish',
      confirmedCastilianAudio: false,
      audioTracks,
      subtitles,
      tracksPendingHydration: false,
    };
  }

  if (hasLatinSpanish) {
    return {
      language: 'Latino (es-419)',
      castilianStatus: 'latam',
      confirmedCastilianAudio: false,
      audioTracks,
      subtitles,
      tracksPendingHydration: false,
    };
  }

  return {
    language: firstOtherLang,
    castilianStatus: firstOtherLang ? 'foreign' : 'unknown',
    confirmedCastilianAudio: false,
    audioTracks,
    subtitles,
    tracksPendingHydration: false,
  };
}

/**
 * Classifies a Plex library section accurately regardless of its display name
 * (e.g. "Cine familiar", "Documentales", "Anime", "Vídeos personales").
 */
export function classifyPlexSection(dir: PlexRawDirectory): {
  sectionType: PlexLibraryDiagnostic['sectionType'];
  unit: PlexLibraryDiagnostic['unit'];
  supported: boolean;
  plexQueryType?: number;
} {
  const rawType = String(dir.type || '').toLowerCase();
  const agent = String(dir.agent || '').toLowerCase();
  const scanner = String(dir.scanner || '').toLowerCase();

  if (rawType === 'artist' || rawType === 'music') {
    return { sectionType: 'artist', unit: 'no soportado', supported: false };
  }
  if (rawType === 'photo') {
    return { sectionType: 'photo', unit: 'no soportado', supported: false };
  }
  if (rawType === 'show') {
    return { sectionType: 'show', unit: 'series', supported: true, plexQueryType: 2 };
  }
  if (rawType === 'movie') {
    const isPersonal =
      agent.includes('agents.none') ||
      scanner.includes('video files') ||
      scanner.includes('personal');
    return {
      sectionType: isPersonal ? 'home_video' : 'movie',
      unit: isPersonal ? 'vídeos personales' : 'películas',
      supported: true,
      plexQueryType: 1,
    };
  }
  return { sectionType: 'other', unit: 'no soportado', supported: false };
}

/**
 * Reconciles freshly discovered Plex sections against persisted per-server preferences.
 * Newly discovered supported sections are offered as selected by default, while
 * sections explicitly unchecked by the user are NEVER silently re-enabled.
 */
export function mergePlexLibraryPrefs(
  discoveredDirs: PlexRawDirectory[],
  existingPrefs?: PlexServerLibraryPref[]
): PlexServerLibraryPref[] {
  const existingByKey = new Map<string, PlexServerLibraryPref>();
  for (const pref of existingPrefs || []) {
    existingByKey.set(String(pref.sectionKey), pref);
  }

  const out: PlexServerLibraryPref[] = [];
  for (const dir of discoveredDirs) {
    const key = dir.key !== undefined ? String(dir.key) : '';
    if (!key) continue;
    const classified = classifyPlexSection(dir);
    const prev = existingByKey.get(key);
    if (!classified.supported) {
      out.push({
        sectionKey: key,
        title: String(dir.title || `Sección ${key}`),
        type: classified.sectionType,
        selected: false,
        explicitlyExcluded: true,
        lastStatus: 'unsupported',
      });
      continue;
    }

    const explicitlyExcluded = Boolean(prev?.explicitlyExcluded || (prev && prev.selected === false));
    out.push({
      sectionKey: key,
      title: String(dir.title || prev?.title || `Biblioteca ${key}`),
      type: classified.sectionType,
      selected: prev ? prev.selected : !explicitlyExcluded,
      explicitlyExcluded,
      lastStatus: prev?.lastStatus,
    });
  }

  return out;
}

/**
 * Maps a single raw Plex Metadata entry into a MediaItem while:
 * - Preserving ALL `Media` and `Part` versions/editions as separate StreamSources.
 * - Never dropping entries that lack external Guid, poster, year, synopsis, or regional audio.
 * - Recording missing required keys (`ratingKey`) as discarded with explicit reason.
 */
export function mapPlexMetadataEntry(
  rawEntry: PlexRawMetadataEntry,
  ctx: {
    accountScope: string;
    sourceId: string;
    serverName: string;
    machineIdentifier: string;
    serverUrl: string;
    accessToken: string;
    sectionKey: string;
    sectionTitle: string;
    sectionType: PlexLibraryDiagnostic['sectionType'];
  }
): { item?: MediaItem; discarded?: PlexDiscardedRecord; compositeKey?: string; pendingReason?: string } {
  if (!rawEntry || typeof rawEntry !== 'object') {
    return {
      discarded: {
        key: 'invalid-null',
        reason: 'Registro nulo o formato JSON inválido en la respuesta de Plex',
      },
    };
  }

  const ratingKey =
    rawEntry.ratingKey !== undefined && rawEntry.ratingKey !== null
      ? String(rawEntry.ratingKey).trim()
      : '';
  const title = typeof rawEntry.title === 'string' ? rawEntry.title.trim() : '';

  if (!ratingKey) {
    return {
      discarded: {
        key: `missing-key:${title || 'sin-titulo'}`,
        title: title || undefined,
        reason: 'Falta clave obligatoria ratingKey de Plex (pendiente de reparar)',
      },
    };
  }

  const effectiveTitle = title || rawEntry.originalTitle?.trim() || `Título Plex #${ratingKey}`;
  const isShow = ctx.sectionType === 'show' || rawEntry.type === 'show';
  const kind: MediaItem['kind'] = isShow ? 'series' : 'movie';
  const compositeKey = buildPlexCompositeKey(ctx.accountScope, ctx.machineIdentifier, ratingKey);

  const { imdbId, tmdbId, tvdbId } = parsePlexExternalIds(rawEntry);
  const cleanBase = ctx.serverUrl.replace(/\/+$/, '');
  const poster =
    typeof rawEntry.thumb === 'string' && rawEntry.thumb
      ? buildPlexUrl(cleanBase, rawEntry.thumb, ctx.accessToken)
      : undefined;
  const backdrop =
    typeof rawEntry.art === 'string' && rawEntry.art
      ? buildPlexUrl(cleanBase, rawEntry.art, ctx.accessToken)
      : poster;

  const editionLabel =
    typeof rawEntry.editionTitle === 'string' && rawEntry.editionTitle.trim()
      ? rawEntry.editionTitle.trim()
      : undefined;
  const edition = detectPlexEditionType(editionLabel);

  const palette = pickPaletteForTitle(effectiveTitle);
  const sources: StreamSource[] = [];
  const mediaList = Array.isArray(rawEntry.Media) ? rawEntry.Media : [];

  if (!isShow && mediaList.length > 0) {
    for (let mIdx = 0; mIdx < mediaList.length; mIdx++) {
      const mediaObj = mediaList[mIdx];
      if (!mediaObj || typeof mediaObj !== 'object') continue;
      const parts = Array.isArray(mediaObj.Part) ? mediaObj.Part : [];
      const effectiveParts = parts.length > 0 ? parts : [{ id: `${mIdx}-0`, key: undefined }];
      for (let pIdx = 0; pIdx < effectiveParts.length; pIdx++) {
        const part = effectiveParts[pIdx];
        const partKey = typeof part?.key === 'string' && part.key ? part.key : undefined;
        const streamUrl = partKey
          ? buildPlexUrl(cleanBase, partKey, ctx.accessToken)
          : buildPlexUrl(cleanBase, `/video/:/transcode/universal/start.m3u8`, ctx.accessToken, {
              path: typeof rawEntry.key === 'string' ? rawEntry.key : `/library/metadata/${ratingKey}`,
            });

        const resolution = String(mediaObj.videoResolution || '1080p');
        const videoStream = Array.isArray(part?.Stream)
          ? part.Stream.find((s) => s && s.streamType === 1)
          : undefined;
        const hdrFlag = videoStream?.DOVIPresent
          ? 'Dolby Vision'
          : /hdr|bt2020|smpte2084/i.test(`${videoStream?.colorTrc || ''} ${videoStream?.displayTitle || ''}`)
          ? 'HDR'
          : '';
        const qualityHint = `${resolution} ${hdrFlag} ${videoStream?.displayTitle || ''} ${mediaObj.videoCodec || ''}`;
        const detailedQ = detectDetailedQuality(qualityHint);
        const audioInfo = extractPlexAudioAndSubtitleInfo(part);

        const fileSizeBytes = Number(part?.size || 0);
        const fileSize =
          fileSizeBytes >= 1024 ** 3
            ? `${(fileSizeBytes / 1024 ** 3).toFixed(1)} GB`
            : fileSizeBytes >= 1024 ** 2
            ? `${Math.round(fileSizeBytes / 1024 ** 2)} MB`
            : undefined;

        const versionLabel =
          editionLabel ||
          (mediaList.length > 1 ? `Versión ${mIdx + 1}` : undefined);
        const partSuffix = effectiveParts.length > 1 ? ` · Parte ${pIdx + 1}` : '';

        sources.push({
          id: `plex-src-${ctx.machineIdentifier}-${ratingKey}-m${mediaObj.id ?? mIdx}-p${part?.id ?? pIdx}`,
          sourceId: ctx.sourceId,
          sourceType: 'plex',
          serverName: `${ctx.serverName}${versionLabel ? ` · ${versionLabel}` : ''}${partSuffix}`,
          url: streamUrl,
          format: detectStreamFormat(streamUrl),
          quality: detailedQ.quality === 'Desconocida' ? detectQualityFromText(resolution) : detailedQ.quality,
          qualityScore: detailedQ.quality === 'Desconocida' ? undefined : detailedQ.score,
          qualityLabel: detailedQ.label || undefined,
          codec: detailedQ.codec || (mediaObj.videoCodec ? String(mediaObj.videoCodec).toUpperCase() : undefined),
          fileSize,
          bitrateMbps:
            typeof mediaObj.bitrate === 'number' && mediaObj.bitrate > 0
              ? Number((mediaObj.bitrate / 1000).toFixed(1))
              : undefined,
          language: audioInfo.language,
          castilianStatus: audioInfo.castilianStatus,
          confirmedCastilianAudio: audioInfo.confirmedCastilianAudio,
          audioTracks: audioInfo.audioTracks.length > 0 ? audioInfo.audioTracks : undefined,
          subtitles: audioInfo.subtitles.length > 0 ? audioInfo.subtitles : undefined,
          edition,
          editionLabel: versionLabel,
          directPlay: true,
          compatible: true,
          available: true,
          providerOnline: true,
          externalItemId: compositeKey,
          durationSec: mediaObj.duration ? Math.round(mediaObj.duration / 1000) : undefined,
          plexAccountScope: ctx.accountScope,
          plexMachineId: ctx.machineIdentifier,
          plexRatingKey: ratingKey,
          plexSectionKey: ctx.sectionKey,
          plexSectionTitle: ctx.sectionTitle,
          plexMediaId: mediaObj.id !== undefined ? String(mediaObj.id) : String(mIdx),
          plexPartId: part?.id !== undefined ? String(part.id) : String(pIdx),
          tracksPendingHydration: audioInfo.tracksPendingHydration,
        });
      }
    }
  } else {
    // Series or movie entry whose Media/Part array wasn't expanded in /all listing:
    // Still import it so the catalog is 100% complete and details can hydrate on demand.
    const fallbackUrl = buildPlexUrl(cleanBase, `/library/metadata/${ratingKey}`, ctx.accessToken);
    sources.push({
      id: `plex-src-${ctx.machineIdentifier}-${ratingKey}-base`,
      sourceId: ctx.sourceId,
      sourceType: 'plex',
      serverName: `${ctx.serverName} · ${ctx.sectionTitle}`,
      url: fallbackUrl,
      format: 'mp4',
      quality: '1080p',
      castilianStatus: 'unknown',
      confirmedCastilianAudio: false,
      edition,
      editionLabel,
      directPlay: !isShow,
      compatible: true,
      available: true,
      providerOnline: true,
      externalItemId: compositeKey,
      plexAccountScope: ctx.accountScope,
      plexMachineId: ctx.machineIdentifier,
      plexRatingKey: ratingKey,
      plexSectionKey: ctx.sectionKey,
      plexSectionTitle: ctx.sectionTitle,
      tracksPendingHydration: true,
    });
  }

  const pendingNotes: string[] = [];
  if (!title) pendingNotes.push('sin título principal');
  if (!isShow && sources.every((s) => s.tracksPendingHydration)) {
    pendingNotes.push('pistas de audio pendientes de verificar');
  }
  if (isShow) {
    pendingNotes.push('episodios pendientes de indexar bajo demanda');
  }

  const ageRating = mapAgeRating(rawEntry.contentRating);
  const item: MediaItem = {
    id: `plex-${ctx.accountScope}-${ctx.machineIdentifier}-${ratingKey}`,
    imdbId,
    tmdbId,
    tvdbId,
    kind,
    title: effectiveTitle,
    originalTitle:
      typeof rawEntry.originalTitle === 'string' && rawEntry.originalTitle.trim()
        ? rawEntry.originalTitle.trim()
        : undefined,
    year: typeof rawEntry.year === 'number' && Number.isFinite(rawEntry.year) ? rawEntry.year : 0,
    releaseDate: typeof rawEntry.originallyAvailableAt === 'string' ? rawEntry.originallyAvailableAt : undefined,
    durationMinutes: rawEntry.duration ? Math.max(1, Math.round(Number(rawEntry.duration) / 60000)) : 0,
    rating: Number(rawEntry.audienceRating || rawEntry.rating || 0),
    popularity: 80,
    genres:
      Array.isArray(rawEntry.Genre) && rawEntry.Genre.length > 0
        ? rawEntry.Genre.map((g) => g?.tag).filter((t): t is string => Boolean(t))
        : [ctx.sectionTitle || (isShow ? 'Series' : 'Películas')],
    synopsis:
      typeof rawEntry.summary === 'string' && rawEntry.summary.trim()
        ? rawEntry.summary.trim()
        : ctx.sectionType === 'home_video'
        ? `Vídeo personal en ${ctx.serverName} (${ctx.sectionTitle}).`
        : `Disponible en tu biblioteca Plex «${ctx.sectionTitle}» (${ctx.serverName}).`,
    cast: Array.isArray(rawEntry.Role)
      ? rawEntry.Role.slice(0, 8)
          .map((r) => r?.tag)
          .filter((t): t is string => Boolean(t))
      : [],
    director: Array.isArray(rawEntry.Director) ? rawEntry.Director[0]?.tag : undefined,
    ageRating,
    isKidsFriendly: ageRating === 'TP' || ageRating === '+7',
    poster,
    backdrop,
    ambientColor: palette.accent,
    artworkPalette: palette,
    addedAt: rawEntry.addedAt ? Number(rawEntry.addedAt) * 1000 : Date.now(),
    catalogOrigin: 'user',
    edition,
    editionLabel,
    sources,
    plexCompositeKey: compositeKey,
    plexAccountScope: ctx.accountScope,
    plexMachineId: ctx.machineIdentifier,
    plexRatingKey: ratingKey,
    plexSectionKey: ctx.sectionKey,
    plexSectionTitle: ctx.sectionTitle,
    isPersonalVideo: ctx.sectionType === 'home_video',
    pendingRepairReason: pendingNotes.length > 0 ? pendingNotes.join(' · ') : undefined,
    plexSeriesMeta: isShow
      ? {
          serverUrl: cleanBase,
          plexToken: ctx.accessToken,
          machineId: ctx.machineIdentifier,
          ratingKey,
          sectionKey: ctx.sectionKey,
          sectionTitle: ctx.sectionTitle,
          sourceId: ctx.sourceId,
          accountScope: ctx.accountScope,
          serverName: ctx.serverName,
          episodesHydrated: false,
          episodesPending: true,
        }
      : undefined,
  };

  return {
    item,
    compositeKey,
    pendingReason: pendingNotes.length > 0 ? pendingNotes.join(' · ') : undefined,
  };
}

export interface FetchPlexSectionPaginatedOptions {
  server: PlexServerDescriptor;
  section: PlexRawDirectory;
  fetcher: PlexJsonFetcher;
  pageSize?: number;
  sort?: string;
  signal?: AbortSignal;
  onProgress?: (info: { sectionTitle: string; page: number; loaded: number; total?: number }) => void;
}

export interface FetchPlexSectionPaginatedResult {
  items: MediaItem[];
  diagnostic: PlexLibraryDiagnostic;
  revoked: boolean;
  offline: boolean;
  complete: boolean;
}

/**
 * Fetches an ENTIRE Plex library section with deterministic pagination.
 */
export async function fetchPlexSectionPaginated(
  opts: FetchPlexSectionPaginatedOptions
): Promise<FetchPlexSectionPaginatedResult> {
  const { server, section, fetcher, signal } = opts;
  const pageSize = Math.max(1, opts.pageSize ?? DEFAULT_PLEX_PAGE_SIZE);
  const sectionKey = String(section.key ?? '');
  const sectionTitle = String(section.title ?? `Biblioteca ${sectionKey}`);
  const classified = classifyPlexSection(section);

  const diagnostic: PlexLibraryDiagnostic = {
    accountScope: server.accountScope,
    serverId: server.sourceId,
    serverName: server.serverName,
    machineIdentifier: server.machineIdentifier,
    sectionKey,
    sectionTitle,
    sectionType: classified.sectionType,
    unit: classified.unit,
    owned: server.owned,
    serverReachable: true,
    selected: true,
    status: 'ok',
    receivedRaw: 0,
    uniqueKeysCount: 0,
    pageDuplicates: 0,
    discarded: [],
    savedCount: 0,
    pendingCount: 0,
    errors: [],
    receivedKeys: [],
    mappedKeys: [],
    savedKeys: [],
    receivedTitlesByKey: {},
    pagesFetched: 0,
    incomplete: false,
    lastSyncedAt: Date.now(),
  };

  if (!classified.supported) {
    diagnostic.status = 'unsupported';
    diagnostic.selected = false;
    diagnostic.statusDetail = `Tipo de biblioteca no compatible con cine/series (${section.type || 'desconocido'}).`;
    return { items: [], diagnostic, revoked: false, offline: false, complete: true };
  }

  const uniqueItemsByKey = new Map<string, MediaItem>();
  const seenRawKeys = new Set<string>();
  const seenPageFingerprints = new Set<string>();

  let offset = 0;
  let lastReportedTotal: number | undefined;
  let emptyRetries = 0;
  let pagesFetched = 0;
  let revoked = false;
  let offline = false;
  let includeGuidsFlag = true;
  let activePageSize = pageSize;

  // ZERO artificial page/item limit: terminates strictly on verified exhaustion,
  // error, revocation, repeated-page loop guard, or non-advancing offset.
  while (true) {
    if (signal?.aborted) {
      diagnostic.incomplete = true;
      diagnostic.status = 'incomplete';
      diagnostic.errors.push('Sincronización cancelada antes de finalizar.');
      break;
    }

    let res: PlexHttpResponse = { ok: false, status: 0, error: 'Sin respuesta' };
    for (let attempt = 0; attempt < MAX_PAGE_FETCH_RETRIES; attempt++) {
      const params: Record<string, string | number> = {
        'X-Plex-Container-Start': offset,
        'X-Plex-Container-Size': activePageSize,
      };
      if (includeGuidsFlag) {
        params.includeGuids = 1;
      }
      if (classified.plexQueryType !== undefined) {
        params.type = classified.plexQueryType;
      }
      if (opts.sort) {
        params.sort = opts.sort;
      }

      const url = buildPlexUrl(server.serverUrl, `/library/sections/${sectionKey}/all`, server.accessToken, params);
      res = await fetcher(url, DEFAULT_PLEX_PAGE_TIMEOUT_MS);

      if (res.ok || res.status === 401 || res.status === 403 || res.status === 404) {
        break;
      }
      // On timeout/5xx on a large Plex server, retry without includeGuids=1 (avoids heavy PMS SQLite joins)
      // and reduce page size if larger than 50 so every single page finishes cleanly.
      const isRetryable = res.status === 0 || res.status === 408 || res.status === 429 || res.status >= 500;
      if (!isRetryable || attempt === MAX_PAGE_FETCH_RETRIES - 1) {
        break;
      }
      if (includeGuidsFlag) {
        includeGuidsFlag = false;
      } else if (activePageSize > 50) {
        activePageSize = Math.max(50, Math.floor(activePageSize / 2));
      }
    }

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        revoked = true;
        diagnostic.status = 'no_permissions';
        diagnostic.statusDetail = `Permiso revocado o sin autorización (HTTP ${res.status}).`;
        diagnostic.errors.push(diagnostic.statusDetail);
        diagnostic.incomplete = true;
        break;
      }
      offline = res.status === 0 || res.status >= 500 || res.status === 408;
      diagnostic.serverReachable = !offline;
      diagnostic.incomplete = true;
      diagnostic.status = pagesFetched === 0 && offline ? 'offline' : 'incomplete';
      diagnostic.errors.push(
        `Fallo en página ${pagesFetched + 1} (offset ${offset}): ${res.error || `HTTP ${res.status}`}`
      );
      break;
    }

    const container = extractPlexContainer(res.data);
    if (!container) {
      diagnostic.incomplete = true;
      diagnostic.status = 'incomplete';
      diagnostic.errors.push(`Respuesta truncada o sin MediaContainer en offset ${offset}.`);
      break;
    }

    pagesFetched += 1;
    diagnostic.pagesFetched = pagesFetched;

    // Normalize both array and single-object Metadata (and Directory fallback for XML show listings)
    const rawMetadata =
      container.Metadata !== undefined
        ? normalizeMetadataArray(container.Metadata)
        : container.Directory !== undefined &&
          normalizeMetadataArray(container.Directory).some((d) => d && d.ratingKey !== undefined)
        ? normalizeMetadataArray(container.Directory)
        : [];
    const receivedCount = rawMetadata.length;

    const totalSizeRaw = container.totalSize;
    const totalSize =
      typeof totalSizeRaw === 'number' && Number.isFinite(totalSizeRaw)
        ? totalSizeRaw
        : typeof totalSizeRaw === 'string' && /^\d+$/.test(totalSizeRaw)
        ? Number(totalSizeRaw)
        : undefined;

    if (totalSize !== undefined) {
      if (lastReportedTotal !== undefined && lastReportedTotal !== totalSize) {
        diagnostic.errors.push(
          `totalSize cambió durante la sincronización (${lastReportedTotal} → ${totalSize}); se reconciliará al finalizar.`
        );
      }
      lastReportedTotal = totalSize;
      diagnostic.reportedTotal = totalSize;
    }

    const containerSizeRaw = container.size;
    const reportedPageSize =
      typeof containerSizeRaw === 'number' && Number.isFinite(containerSizeRaw)
        ? containerSizeRaw
        : typeof containerSizeRaw === 'string' && /^\d+$/.test(containerSizeRaw)
        ? Number(containerSizeRaw)
        : undefined;

    if (receivedCount === 0) {
      if (
        (lastReportedTotal !== undefined && offset < lastReportedTotal) ||
        (reportedPageSize !== undefined && reportedPageSize > 0)
      ) {
        if (emptyRetries < MAX_EMPTY_PAGE_RETRIES) {
          emptyRetries += 1;
          continue;
        }
        diagnostic.incomplete = true;
        diagnostic.status = 'incomplete';
        diagnostic.errors.push(
          `Página vacía persistente en offset ${offset} antes de completar totalSize=${lastReportedTotal ?? reportedPageSize}.`
        );
        break;
      }
      // Exhaustion proven cleanly
      break;
    }

    emptyRetries = 0;

    // Detect repeated page / server ignoring X-Plex-Container-Start
    const pageKeys = rawMetadata.map((e, i) =>
      e && typeof e === 'object' && e.ratingKey !== undefined && e.ratingKey !== null
        ? String(e.ratingKey)
        : `invalid-${i}`
    );
    const pageFingerprint = `${receivedCount}:${pageKeys.slice(0, 5).join(',')}:${pageKeys.slice(-3).join(',')}`;
    const validPageKeys = pageKeys.filter((k) => !k.startsWith('invalid-'));
    const allAlreadySeen =
      validPageKeys.length > 0 &&
      validPageKeys.every((k) => seenRawKeys.has(buildPlexCompositeKey(server.accountScope, server.machineIdentifier, k)));

    if (offset > 0 && (seenPageFingerprints.has(pageFingerprint) || allAlreadySeen)) {
      diagnostic.pageDuplicates += receivedCount;
      const serverOffsetRaw = container.offset;
      const stalledAtZero = typeof serverOffsetRaw === 'number' && serverOffsetRaw < offset;
      if (lastReportedTotal !== undefined && offset < lastReportedTotal) {
        diagnostic.incomplete = true;
        diagnostic.status = 'incomplete';
        diagnostic.errors.push(
          stalledAtZero
            ? `El servidor ignoró el desplazamiento (devolvió offset ${serverOffsetRaw} en lugar de ${offset}); se detiene para evitar bucle.`
            : `Página repetida detectada en offset ${offset} antes de completar totalSize=${lastReportedTotal}; se detiene para evitar bucle.`
        );
      } else {
        diagnostic.incomplete = true;
        diagnostic.status = 'incomplete';
        diagnostic.errors.push(
          `Página repetida detectada en offset ${offset}; fin seguro de paginación.`
        );
      }
      break;
    }
    seenPageFingerprints.add(pageFingerprint);

    // Process every raw entry without letting a single corrupt entry abort the batch
    diagnostic.receivedRaw += receivedCount;
    for (const rawEntry of rawMetadata) {
      const mapped = mapPlexMetadataEntry(rawEntry, {
        accountScope: server.accountScope,
        sourceId: server.sourceId,
        serverName: server.serverName,
        machineIdentifier: server.machineIdentifier,
        serverUrl: server.serverUrl,
        accessToken: server.accessToken,
        sectionKey,
        sectionTitle,
        sectionType: classified.sectionType,
      });

      if (mapped.discarded) {
        diagnostic.discarded.push(mapped.discarded);
        diagnostic.pendingCount += 1;
        continue;
      }

      if (mapped.item && mapped.compositeKey) {
        if (seenRawKeys.has(mapped.compositeKey)) {
          diagnostic.pageDuplicates += 1;
        } else {
          seenRawKeys.add(mapped.compositeKey);
          diagnostic.receivedKeys.push(mapped.compositeKey);
          if (diagnostic.receivedTitlesByKey) {
            diagnostic.receivedTitlesByKey[mapped.compositeKey] = mapped.item.title;
          }
        }
        uniqueItemsByKey.set(mapped.compositeKey, mapped.item);
        if (mapped.pendingReason) {
          diagnostic.pendingCount += 1;
        }
      }
    }

    opts.onProgress?.({
      sectionTitle,
      page: pagesFetched,
      loaded: uniqueItemsByKey.size,
      total: lastReportedTotal,
    });

    // CRITICAL: Advance offset strictly by RAW received count before dedup/mapping!
    const nextOffset = offset + receivedCount;
    if (nextOffset <= offset) {
      diagnostic.incomplete = true;
      diagnostic.status = 'incomplete';
      diagnostic.errors.push(`Sin avance de paginación en offset ${offset}.`);
      break;
    }
    offset = nextOffset;

    if (lastReportedTotal !== undefined && offset >= lastReportedTotal) {
      break;
    }
  }

  const items = Array.from(uniqueItemsByKey.values());
  diagnostic.uniqueKeysCount = seenRawKeys.size;
  diagnostic.mappedKeys = items.map((i) => i.plexCompositeKey || i.id);
  diagnostic.savedKeys = diagnostic.incomplete ? [] : [...diagnostic.mappedKeys];
  diagnostic.savedCount = diagnostic.incomplete ? 0 : items.length;

  if (!diagnostic.incomplete && items.length === 0 && diagnostic.discarded.length === 0 && !revoked && !offline) {
    diagnostic.status = 'empty';
    diagnostic.statusDetail = 'Biblioteca autorizada sin elementos reproducibles.';
  }

  return {
    items,
    diagnostic,
    revoked,
    offline,
    complete: !diagnostic.incomplete && !revoked && !offline,
  };
}

export interface SyncPlexServerFullOptions {
  server: PlexServerDescriptor;
  fetcher: PlexJsonFetcher;
  pageSize?: number;
  signal?: AbortSignal;
  onProgress?: (info: { sectionTitle: string; page: number; loaded: number; total?: number }) => void;
}

export interface SyncPlexServerFullResult {
  report: PlexServerSyncReport;
  updatedLibraryPrefs: PlexServerLibraryPref[];
  committedBySection: Record<string, MediaItem[]>;
  /** Partial items gathered before an incomplete sync; ONLY used when no prior valid cache exists for that section. */
  partialBySection?: Record<string, MediaItem[]>;
  revokedSectionKeys: string[];
  unselectedSectionKeys: string[];
  serverRevoked: boolean;
  serverOffline: boolean;
}

/**
 * Discovers ALL sections on a Plex server (`/library/sections`), reconciles preferences
 * without auto-enabling explicitly excluded libraries, and paginates every selected
 * compatible library cleanly into per-section staged generations.
 */
export async function syncPlexServerFull(
  opts: SyncPlexServerFullOptions
): Promise<SyncPlexServerFullResult> {
  const { server, fetcher, pageSize, signal, onProgress } = opts;
  const now = Date.now();

  const sectionsUrl = buildPlexUrl(server.serverUrl, '/library/sections', server.accessToken);
  const secRes = await fetcher(sectionsUrl, 25000);

  if (!secRes.ok) {
    const serverRevoked = secRes.status === 401 || secRes.status === 403;
    const serverOffline = !serverRevoked;
    const existingPrefs = server.libraryPrefs || [];
    const fallbackLibs: PlexLibraryDiagnostic[] = existingPrefs.map((p) => ({
      accountScope: server.accountScope,
      serverId: server.sourceId,
      serverName: server.serverName,
      machineIdentifier: server.machineIdentifier,
      sectionKey: p.sectionKey,
      sectionTitle: p.title,
      sectionType: p.type,
      unit:
        p.type === 'show'
          ? 'series'
          : p.type === 'home_video'
          ? 'vídeos personales'
          : p.type === 'movie'
          ? 'películas'
          : 'no soportado',
      owned: server.owned,
      serverReachable: !serverOffline,
      selected: p.selected,
      status: serverRevoked ? 'no_permissions' : 'offline',
      statusDetail: serverRevoked
        ? `Acceso revocado (HTTP ${secRes.status}).`
        : `Servidor inaccesible (${secRes.error || `HTTP ${secRes.status}`}); se conserva la caché local.`,
      receivedRaw: 0,
      uniqueKeysCount: 0,
      pageDuplicates: 0,
      discarded: [],
      savedCount: 0,
      pendingCount: 0,
      errors: [secRes.error || `HTTP ${secRes.status}`],
      receivedKeys: [],
      mappedKeys: [],
      savedKeys: [],
      pagesFetched: 0,
      incomplete: true,
      lastSyncedAt: now,
    }));

    return {
      report: {
        accountScope: server.accountScope,
        serverId: server.sourceId,
        machineIdentifier: server.machineIdentifier,
        serverName: server.serverName,
        owned: server.owned,
        connectionType: serverOffline ? 'offline' : server.connectionType || 'https_direct',
        reachable: !serverOffline,
        revoked: serverRevoked,
        libraries: fallbackLibs,
        lastSyncedAt: now,
        errors: [
          serverRevoked
            ? `Permisos revocados en ${server.serverName} (HTTP ${secRes.status}).`
            : `No se pudo contactar con ${server.serverName}: ${secRes.error || `HTTP ${secRes.status}`}.`,
        ],
      },
      updatedLibraryPrefs: existingPrefs,
      committedBySection: {},
      revokedSectionKeys: serverRevoked ? existingPrefs.map((p) => p.sectionKey) : [],
      unselectedSectionKeys: [],
      serverRevoked,
      serverOffline,
    };
  }

  const sectionsContainer = extractPlexContainer(secRes.data);
  const rawDirs = normalizeMetadataArray(sectionsContainer?.Directory) as PlexRawDirectory[];

  const updatedLibraryPrefs = mergePlexLibraryPrefs(rawDirs, server.libraryPrefs);
  const prefByKey = new Map(updatedLibraryPrefs.map((p) => [p.sectionKey, p]));

  const libraryDiagnostics: PlexLibraryDiagnostic[] = [];
  const committedBySection: Record<string, MediaItem[]> = {};
  const partialBySection: Record<string, MediaItem[]> = {};
  const revokedSectionKeys: string[] = [];
  const unselectedSectionKeys: string[] = [];
  const serverErrors: string[] = [];

  for (const dir of rawDirs) {
    const key = dir.key !== undefined ? String(dir.key) : '';
    if (!key) continue;
    const pref = prefByKey.get(key);
    const classified = classifyPlexSection(dir);

    if (!classified.supported) {
      libraryDiagnostics.push({
        accountScope: server.accountScope,
        serverId: server.sourceId,
        serverName: server.serverName,
        machineIdentifier: server.machineIdentifier,
        sectionKey: key,
        sectionTitle: String(dir.title || `Sección ${key}`),
        sectionType: classified.sectionType,
        unit: 'no soportado',
        owned: server.owned,
        serverReachable: true,
        selected: false,
        status: 'unsupported',
        statusDetail: `Biblioteca de ${classified.sectionType === 'artist' ? 'música' : classified.sectionType === 'photo' ? 'fotos' : 'otro tipo'} excluida automáticamente.`,
        receivedRaw: 0,
        uniqueKeysCount: 0,
        pageDuplicates: 0,
        discarded: [],
        savedCount: 0,
        pendingCount: 0,
        errors: [],
        receivedKeys: [],
        mappedKeys: [],
        savedKeys: [],
        pagesFetched: 0,
        incomplete: false,
        lastSyncedAt: now,
      });
      continue;
    }

    if (pref && !pref.selected) {
      unselectedSectionKeys.push(key);
      libraryDiagnostics.push({
        accountScope: server.accountScope,
        serverId: server.sourceId,
        serverName: server.serverName,
        machineIdentifier: server.machineIdentifier,
        sectionKey: key,
        sectionTitle: pref.title,
        sectionType: classified.sectionType,
        unit: classified.unit,
        owned: server.owned,
        serverReachable: true,
        selected: false,
        status: 'unselected',
        statusDetail: 'Desmarcada por el usuario en Ajustes → Plex.',
        receivedRaw: 0,
        uniqueKeysCount: 0,
        pageDuplicates: 0,
        discarded: [],
        savedCount: 0,
        pendingCount: 0,
        errors: [],
        receivedKeys: [],
        mappedKeys: [],
        savedKeys: [],
        pagesFetched: 0,
        incomplete: false,
        lastSyncedAt: now,
      });
      continue;
    }

    const res = await fetchPlexSectionPaginated({
      server,
      section: dir,
      fetcher,
      pageSize,
      signal,
      onProgress,
    });

    libraryDiagnostics.push(res.diagnostic);
    if (pref) {
      pref.lastStatus = res.diagnostic.status;
    }

    if (res.revoked) {
      revokedSectionKeys.push(key);
      serverErrors.push(...res.diagnostic.errors);
    } else if (res.complete) {
      committedBySection[key] = res.items;
    } else {
      if (res.items.length > 0) {
        partialBySection[key] = res.items;
      }
      serverErrors.push(...res.diagnostic.errors);
    }
  }

  return {
    report: {
      accountScope: server.accountScope,
      serverId: server.sourceId,
      machineIdentifier: server.machineIdentifier,
      serverName: server.serverName,
      owned: server.owned,
      connectionType: server.connectionType || 'https_direct',
      reachable: true,
      revoked: false,
      libraries: libraryDiagnostics,
      lastSyncedAt: now,
      errors: serverErrors,
    },
    updatedLibraryPrefs,
    committedBySection,
    partialBySection,
    revokedSectionKeys,
    unselectedSectionKeys,
    serverRevoked: false,
    serverOffline: false,
  };
}

/**
 * Safely reconciles staged per-section Plex sync results into the local catalog:
 * - Preserves ALL items from other providers (IPTV, Stremio) and OTHER Plex accounts/users/servers.
 * - Preserves previous valid cache for any server/section that was offline or had an incomplete sync.
 * - Immediately hides/removes items from revoked servers/sections (401/403) or unselected sections.
 * - Atomically swaps each section ONLY when its new generation completed cleanly.
 */
export function reconcilePlexCatalogGeneration(
  existingCatalog: MediaItem[],
  syncResult: SyncPlexServerFullResult
): MediaItem[] {
  const {
    report,
    committedBySection,
    partialBySection,
    revokedSectionKeys,
    unselectedSectionKeys,
    serverRevoked,
    serverOffline,
  } = syncResult;

  const targetAccount = report.accountScope;
  const targetMachine = report.machineIdentifier;
  const targetSourceId = report.serverId;

  const isTargetServerItem = (item: MediaItem): boolean => {
    const matchesMachine =
      (item.plexMachineId && item.plexMachineId === targetMachine) ||
      item.sources.some((s) => s.sourceId === targetSourceId || s.plexMachineId === targetMachine);
    if (!matchesMachine) return false;
    if (item.plexAccountScope && targetAccount && item.plexAccountScope !== targetAccount) {
      return false;
    }
    return true;
  };

  if (serverOffline && !serverRevoked) {
    return existingCatalog;
  }

  if (serverRevoked) {
    return existingCatalog.filter((item) => !isTargetServerItem(item));
  }

  const committedSections = new Set(Object.keys(committedBySection));
  const removeSections = new Set([...revokedSectionKeys, ...unselectedSectionKeys]);
  const validSectionKeys = new Set(report.libraries.map((l) => l.sectionKey));
  const existingSectionsWithCache = new Set<string>();

  const preserved = existingCatalog.filter((item) => {
    if (!isTargetServerItem(item)) return true;
    const secKey = item.plexSectionKey || item.sources.find((s) => s.plexSectionKey)?.plexSectionKey;
    if (!secKey) {
      return committedSections.size === 0;
    }
    if (removeSections.has(secKey)) return false;
    if (committedSections.has(secKey)) return false;
    if (!validSectionKeys.has(secKey)) return false;
    existingSectionsWithCache.add(secKey);
    return true;
  });

  const newlyCommitted: MediaItem[] = [];
  for (const secItems of Object.values(committedBySection)) {
    newlyCommitted.push(...secItems);
  }
  // If a section had ZERO prior cached items (first sync) and failed midway after fetching items,
  // keep those items so the user isn't left with an empty library while preserving prior cache whenever it exists.
  if (partialBySection) {
    for (const [secKey, partialItems] of Object.entries(partialBySection)) {
      if (!committedSections.has(secKey) && !existingSectionsWithCache.has(secKey) && partialItems.length > 0) {
        newlyCommitted.push(...partialItems);
      }
    }
  }

  return [...preserved, ...newlyCommitted];
}

/**
 * On-demand hydration of a single Plex item's full metadata & real audio/subtitle tracks
 * (`/library/metadata/{ratingKey}?includeGuids=1`).
 */
export async function fetchPlexItemDetails(
  params: {
    serverUrl: string;
    accessToken: string;
    ratingKey: string;
    machineIdentifier: string;
    sourceId: string;
    serverName: string;
    accountScope: string;
    sectionKey?: string;
    sectionTitle?: string;
  },
  fetcher: PlexJsonFetcher
): Promise<MediaItem | null> {
  const url = buildPlexUrl(params.serverUrl, `/library/metadata/${params.ratingKey}`, params.accessToken, {
    includeGuids: 1,
  });
  const res = await fetcher(url, 20000);
  if (!res.ok || !res.data) return null;
  const mc = extractPlexContainer(res.data);
  const meta = normalizeMetadataArray(mc?.Metadata)[0];
  if (!meta) return null;

  const mapped = mapPlexMetadataEntry(meta, {
    accountScope: params.accountScope,
    sourceId: params.sourceId,
    serverName: params.serverName,
    machineIdentifier: params.machineIdentifier,
    serverUrl: params.serverUrl,
    accessToken: params.accessToken,
    sectionKey: params.sectionKey || '',
    sectionTitle: params.sectionTitle || 'Plex',
    sectionType: meta.type === 'show' ? 'show' : 'movie',
  });
  return mapped.item || null;
}

/**
 * On-demand paginated hydration of Plex series episodes (`/library/metadata/{ratingKey}/allLeaves`),
 * preserving specials (`seasonNumber === 0`), multi-version Media/Part sources, and real Castilian audio tracks.
 */
export async function fetchPlexSeriesEpisodes(
  params: {
    serverUrl: string;
    accessToken: string;
    seriesRatingKey: string;
    machineIdentifier: string;
    sourceId: string;
    serverName: string;
    accountScope: string;
    sectionKey?: string;
    sectionTitle?: string;
    pageSize?: number;
  },
  fetcher: PlexJsonFetcher
): Promise<{
  episodes: Episode[];
  seasons: SeasonSummary[];
  complete: boolean;
  error?: string;
}> {
  const pageSize = Math.max(1, params.pageSize ?? DEFAULT_PLEX_PAGE_SIZE);
  const cleanBase = params.serverUrl.replace(/\/+$/, '');
  const episodes: Episode[] = [];
  const seenKeys = new Set<string>();
  const seasonCounts = new Map<number, number>();

  let offset = 0;
  let pages = 0;
  let totalSize: number | undefined;

  const seenEpisodePageFingerprints = new Set<string>();

  // ZERO artificial page cap for series episodes (handles 1,000+ episode anime/soaps cleanly)
  while (true) {
    const url = buildPlexUrl(
      cleanBase,
      `/library/metadata/${params.seriesRatingKey}/allLeaves`,
      params.accessToken,
      {
        'X-Plex-Container-Start': offset,
        'X-Plex-Container-Size': pageSize,
        includeGuids: 1,
      }
    );
    const res = await fetcher(url, DEFAULT_PLEX_PAGE_TIMEOUT_MS);
    if (!res.ok) {
      return {
        episodes,
        seasons: Array.from(seasonCounts.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([seasonNumber, episodeCount]) => ({
            seasonNumber,
            name: seasonNumber === 0 ? 'Especiales' : `Temporada ${seasonNumber}`,
            episodeCount,
          })),
        complete: false,
        error: res.error || `HTTP ${res.status}`,
      };
    }

    const container = extractPlexContainer(res.data);
    const rawEps = normalizeMetadataArray(container?.Metadata);
    if (typeof container?.totalSize === 'number') totalSize = container.totalSize;
    else if (typeof container?.totalSize === 'string' && /^\d+$/.test(container.totalSize)) {
      totalSize = Number(container.totalSize);
    }

    pages += 1;
    if (rawEps.length === 0) break;
    const fp = `${rawEps.length}:${String(rawEps[0]?.ratingKey ?? '')}:${String(rawEps[rawEps.length - 1]?.ratingKey ?? '')}`;
    if (offset > 0 && seenEpisodePageFingerprints.has(fp)) break;
    seenEpisodePageFingerprints.add(fp);

    for (const rawEp of rawEps) {
      if (!rawEp || rawEp.ratingKey === undefined || rawEp.ratingKey === null) continue;
      const epKey = String(rawEp.ratingKey);
      const compositeKey = buildPlexCompositeKey(params.accountScope, params.machineIdentifier, epKey);
      if (seenKeys.has(compositeKey)) continue;
      seenKeys.add(compositeKey);

      const seasonNumber = typeof rawEp.parentIndex === 'number' ? rawEp.parentIndex : 1;
      const episodeNumber = typeof rawEp.index === 'number' ? rawEp.index : episodes.length + 1;
      seasonCounts.set(seasonNumber, (seasonCounts.get(seasonNumber) || 0) + 1);

      const epEditionLabel =
        typeof rawEp.editionTitle === 'string' && rawEp.editionTitle.trim()
          ? rawEp.editionTitle.trim()
          : undefined;
      const epEdition = detectPlexEditionType(epEditionLabel);

      const epSources: StreamSource[] = [];
      const mediaList = Array.isArray(rawEp.Media) ? rawEp.Media : [];
      for (let mIdx = 0; mIdx < mediaList.length; mIdx++) {
        const mediaObj = mediaList[mIdx];
        const parts = Array.isArray(mediaObj?.Part) ? mediaObj.Part : [];
        for (let pIdx = 0; pIdx < parts.length; pIdx++) {
          const part = parts[pIdx];
          if (!part?.key) continue;
          const resolution = String(mediaObj.videoResolution || '1080p');
          const detailedQ = detectDetailedQuality(`${resolution} ${mediaObj.videoCodec || ''}`);
          const audioInfo = extractPlexAudioAndSubtitleInfo(part);
          const streamUrl = buildPlexUrl(cleanBase, part.key, params.accessToken);
          epSources.push({
            id: `plex-ep-${params.machineIdentifier}-${epKey}-m${mediaObj.id ?? mIdx}-p${part.id ?? pIdx}`,
            sourceId: params.sourceId,
            sourceType: 'plex',
            serverName: `${params.serverName}${epEditionLabel ? ` · ${epEditionLabel}` : ''}`,
            url: streamUrl,
            format: detectStreamFormat(streamUrl),
            quality: detailedQ.quality === 'Desconocida' ? detectQualityFromText(resolution) : detailedQ.quality,
            qualityScore: detailedQ.quality === 'Desconocida' ? undefined : detailedQ.score,
            codec: mediaObj.videoCodec ? String(mediaObj.videoCodec).toUpperCase() : undefined,
            language: audioInfo.language,
            castilianStatus: audioInfo.castilianStatus,
            confirmedCastilianAudio: audioInfo.confirmedCastilianAudio,
            audioTracks: audioInfo.audioTracks.length > 0 ? audioInfo.audioTracks : undefined,
            subtitles: audioInfo.subtitles.length > 0 ? audioInfo.subtitles : undefined,
            edition: epEdition,
            editionLabel: epEditionLabel,
            directPlay: true,
            compatible: true,
            available: true,
            providerOnline: true,
            externalItemId: compositeKey,
            plexAccountScope: params.accountScope,
            plexMachineId: params.machineIdentifier,
            plexRatingKey: epKey,
            plexSectionKey: params.sectionKey,
            plexSectionTitle: params.sectionTitle,
            plexParentRatingKey: rawEp.parentRatingKey !== undefined ? String(rawEp.parentRatingKey) : undefined,
            plexGrandparentRatingKey: params.seriesRatingKey,
            tracksPendingHydration: audioInfo.tracksPendingHydration,
          });
        }
      }

      episodes.push({
        id: `plex-ep-${params.machineIdentifier}-${epKey}`,
        seasonNumber,
        seasonName: seasonNumber === 0 ? 'Especiales' : `Temporada ${seasonNumber}`,
        episodeNumber,
        isSpecial: seasonNumber === 0,
        title: rawEp.title?.trim() || `Episodio ${episodeNumber}`,
        synopsis: rawEp.summary?.trim() || '',
        durationMinutes: rawEp.duration ? Math.max(1, Math.round(Number(rawEp.duration) / 60000)) : 45,
        releaseDate: typeof rawEp.originallyAvailableAt === 'string' ? rawEp.originallyAvailableAt : undefined,
        thumbnail: rawEp.thumb ? buildPlexUrl(cleanBase, rawEp.thumb, params.accessToken) : undefined,
        edition: epEdition,
        editionLabel: epEditionLabel,
        plexCompositeKey: compositeKey,
        sources: epSources,
      });
    }

    offset += rawEps.length;
    if (totalSize !== undefined && offset >= totalSize) break;
  }

  episodes.sort((a, b) =>
    a.seasonNumber !== b.seasonNumber ? a.seasonNumber - b.seasonNumber : a.episodeNumber - b.episodeNumber
  );

  const seasons: SeasonSummary[] = Array.from(seasonCounts.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([seasonNumber, episodeCount]) => ({
      seasonNumber,
      name: seasonNumber === 0 ? 'Especiales' : `Temporada ${seasonNumber}`,
      episodeCount,
    }));

  return {
    episodes,
    seasons,
    complete: true,
  };
}
