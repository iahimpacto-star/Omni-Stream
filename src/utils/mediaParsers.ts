import type {
  ArtworkPalette,
  ChannelCustomization,
  ChannelSortMode,
  EpgProgram,
  GroupCustomization,
  LibrarySortBy,
  LiveChannel,
  MediaItem,
  PersistedState,
  SourceType,
  StreamSource,
  VideoQuality,
  WatchProgress,
} from '../types/media';
import { validateM3uPayloadSize, validateXmltvPayload } from './sanitizer';

const QUALITY_RANK: Record<VideoQuality, number> = {
  '4K DV/HDR10+': 100,
  '4K HDR': 100,
  '4K': 90,
  '1080p HDR': 80,
  '1080p': 70,
  '720p': 50,
  SD: 30,
  Desconocida: 20,
  'CAM/TS': 10,
};

const PALETTES: ArtworkPalette[] = [
  { from: '#1a2744', via: '#0f172a', to: '#090b10', accent: '#38bdf8', motif: 'orbit' },
  { from: '#311a2c', via: '#191322', to: '#090b10', accent: '#f59e0b', motif: 'noir' },
  { from: '#103133', via: '#0d1d24', to: '#090b10', accent: '#34d399', motif: 'glacier' },
  { from: '#2d1e15', via: '#181414', to: '#090b10', accent: '#fb923c', motif: 'beacon' },
  { from: '#1f1b38', via: '#141326', to: '#090b10', accent: '#818cf8', motif: 'prism' },
  { from: '#2e1620', via: '#17111a', to: '#090b10', accent: '#fb7185', motif: 'horizon' },
];

export function pickPaletteForTitle(title: string): ArtworkPalette {
  let hash = 0;
  for (let i = 0; i < title.length; i++) {
    hash = (hash * 31 + title.charCodeAt(i)) >>> 0;
  }
  return PALETTES[hash % PALETTES.length];
}

export function normalizeMediaKey(title: string, year?: number): string {
  const cleanTitle = title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return year ? `${cleanTitle}::${year}` : cleanTitle;
}

export interface NormalizedTitleMeta {
  cleanTitle: string;
  quality: VideoQuality;
  language?: string;
  codec?: string;
  year?: number;
}

const LANG_PREFIX_MAP: Record<string, string> = {
  ES: 'ES',
  ESP: 'ES',
  SPA: 'ES',
  CAST: 'ES',
  LAT: 'LATAM',
  LATAM: 'LATAM',
  MX: 'LATAM',
  AR: 'LATAM',
  EN: 'EN',
  ENG: 'EN',
  UK: 'UK',
  US: 'US',
  USA: 'US',
  FR: 'FR',
  DE: 'DE',
  IT: 'IT',
  PT: 'PT',
  BR: 'PT',
  MULTI: 'MULTI',
  DUAL: 'DUAL',
  VOSE: 'VOSE',
};

/**
 * Cleans messy technical IPTV prefixes/tags (e.g. "ES |", "FHD", "4K", "[HEVC]", "|VOD|")
 * into a clean display title while preserving extracted quality, language, codec, and year.
 */
export function normalizeIptvTitle(rawTitle: string): NormalizedTitleMeta {
  let working = rawTitle.trim();
  let language: string | undefined;
  let codec: string | undefined;
  let year: number | undefined;

  const quality = detectQualityFromText(working);

  // Detect codec
  if (/\b(HEVC|H\.?265|X265)\b/i.test(working)) {
    codec = 'HEVC';
  } else if (/\b(H\.?264|X264|AVC)\b/i.test(working)) {
    codec = 'H.264';
  } else if (/\b(AV1)\b/i.test(working)) {
    codec = 'AV1';
  } else if (/\b(DOLBY|ATMOS|DD5\.1|AC3)\b/i.test(working)) {
    codec = 'Dolby';
  }

  // Detect leading country/language prefix like "ES | ", "ES:", "[ES] ", "|ES| ", "SPA - "
  const prefixRegex =
    /^(?:[|[\](]\s*)?(ES|ESP|SPA|CAST|LAT|LATAM|MX|AR|EN|ENG|UK|US|USA|FR|DE|IT|PT|BR|MULTI|DUAL|VOSE)(?:\s*[|\]]|\s*[:\-–]\s+|\s*\|\s*)/i;
  let prefixMatch = working.match(prefixRegex);
  while (prefixMatch) {
    const code = prefixMatch[1].toUpperCase();
    if (!language && LANG_PREFIX_MAP[code]) {
      language = LANG_PREFIX_MAP[code];
    }
    working = working.slice(prefixMatch[0].length).trim();
    prefixMatch = working.match(prefixRegex);
  }

  // Detect inline language/tag brackets like [ES], (VOSE), (DUAL), (MULTI)
  const inlineLang = working.match(/[[(|]\s*(ES|ESP|SPA|LATAM|LAT|EN|UK|US|FR|DE|IT|PT|VOSE|DUAL|MULTI)\s*[\])|]/i);
  if (inlineLang && !language) {
    language = LANG_PREFIX_MAP[inlineLang[1].toUpperCase()];
  }

  // Extract year in parentheses or brackets
  const yearMatch = working.match(/[([]((?:19|20)\d{2})[\])]/);
  if (yearMatch) {
    year = parseInt(yearMatch[1], 10);
    working = working.replace(yearMatch[0], ' ');
  }

  // Strip technical prefixes/tags: |VOD|, VOD:, [HEVC], (FHD), 4K, UHD, HDR, H.265, 50FPS, RAW, etc.
  working = working
    .replace(/\|?\s*VOD\s*\|?:?/gi, ' ')
    .replace(/[[(]\s*(?:HEVC|H\.?265|X265|H\.?264|X264|AVC|AV1|4K|UHD|FHD|HD|SD|HDR10?\+?|HDR|RAW|VIP|50FPS|60FPS|MULTI|DUAL|VOSE|ES|ESP|SPA|EN|UK|US|FR|DE|IT|PT|LATAM|LAT)\s*[\])]/gi, ' ')
    .replace(/(?:^|\s)[|:]\s*(?:HEVC|4K|UHD|FHD|HD|SD|HDR|VOD|RAW|VIP)\b/gi, ' ')
    .replace(/\b(?:4K\s*HDR|HDR10\+?|HDR|UHD|2160P|4K|1080P|FHD|FULL\s*HD|720P|HDTV|HEVC|H\.?265|X265|H\.?264|X264|50FPS|60FPS|RAW|VIP|MULTI-AUDIO|DUAL-AUDIO)\b/gi, ' ')
    .replace(/\b(?:HD|SD)\b(?=\s*(?:$|[|•·\-–]))/gi, ' ')
    .replace(/\(\s*\)|\[\s*\]/g, ' ')
    .replace(/^[|\-:•·/\s]+|[|\-:•·/\s]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return {
    cleanTitle: working || rawTitle.trim(),
    quality,
    language,
    codec,
    year,
  };
}

export function detectQualityFromText(text: string): VideoQuality {
  const upper = text.toUpperCase();
  if (upper.includes('4K') && upper.includes('HDR')) return '4K HDR';
  if (upper.includes('4K') || upper.includes('2160') || upper.includes('UHD')) return '4K';
  if (upper.includes('1080') || upper.includes('FHD')) return '1080p';
  if (upper.includes('720') || upper.includes('HD')) return '720p';
  return '1080p';
}

export function detectStreamFormat(url: string): 'hls' | 'mp4' {
  const lower = url.toLowerCase();
  if (lower.includes('.m3u8') || lower.includes('format=hls') || lower.includes('/live/')) {
    return 'hls';
  }
  return 'mp4';
}

export function getBestQuality(sources: StreamSource[]): VideoQuality {
  if (!sources.length) return '1080p';
  return [...sources].sort((a, b) => QUALITY_RANK[b.quality] - QUALITY_RANK[a.quality])[0].quality;
}

/**
 * Ranks available stream sources for Smart Play 1-click playback and automatic failover,
 * honoring user-defined SourceType priority, preferred format, and video quality.
 */
export function rankSourcesByPriority(
  sources: StreamSource[],
  sourcePriority: SourceType[] = ['plex', 'catalog', 'stremio', 'iptv'],
  preferredFormat: 'auto' | 'hls' | 'mp4' = 'auto'
): StreamSource[] {
  if (sources.length <= 1) return [...sources];
  const prioMap = new Map(sourcePriority.map((t, i) => [t, i]));

  return [...sources].sort((a, b) => {
    const pA = prioMap.has(a.sourceType) ? prioMap.get(a.sourceType)! : 99;
    const pB = prioMap.has(b.sourceType) ? prioMap.get(b.sourceType)! : 99;
    if (pA !== pB) return pA - pB;

    if (preferredFormat !== 'auto') {
      const fA = a.format === preferredFormat ? 0 : 1;
      const fB = b.format === preferredFormat ? 0 : 1;
      if (fA !== fB) return fA - fB;
    }

    return QUALITY_RANK[b.quality] - QUALITY_RANK[a.quality];
  });
}

/**
 * Merges movies or series coming from multiple heterogeneous sources (Plex, Stremio, IPTV VOD, Own Catalog)
 * into a single canonical MediaItem with deduplicated StreamSources.
 */
export function fuseMediaItems(items: MediaItem[]): MediaItem[] {
  const map = new Map<string, MediaItem>();

  for (const item of items) {
    const key = `${item.kind}::${normalizeMediaKey(item.title, item.year)}`;
    const existing = map.get(key);
    if (!existing) {
      map.set(key, {
        ...item,
        sources: [...item.sources],
        episodes: item.episodes ? item.episodes.map((ep) => ({ ...ep, sources: [...ep.sources] })) : undefined,
      });
      continue;
    }

    const seenSourceKeys = new Set(existing.sources.map((s) => `${s.sourceId}::${s.url}`));
    const mergedSources = [...existing.sources];
    for (const s of item.sources) {
      const sKey = `${s.sourceId}::${s.url}`;
      if (!seenSourceKeys.has(sKey)) {
        mergedSources.push(s);
        seenSourceKeys.add(sKey);
      }
    }
    mergedSources.sort((a, b) => QUALITY_RANK[b.quality] - QUALITY_RANK[a.quality]);

    // Merge episodes if series
    let mergedEpisodes = existing.episodes;
    if (item.kind === 'series' && item.episodes?.length) {
      const epMap = new Map<string, NonNullable<MediaItem['episodes']>[number]>();
      for (const ep of existing.episodes ?? []) {
        epMap.set(`S${ep.seasonNumber}E${ep.episodeNumber}`, { ...ep, sources: [...ep.sources] });
      }
      for (const ep of item.episodes) {
        const epKey = `S${ep.seasonNumber}E${ep.episodeNumber}`;
        const prev = epMap.get(epKey);
        if (!prev) {
          epMap.set(epKey, { ...ep, sources: [...ep.sources] });
        } else {
          const prevUrls = new Set(prev.sources.map((s) => s.url));
          for (const s of ep.sources) {
            if (!prevUrls.has(s.url)) prev.sources.push(s);
          }
        }
      }
      mergedEpisodes = Array.from(epMap.values()).sort(
        (a, b) => a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber
      );
    }

    map.set(key, {
      ...existing,
      poster: existing.poster || item.poster,
      backdrop: existing.backdrop || item.backdrop,
      synopsis: existing.synopsis.length >= item.synopsis.length ? existing.synopsis : item.synopsis,
      genres: Array.from(new Set([...existing.genres, ...item.genres])),
      cast: existing.cast.length ? existing.cast : item.cast,
      rating: Math.max(existing.rating, item.rating),
      popularity: Math.max(existing.popularity, item.popularity),
      addedAt: Math.max(existing.addedAt, item.addedAt),
      language: existing.language || item.language,
      codec: existing.codec || item.codec,
      sources: mergedSources,
      episodes: mergedEpisodes,
    });
  }

  return Array.from(map.values());
}

export interface ParsedM3UResult {
  channels: LiveChannel[];
  movies: MediaItem[];
  series: MediaItem[];
}

function parseExtInfAttributes(line: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const regex = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(line)) !== null) {
    attrs[match[1].toLowerCase()] = match[2];
  }
  return attrs;
}

/**
 * Finds the separator comma in an #EXTINF line that sits OUTSIDE double-quoted attributes
 * so titles containing commas (e.g. "El Bueno, el Feo y el Malo") are preserved intact.
 */
function findExtInfCommaIndex(line: string): number {
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      return i;
    }
  }
  return line.lastIndexOf(',');
}

function processM3UEntry(
  currentExtInf: string,
  line: string,
  lineIndex: number,
  sourceId: string,
  playlistName: string,
  state: {
    channels: LiveChannel[];
    movies: MediaItem[];
    seriesMap: Map<string, MediaItem>;
    channelCounter: number;
  }
) {
  const attrs = parseExtInfAttributes(currentExtInf);
  const commaIdx = findExtInfCommaIndex(currentExtInf);
  const rawTitle = commaIdx >= 0 ? currentExtInf.slice(commaIdx + 1).trim() : attrs['tvg-name'] || 'Sin título';
  const group = attrs['group-title'] || 'General';
  const groupLower = group.toLowerCase();
  const urlLower = line.toLowerCase();
  const logo = attrs['tvg-logo'] || undefined;
  const format = detectStreamFormat(line);
  const isKids = /infantil|kids|dibujos|familia|disney|animaci/i.test(`${group} ${rawTitle}`);

  const seriesMatch =
    rawTitle.match(/^(.*?)\s*[Ss](\d{1,2})\s*[-_. ]?[Ee](\d{1,3})(?:\s*[-:]\s*(.*))?$/) ||
    rawTitle.match(/^(.*?)\s*[Tt](\d{1,2})\s*[-_. ]?[EeCc](\d{1,3})(?:\s*[-:]\s*(.*))?$/) ||
    rawTitle.match(/^(.*?)\s*(\d{1,2})[xX](\d{1,3})(?:\s*[-:]\s*(.*))?$/);
  const isSeriesGroup =
    Boolean(seriesMatch) ||
    /\b(series|serie|temporada|season|vod\s+series|novelas|telenovelas|miniseries)\b/i.test(groupLower) ||
    urlLower.includes('/series/');
  const isMovieGroup =
    !isSeriesGroup &&
    (/\b(vod|pel[ií]culas?|movies?|films?|cine\s+vod|estrenos|cinema)\b/i.test(groupLower) ||
      /\|\s*vod\s*\|/i.test(rawTitle) ||
      urlLower.includes('/movie/') ||
      /\.(mp4|mkv|avi|m4v|mov)(\?|$)/i.test(urlLower));

  if (isSeriesGroup) {
    const rawShow = (seriesMatch ? seriesMatch[1] : rawTitle).trim() || rawTitle;
    const norm = normalizeIptvTitle(rawShow);
    const seasonNum = seriesMatch ? parseInt(seriesMatch[2], 10) : 1;
    const epNum = seriesMatch ? parseInt(seriesMatch[3], 10) : 1;
    const epTitle = seriesMatch?.[4] ? normalizeIptvTitle(seriesMatch[4]).cleanTitle : `Episodio ${epNum}`;
    const year = norm.year || 2024;
    const cleanShowTitle = norm.cleanTitle;
    const key = normalizeMediaKey(cleanShowTitle, year);
    const palette = pickPaletteForTitle(cleanShowTitle);

    const epSource: StreamSource = {
      id: `${sourceId}-ep-${lineIndex}`,
      sourceId,
      sourceType: 'iptv',
      serverName: playlistName,
      url: line,
      format,
      quality: norm.quality,
      language: norm.language || 'ES',
      codec: norm.codec,
    };

    let show = state.seriesMap.get(key);
    if (!show) {
      const cleanedGroup = normalizeIptvTitle(group.replace(/\b(?:vod|series?)\b/gi, '').trim()).cleanTitle;
      show = {
        id: `iptv-series-${sourceId}-${state.seriesMap.size + 1}`,
        kind: 'series',
        title: cleanShowTitle,
        originalTitle: rawShow !== cleanShowTitle ? rawShow : undefined,
        year,
        durationMinutes: 48,
        rating: 7.8,
        popularity: 75,
        genres: [cleanedGroup || group || 'Series'],
        synopsis: `Serie importada automáticamente desde la lista IPTV "${playlistName}".`,
        cast: [],
        ageRating: isKids ? 'TP' : '+12',
        isKidsFriendly: isKids,
        poster: logo,
        backdrop: logo,
        ambientColor: palette.accent,
        artworkPalette: palette,
        addedAt: Date.now() - lineIndex * 1000,
        catalogOrigin: 'user',
        language: norm.language,
        codec: norm.codec,
        iptvGroup: group || cleanedGroup || 'Series',
        sources: [epSource],
        episodes: [],
      };
      state.seriesMap.set(key, show);
    }
    show.episodes!.push({
      id: `${show.id}-s${seasonNum}e${epNum}-${lineIndex}`,
      seasonNumber: seasonNum,
      episodeNumber: epNum,
      title: epTitle,
      synopsis: `Temporada ${seasonNum}, Episodio ${epNum} desde ${playlistName}.`,
      durationMinutes: 45,
      thumbnail: logo,
      artworkPalette: palette,
      sources: [epSource],
    });
  } else if (isMovieGroup) {
    const norm = normalizeIptvTitle(rawTitle);
    const year = norm.year || 2024;
    const cleanTitle = norm.cleanTitle;
    const palette = pickPaletteForTitle(cleanTitle);
    const cleanedGroup = normalizeIptvTitle(group.replace(/\b(?:vod|pel[ií]culas?|movies?)\b/gi, '').trim()).cleanTitle;

    state.movies.push({
      id: `iptv-movie-${sourceId}-${state.movies.length + 1}`,
      kind: 'movie',
      title: cleanTitle,
      originalTitle: rawTitle !== cleanTitle ? rawTitle : undefined,
      year,
      durationMinutes: 112,
      rating: 7.6,
      popularity: 74,
      genres: [cleanedGroup || group || 'Cine'],
      synopsis: `Película VOD importada desde la lista IPTV "${playlistName}".`,
      cast: [],
      ageRating: isKids ? 'TP' : '+12',
      isKidsFriendly: isKids,
      poster: logo,
      backdrop: logo,
      ambientColor: palette.accent,
      artworkPalette: palette,
      addedAt: Date.now() - lineIndex * 1000,
      catalogOrigin: 'user',
      language: norm.language,
      codec: norm.codec,
      iptvGroup: group || cleanedGroup || 'Cine',
      sources: [
        {
          id: `${sourceId}-mov-${lineIndex}`,
          sourceId,
          sourceType: 'iptv',
          serverName: playlistName,
          url: line,
          format,
          quality: norm.quality,
          language: norm.language || 'ES',
          codec: norm.codec,
        },
      ],
    });
  } else {
    const norm = normalizeIptvTitle(rawTitle);
    const chNum = attrs['tvg-chno'] ? parseInt(attrs['tvg-chno'], 10) : state.channelCounter++;
    const palette = pickPaletteForTitle(norm.cleanTitle);
    state.channels.push({
      id: `iptv-ch-${sourceId}-${state.channels.length + 1}`,
      sourceId,
      playlistName,
      number: Number.isFinite(chNum) ? chNum : state.channelCounter++,
      name: norm.cleanTitle,
      rawName: rawTitle !== norm.cleanTitle ? rawTitle : undefined,
      group,
      logo,
      logoColor: palette.accent,
      streamUrl: line,
      format,
      quality: norm.quality,
      language: norm.language,
      codec: norm.codec,
      epgId: attrs['tvg-id'] || norm.cleanTitle.toLowerCase(),
      hasCatchup: Boolean(attrs['catchup'] || attrs['catchup-days']),
      isKidsFriendly: isKids,
    });
  }
}

/**
 * Extracts the first valid http(s):// EPG URL from an #EXTM3U header's
 * `url-tvg="..."` or `x-tvg-url="..."` attribute (TiviMate / Kodi standard).
 */
export function extractEpgUrlFromM3uHeader(content: string): string | null {
  if (!content) return null;
  const headerSlice = content.slice(0, 4096);
  const firstLineMatch = headerSlice.match(/^\s*(?:\uFEFF)?#EXTM3U([^\r\n]*)/im);
  if (!firstLineMatch) return null;
  const headerAttrs = firstLineMatch[1] || '';
  const attrMatch = headerAttrs.match(/(?:url-tvg|x-tvg-url)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s]+))/i);
  const rawVal = (attrMatch?.[1] || attrMatch?.[2] || attrMatch?.[3] || '').trim();
  if (!rawVal) return null;
  const candidates = rawVal.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
  for (const cand of candidates) {
    if (/^https?:\/\/\S+/i.test(cand)) {
      return cand;
    }
  }
  return null;
}

/**
 * Synchronous M3U/M3U8 parser with automatic title normalization and classification.
 */
export function parseM3UContent(
  content: string,
  sourceId: string,
  playlistName: string
): ParsedM3UResult {
  const lines = content.split(/\r?\n/);
  const state = {
    channels: [] as LiveChannel[],
    movies: [] as MediaItem[],
    seriesMap: new Map<string, MediaItem>(),
    channelCounter: 100,
  };

  let currentExtInf: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF:')) {
      currentExtInf = line;
      continue;
    }
    if (line.startsWith('#')) continue;

    if (currentExtInf && /^https?:\/\//i.test(line)) {
      processM3UEntry(currentExtInf, line, i, sourceId, playlistName, state);
      currentExtInf = null;
    }
  }

  return {
    channels: state.channels,
    movies: state.movies,
    series: Array.from(state.seriesMap.values()),
  };
}

export function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export interface M3uParseLiveCounts {
  channels: number;
  movies: number;
  series: number;
}

/**
 * Streaming, time-budgeted asynchronous M3U/M3U8 parser.
 * Scans the raw string directly with `indexOf('\n')` (zero giant `split()` array allocation)
 * and yields back to the browser/Android WebView every ~14 ms so even 100 MB+ playlists
 * never freeze the UI thread, emitting live counters throughout.
 */
export async function parseM3UContentAsync(
  content: string,
  sourceId: string,
  playlistName: string,
  onProgress?: (percent: number, counts: M3uParseLiveCounts) => void,
  batchSize = 400
): Promise<ParsedM3UResult> {
  const sizeCheck = validateM3uPayloadSize(content);
  if (!sizeCheck.ok) {
    throw new Error(sizeCheck.error || 'Archivo M3U demasiado grande.');
  }

  const totalLen = Math.max(1, content.length);
  const state = {
    channels: [] as LiveChannel[],
    movies: [] as MediaItem[],
    seriesMap: new Map<string, MediaItem>(),
    channelCounter: 100,
  };

  let currentExtInf: string | null = null;
  let pos = 0;
  let lineIndex = 0;
  let linesInSlice = 0;
  const nowFn = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  let sliceStart = nowFn();
  let lastProgressReport = 0;

  while (pos < content.length) {
    const nl = content.indexOf('\n', pos);
    const lineEnd = nl === -1 ? content.length : nl;
    let rawLine = content.slice(pos, lineEnd);
    pos = nl === -1 ? content.length : nl + 1;
    const idx = lineIndex++;

    if (rawLine.endsWith('\r')) {
      rawLine = rawLine.slice(0, -1);
    }
    const line = rawLine.trim();
    if (line) {
      if (line.startsWith('#EXTINF:')) {
        currentExtInf = line;
      } else if (!line.startsWith('#') && currentExtInf && /^https?:\/\//i.test(line)) {
        processM3UEntry(currentExtInf, line, idx, sourceId, playlistName, state);
        currentExtInf = null;
      }
    }

    linesInSlice++;
    if (linesInSlice >= batchSize || (linesInSlice >= 64 && nowFn() - sliceStart >= 14)) {
      linesInSlice = 0;
      const now = nowFn();
      if (onProgress && now - lastProgressReport >= 120) {
        lastProgressReport = now;
        onProgress(Math.min(99, Math.round((pos / totalLen) * 100)), {
          channels: state.channels.length,
          movies: state.movies.length,
          series: state.seriesMap.size,
        });
      }
      if (pos < content.length) {
        await yieldToMainThread();
        sliceStart = nowFn();
      }
    }
  }

  onProgress?.(100, {
    channels: state.channels.length,
    movies: state.movies.length,
    series: state.seriesMap.size,
  });
  return {
    channels: state.channels,
    movies: state.movies,
    series: Array.from(state.seriesMap.values()),
  };
}

/**
 * Parses XMLTV datetime strings (e.g. "20261229143000 +0100") and applies user hour offset.
 */
export function parseXmltvDate(raw: string, offsetHours = 0): number {
  const match = raw.trim().match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\s*([+-]\d{4}))?/);
  if (!match) return Date.now();
  const [, y, m, d, hh, mm, ss, tz] = match;
  let tzOffsetMinutes = 0;
  if (tz) {
    const sign = tz[0] === '-' ? -1 : 1;
    const tzH = parseInt(tz.slice(1, 3), 10);
    const tzM = parseInt(tz.slice(3, 5), 10);
    tzOffsetMinutes = sign * (tzH * 60 + tzM);
  }
  const utcMs =
    Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss)) -
    tzOffsetMinutes * 60_000;
  return utcMs + offsetHours * 3_600_000;
}

/**
 * Lightweight XMLTV EPG parser (works in both Browser and Node without DOMParser dependency).
 */
export function parseXmltvEpg(xml: string, offsetHours = 0): EpgProgram[] {
  const programs: EpgProgram[] = [];
  const progRegex = /<programme\s+([^>]+)>([\s\S]*?)<\/programme>/gi;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = progRegex.exec(xml)) !== null) {
    const attrStr = match[1];
    const body = match[2];
    const startAttr = attrStr.match(/start="([^"]+)"/i)?.[1];
    const stopAttr = attrStr.match(/stop="([^"]+)"/i)?.[1];
    const channelAttr = attrStr.match(/channel="([^"]+)"/i)?.[1];
    if (!startAttr || !stopAttr || !channelAttr) continue;

    const title = (body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || 'Programa').replace(/<[^>]+>/g, '').trim();
    const desc = (body.match(/<desc[^>]*>([\s\S]*?)<\/desc>/i)?.[1] || '').replace(/<[^>]+>/g, '').trim();
    const category = (body.match(/<category[^>]*>([\s\S]*?)<\/category>/i)?.[1] || 'General')
      .replace(/<[^>]+>/g, '')
      .trim();

    programs.push({
      id: `xmltv-${idx++}-${channelAttr}`,
      channelId: channelAttr,
      title,
      description: desc || 'Emisión programada según guía XMLTV.',
      category,
      startTime: parseXmltvDate(startAttr, offsetHours),
      endTime: parseXmltvDate(stopAttr, offsetHours),
    });
  }

  return programs;
}

/**
 * Batched asynchronous XMLTV parser yielding between chunks to avoid blocking the UI thread.
 */
export async function parseXmltvEpgAsync(
  xml: string,
  offsetHours = 0,
  onProgress?: (percent: number) => void,
  batchSize = 400
): Promise<EpgProgram[]> {
  const xmlCheck = validateXmltvPayload(xml);
  if (!xmlCheck.ok) {
    throw new Error(xmlCheck.error || 'Archivo XMLTV no permitido.');
  }
  const programs: EpgProgram[] = [];
  const progRegex = /<programme\s+([^>]+)>([\s\S]*?)<\/programme>/gi;
  const totalLen = Math.max(1, xml.length);
  let match: RegExpExecArray | null;
  let idx = 0;
  let batchCount = 0;

  while ((match = progRegex.exec(xml)) !== null) {
    const attrStr = match[1];
    const body = match[2];
    const startAttr = attrStr.match(/start="([^"]+)"/i)?.[1];
    const stopAttr = attrStr.match(/stop="([^"]+)"/i)?.[1];
    const channelAttr = attrStr.match(/channel="([^"]+)"/i)?.[1];
    if (startAttr && stopAttr && channelAttr) {
      const title = (body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || 'Programa')
        .replace(/<[^>]+>/g, '')
        .trim();
      const desc = (body.match(/<desc[^>]*>([\s\S]*?)<\/desc>/i)?.[1] || '').replace(/<[^>]+>/g, '').trim();
      const category = (body.match(/<category[^>]*>([\s\S]*?)<\/category>/i)?.[1] || 'General')
        .replace(/<[^>]+>/g, '')
        .trim();

      programs.push({
        id: `xmltv-${idx++}-${channelAttr}`,
        channelId: channelAttr,
        title,
        description: desc || 'Emisión programada según guía XMLTV.',
        category,
        startTime: parseXmltvDate(startAttr, offsetHours),
        endTime: parseXmltvDate(stopAttr, offsetHours),
      });
    }

    batchCount++;
    if (batchCount >= batchSize) {
      batchCount = 0;
      onProgress?.(Math.min(99, Math.round((progRegex.lastIndex / totalLen) * 100)));
      await yieldToMainThread();
    }
  }

  onProgress?.(100);
  return programs;
}

/**
 * Limits active in-memory EPG strictly to visible channels and the active 12-hour window
 * (from 1 hour prior for catch-up/ongoing programmes up to 12 hours ahead).
 */
export function filterActiveEpgWindow(
  programs: EpgProgram[],
  visibleChannelKeys: Set<string>,
  nowMs: number,
  forwardHours = 12
): EpgProgram[] {
  const windowStart = nowMs - 60 * 60_000;
  const windowEnd = nowMs + forwardHours * 3_600_000;
  return programs.filter(
    (p) =>
      visibleChannelKeys.has(p.channelId) &&
      p.endTime > windowStart &&
      p.startTime < windowEnd
  );
}

export interface DetectedIptvGroup {
  name: string;
  channelCount: number;
  regionTag: string;
}

export const COUNTRY_REGION_LABELS: Record<string, string> = {
  ES: 'España (ES)',
  LATAM: 'Latinoamérica',
  UK: 'Reino Unido (UK)',
  US: 'EE. UU. / Canadá',
  FR: 'Francia (FR)',
  DE: 'Alemania (DE)',
  IT: 'Italia (IT)',
  PT: 'Portugal / Brasil',
  NL: 'Países Bajos / BE',
  AR: 'Árabe / MENA',
  TR: 'Turquía (TR)',
  PL: 'Polonia (PL)',
  RO: 'Rumanía (RO)',
  RU: 'Rusia (RU)',
  GR: 'Grecia (GR)',
  ADULT: 'Adultos (+18)',
  Otros: 'Otros / General',
};

/**
 * Classifies an IPTV group name (and optional fallback channel language) into a clean
 * country/region tag so users can filter out UK, FR, DE, AR, Adult, etc. in 1 click.
 * Explicit non-Spanish country markers (e.g. "Movistar UK", "UK | Sports") are checked
 * BEFORE generic Spanish/brand keywords so foreign Movistar/DAZN mirrors are accurately tagged.
 */
export function detectGroupCountryTag(groupName: string, fallbackLang?: string): string {
  const raw = (groupName || '').trim();
  const upper = raw.toUpperCase();

  // 1. Adult / +18 groups first
  if (/(^|[\s|:\-[/(])(XXX|ADULT|ADULTOS|PORN|EROTIC|\+18|18\+)([\s|:\-\]/)]|$)/i.test(upper)) {
    return 'ADULT';
  }

  // 2. Explicit foreign country codes & labels (checked before brand names like Movistar/DAZN)
  if (
    /(^|[\s|:\-[/(])(UK|GB|GBR|UNITED KINGDOM|BRITAIN|ENGLAND|SCOTLAND|IRELAND|IE|SKY UK|BT SPORT|TNT UK|BBC|ITV)([\s|:\-\]/)]|$)/i.test(
      upper
    ) ||
    /\bEN\s+UK\b|\bMOVISTAR\s+UK\b/i.test(upper)
  ) {
    return 'UK';
  }
  if (
    /(^|[\s|:\-[/(])(US|USA|CA|CAN|CANADA|UNITED STATES|ENGLISH|ENG|EN)([\s|:\-\]/)]|$)/i.test(upper)
  ) {
    return 'US';
  }
  if (/(^|[\s|:\-[/(])(FR|FRA|FRANCE|FRENCH|FRANCAIS|FRANÇAIS|CANAL\+\s*FR)([\s|:\-\]/)]|$)/i.test(upper)) {
    return 'FR';
  }
  if (/(^|[\s|:\-[/(])(DE|GER|GERMANY|DEUTSCH|AT|AUSTRIA|CH|SWISS|SKY DE)([\s|:\-\]/)]|$)/i.test(upper)) {
    return 'DE';
  }
  if (/(^|[\s|:\-[/(])(IT|ITA|ITALY|ITALIA|ITALIANO|SKY IT)([\s|:\-\]/)]|$)/i.test(upper)) {
    return 'IT';
  }
  if (/(^|[\s|:\-[/(])(PT|POR|PORTUGAL|BR|BRA|BRAZIL|BRASIL|PORTUGUES)([\s|:\-\]/)]|$)/i.test(upper)) {
    return 'PT';
  }
  if (/(^|[\s|:\-[/(])(NL|NED|NETHERLANDS|HOLLAND|BE|BEL|BELGIUM|BELGIQUE)([\s|:\-\]/)]|$)/i.test(upper)) {
    return 'NL';
  }
  if (/(^|[\s|:\-[/(])(AR|ARA|ARAB|ARABIC|MENA|BEIN\s*AR|EGY|EGYPT|UAE|KSA|MA|MAROC|DZ|TN)([\s|:\-\]/)]|$)/i.test(upper)) {
    return 'AR';
  }
  if (/(^|[\s|:\-[/(])(TR|TUR|TURKEY|TURK|TÜRKIYE)([\s|:\-\]/)]|$)/i.test(upper)) {
    return 'TR';
  }
  if (/(^|[\s|:\-[/(])(PL|POL|POLAND|POLSKA)([\s|:\-\]/)]|$)/i.test(upper)) {
    return 'PL';
  }
  if (/(^|[\s|:\-[/(])(RO|ROU|ROMANIA|ROMANA)([\s|:\-\]/)]|$)/i.test(upper)) {
    return 'RO';
  }
  if (/(^|[\s|:\-[/(])(RU|RUS|RUSSIA|UKR|UA)([\s|:\-\]/)]|$)/i.test(upper)) {
    return 'RU';
  }
  if (/(^|[\s|:\-[/(])(GR|GRE|GREECE|GREEK)([\s|:\-\]/)]|$)/i.test(upper)) {
    return 'GR';
  }

  // 3. Latin America (distinguished from Spain)
  if (
    /(^|[\s|:\-[/(])(LAT|LATAM|LATINO|LATINOAMERICA|MX|MEX|MEXICO|MÉXICO|ARG|ARGENTINA|CO|COL|COLOMBIA|CL|CHL|CHILE|PE|PER|PERU|PERÚ|EC|ECUADOR|VE|VENEZUELA|UY|URUGUAY|PR|DOM|CR|PA|BO|PY|GT|HN|SV|NI|CU)([\s|:\-\]/)]|$)/i.test(
      upper
    )
  ) {
    return 'LATAM';
  }

  // 4. Spain (ES) & Spanish domestic bouquets
  if (
    /(^|[\s|:\-[/(])(ES|ESP|SPA|ESPAÑA|ESPANA|SPAIN|CASTELLANO|SPANISH|MOVISTAR|M\+|LALIGA|LA LIGA|TDT|AUTONOMICAS|AUTONÓMICAS|CATALUNYA|EUSKADI|GALICIA|ANDALUCIA|DAZN\s*ES)([\s|:\-\]/)]|$)/i.test(
      upper
    )
  ) {
    return 'ES';
  }

  // 5. Fallback to detected channel language tag
  if (fallbackLang) {
    const fl = fallbackLang.toUpperCase();
    if (fl === 'ES') return 'ES';
    if (fl === 'LATAM') return 'LATAM';
    if (fl === 'UK') return 'UK';
    if (fl === 'US' || fl === 'EN') return 'US';
    if (fl === 'FR' || fl === 'DE' || fl === 'IT' || fl === 'PT' || fl === 'AR' || fl === 'TR') return fl;
  }

  return 'Otros';
}

/**
 * Detects groups & language/country regions from an imported IPTV playlist so the
 * Post-Import Wizard & Channel Manager can let users keep only the groups/countries they want.
 */
export function detectIptvGroupsSummary(channels: LiveChannel[]): DetectedIptvGroup[] {
  const map = new Map<string, { count: number; langCounts: Map<string, number> }>();
  for (const ch of channels) {
    const entry = map.get(ch.group) || { count: 0, langCounts: new Map<string, number>() };
    entry.count += 1;
    if (ch.language) {
      entry.langCounts.set(ch.language, (entry.langCounts.get(ch.language) || 0) + 1);
    }
    map.set(ch.group, entry);
  }

  return Array.from(map.entries())
    .map(([name, info]) => {
      let topLang: string | undefined;
      let topCount = 0;
      for (const [lang, cnt] of info.langCounts.entries()) {
        if (cnt > topCount) {
          topLang = lang;
          topCount = cnt;
        }
      }
      return {
        name,
        channelCount: info.count,
        regionTag: detectGroupCountryTag(name, topLang),
      };
    })
    .sort((a, b) => b.channelCount - a.channelCount || a.name.localeCompare(b.name, 'es'));
}

export interface VirtualRange {
  startIndex: number;
  endIndex: number;
  paddingTop: number;
  paddingBottom: number;
  totalHeight: number;
}

/**
 * Pure windowing calculation used by virtualized EPG rows, channel lists, and media grids.
 */
export function computeVirtualRange(
  itemCount: number,
  itemHeight: number,
  scrollTop: number,
  viewportHeight: number,
  overscan = 5
): VirtualRange {
  if (itemCount <= 0 || itemHeight <= 0) {
    return { startIndex: 0, endIndex: 0, paddingTop: 0, paddingBottom: 0, totalHeight: 0 };
  }
  const totalHeight = itemCount * itemHeight;
  const safeScroll = Math.max(0, Math.min(scrollTop, totalHeight));
  const rawStart = Math.floor(safeScroll / itemHeight);
  const visibleCount = Math.ceil(Math.max(itemHeight, viewportHeight) / itemHeight);
  const startIndex = Math.max(0, rawStart - overscan);
  const endIndex = Math.min(itemCount, rawStart + visibleCount + overscan);
  const paddingTop = startIndex * itemHeight;
  const paddingBottom = Math.max(0, (itemCount - endIndex) * itemHeight);
  return { startIndex, endIndex, paddingTop, paddingBottom, totalHeight };
}

/**
 * Parses CSV or JSON bulk media imports for Catálogo Propio.
 */
export function parseCatalogImport(
  rawText: string,
  sourceId: string,
  sourceName: string
): MediaItem[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed);
    const list: Array<Record<string, unknown>> = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed.items)
        ? parsed.items
        : [parsed];
    return list
      .filter((entry: Record<string, unknown>) => Boolean(entry && entry.title && entry.url))
      .map((entry: Record<string, unknown>, idx: number): MediaItem => {
        const title = String(entry.title).trim();
        const kind = entry.kind === 'series' ? 'series' : 'movie';
        const palette = pickPaletteForTitle(title);
        const url = String(entry.url).trim();
        const quality = detectQualityFromText(String(entry.quality || title));
        return {
          id: `cat-${sourceId}-${idx}-${Date.now()}`,
          kind,
          title,
          year: Number(entry.year) || new Date().getFullYear(),
          durationMinutes: Number(entry.durationMinutes) || (kind === 'series' ? 45 : 105),
          rating: Number(entry.rating) || 8.0,
          popularity: 78,
          genres: Array.isArray(entry.genres)
            ? entry.genres.map(String)
            : String(entry.genres || 'Personal').split(/[;,|]/).map((g) => g.trim()).filter(Boolean),
          synopsis: String(entry.synopsis || `Contenido importado en ${sourceName}.`),
          cast: Array.isArray(entry.cast) ? entry.cast.map(String) : [],
          ageRating: entry.isKidsFriendly ? 'TP' : '+12',
          isKidsFriendly: Boolean(entry.isKidsFriendly),
          poster: entry.poster ? String(entry.poster) : undefined,
          backdrop: entry.backdrop ? String(entry.backdrop) : undefined,
          ambientColor: palette.accent,
          artworkPalette: palette,
          addedAt: Date.now() - idx * 500,
          sources: [
            {
              id: `cat-src-${sourceId}-${idx}`,
              sourceId,
              sourceType: 'catalog',
              serverName: sourceName,
              url,
              format: detectStreamFormat(url),
              quality,
              language: 'ES',
            },
          ],
        };
      });
  }

  // CSV format: title,kind,year,genre,quality,url,poster,synopsis
  const rows = trimmed.split(/\r?\n/).filter((r) => r.trim().length > 0);
  if (rows.length === 0) return [];
  const startIndex = rows[0].toLowerCase().includes('title') || rows[0].toLowerCase().includes('título') ? 1 : 0;
  const items: MediaItem[] = [];

  for (let i = startIndex; i < rows.length; i++) {
    const cols = rows[i].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
    const [title, rawKind, rawYear, rawGenre, rawQuality, url, poster, synopsis] = cols;
    if (!title || !url) continue;
    const kind = rawKind?.toLowerCase() === 'series' ? 'series' : 'movie';
    const palette = pickPaletteForTitle(title);
    items.push({
      id: `csv-${sourceId}-${i}-${Date.now()}`,
      kind,
      title,
      year: Number(rawYear) || new Date().getFullYear(),
      durationMinutes: kind === 'series' ? 45 : 108,
      rating: 7.9,
      popularity: 75,
      genres: rawGenre ? rawGenre.split('|').map((g) => g.trim()) : ['Personal'],
      synopsis: synopsis || `Importado vía CSV desde ${sourceName}.`,
      cast: [],
      ageRating: '+12',
      isKidsFriendly: /infantil|familia|animaci/i.test(rawGenre || ''),
      poster: poster || undefined,
      backdrop: poster || undefined,
      ambientColor: palette.accent,
      artworkPalette: palette,
      addedAt: Date.now() - i * 500,
      sources: [
        {
          id: `csv-src-${sourceId}-${i}`,
          sourceId,
          sourceType: 'catalog',
          serverName: sourceName,
          url,
          format: detectStreamFormat(url),
          quality: detectQualityFromText(rawQuality || title),
          language: 'ES',
        },
      ],
    });
  }

  return items;
}

export interface LibraryFilters {
  sourceType: 'all' | SourceType;
  genre: string;
  year: string;
  quality: 'all' | '4K' | 'HD';
  status: 'all' | 'unwatched' | 'watched' | 'in_progress';
  collectionId: string;
  search: string;
  sortBy: LibrarySortBy;
  isKidsProfile: boolean;
}

export function filterAndSortMedia(
  items: MediaItem[],
  filters: LibraryFilters,
  watchedMediaIds: string[],
  progress: Record<string, WatchProgress>,
  collectionMediaIds?: string[]
): MediaItem[] {
  const watchedSet = new Set(watchedMediaIds);
  const collectionSet = collectionMediaIds ? new Set(collectionMediaIds) : null;
  const searchLower = filters.search.trim().toLowerCase();

  const filtered = items.filter((item) => {
    if (filters.isKidsProfile && !item.isKidsFriendly) return false;
    if (filters.sourceType !== 'all' && !item.sources.some((s) => s.sourceType === filters.sourceType)) {
      return false;
    }
    if (filters.genre !== 'all' && !item.genres.includes(filters.genre)) {
      return false;
    }
    if (filters.year !== 'all' && String(item.year) !== filters.year) {
      return false;
    }
    if (filters.quality === '4K' && !item.sources.some((s) => s.quality === '4K' || s.quality === '4K HDR')) {
      return false;
    }
    if (filters.quality === 'HD' && !item.sources.some((s) => s.quality === '1080p' || s.quality === '720p')) {
      return false;
    }
    if (collectionSet && !collectionSet.has(item.id)) {
      return false;
    }

    const prog = progress[item.id];
    const inProgress = Boolean(prog && !prog.completed && prog.currentTimeSec > 10);
    const isWatched = watchedSet.has(item.id) || Boolean(prog?.completed);

    if (filters.status === 'watched' && !isWatched) return false;
    if (filters.status === 'unwatched' && (isWatched || inProgress)) return false;
    if (filters.status === 'in_progress' && !inProgress) return false;

    if (searchLower) {
      const hay = `${item.title} ${item.synopsis} ${item.genres.join(' ')} ${item.cast.join(' ')}`.toLowerCase();
      if (!hay.includes(searchLower)) return false;
    }

    return true;
  });

  return [...filtered].sort((a, b) => {
    switch (filters.sortBy) {
      case 'title_asc':
        return a.title.localeCompare(b.title, 'es');
      case 'title_desc':
        return b.title.localeCompare(a.title, 'es');
      case 'year_desc':
        return b.year - a.year || b.rating - a.rating;
      case 'rating_desc':
        return b.rating - a.rating || b.popularity - a.popularity;
      case 'duration_desc':
        return b.durationMinutes - a.durationMinutes;
      case 'popularity':
        return b.popularity - a.popularity;
      case 'added':
      default:
        return b.addedAt - a.addedAt;
    }
  });
}

export interface ResolvedChannel extends LiveChannel {
  effectiveName: string;
  effectiveNumber: number;
  effectiveGroup: string;
  isHidden: boolean;
  watchCount: number;
  lastWatchedAt: number;
}

/**
 * Applies TiviMate-style channel & group customizations: renaming, renumbering,
 * manual ordering, auto-sorting, hiding channels/groups, and duplicate removal.
 */
export function resolveLiveChannels(
  channels: LiveChannel[],
  options: {
    channelOrder: string[];
    channelCustomizations: Record<string, ChannelCustomization>;
    groupCustomizations: Record<string, GroupCustomization>;
    sortMode: ChannelSortMode;
    hideDuplicates: boolean;
    includeHidden?: boolean;
    isKidsProfile?: boolean;
  }
): ResolvedChannel[] {
  const orderIndex = new Map(options.channelOrder.map((id, i) => [id, i]));

  let resolved: ResolvedChannel[] = channels
    .filter((ch) => (options.isKidsProfile ? ch.isKidsFriendly : true))
    .map((ch) => {
      const custom = options.channelCustomizations[ch.id] || {};
      const effectiveGroup = custom.customGroup || ch.group;
      const groupCustom = options.groupCustomizations[effectiveGroup] || {};
      return {
        ...ch,
        effectiveName: custom.customName || ch.name,
        effectiveNumber: custom.customNumber ?? ch.number,
        effectiveGroup: groupCustom.customName || effectiveGroup,
        isHidden: Boolean(custom.hidden || groupCustom.hidden),
        watchCount: custom.watchCount ?? 0,
        lastWatchedAt: custom.lastWatchedAt ?? 0,
      };
    });

  if (!options.includeHidden) {
    resolved = resolved.filter((ch) => !ch.isHidden);
  }

  if (options.hideDuplicates) {
    const seen = new Set<string>();
    resolved = resolved.filter((ch) => {
      const key = normalizeMediaKey(ch.effectiveName);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  resolved.sort((a, b) => {
    switch (options.sortMode) {
      case 'alpha_asc':
        return a.effectiveName.localeCompare(b.effectiveName, 'es');
      case 'alpha_desc':
        return b.effectiveName.localeCompare(a.effectiveName, 'es');
      case 'number':
        return a.effectiveNumber - b.effectiveNumber;
      case 'most_watched':
        return b.watchCount - a.watchCount || a.effectiveNumber - b.effectiveNumber;
      case 'recent':
        return b.lastWatchedAt - a.lastWatchedAt || a.effectiveNumber - b.effectiveNumber;
      case 'default':
      default: {
        const idxA = orderIndex.has(a.id) ? orderIndex.get(a.id)! : Number.MAX_SAFE_INTEGER;
        const idxB = orderIndex.has(b.id) ? orderIndex.get(b.id)! : Number.MAX_SAFE_INTEGER;
        if (idxA !== idxB) return idxA - idxB;
        return a.effectiveNumber - b.effectiveNumber;
      }
    }
  });

  return resolved;
}

export function reorderList<T>(list: T[], fromIndex: number, toIndex: number): T[] {
  if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= list.length || toIndex >= list.length) {
    return list;
  }
  const next = [...list];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export function validateBackupPayload(jsonText: string): { ok: true; data: PersistedState } | { ok: false; error: string } {
  try {
    const parsed = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== 'object') {
      return { ok: false, error: 'El archivo JSON no contiene un objeto de configuración válido.' };
    }
    if (!parsed.settings || !Array.isArray(parsed.profiles) || !Array.isArray(parsed.sources)) {
      return { ok: false, error: 'Faltan secciones obligatorias (settings, profiles o sources) en la copia de seguridad.' };
    }
    return { ok: true, data: parsed as PersistedState };
  } catch {
    return { ok: false, error: 'No se pudo leer el archivo JSON. Verifica que el formato sea correcto.' };
  }
}

export function formatDurationMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export function formatClockTime(epochMs: number): string {
  const d = new Date(epochMs);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatVideoSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export interface ContentGroupInfo {
  key: string;
  name: string;
  hidden: boolean;
  count: number;
  regionTag: string;
}

/**
 * Returns the IPTV category/group name for an imported movie or series.
 * Falls back cleanly to `genres[0]` for items already cached in IndexedDB prior to `iptvGroup`.
 * Returns `undefined` for non-IPTV items (Discover/TMDB/Plex/Stremio) so they are never hidden by IPTV filters.
 */
export function getMediaItemIptvGroup(item: MediaItem): string | undefined {
  if (item.iptvGroup && item.iptvGroup.trim()) {
    return item.iptvGroup.trim();
  }
  const hasIptvSource = item.sources.some((s) => s.sourceType === 'iptv');
  if (!hasIptvSource) return undefined;
  const firstGenre = item.genres?.[0]?.trim();
  return firstGenre || (item.kind === 'series' ? 'IPTV Series' : 'IPTV Películas');
}

/**
 * Builds the country-tagged list of IPTV Movie or Series groups for Settings filtering.
 */
export function summarizeMediaIptvGroups(
  items: MediaItem[],
  kind: 'movie' | 'series',
  hiddenGroupKeys: ReadonlySet<string>
): ContentGroupInfo[] {
  const counts = new Map<string, number>();
  const sampleLang = new Map<string, string | undefined>();

  for (const item of items) {
    if (item.kind !== kind) continue;
    const group = getMediaItemIptvGroup(item);
    if (!group) continue;
    counts.set(group, (counts.get(group) || 0) + 1);
    if (!sampleLang.has(group) && item.language) {
      sampleLang.set(group, item.language);
    }
  }

  return Array.from(counts.entries())
    .map(([key, count]) => ({
      key,
      name: key,
      hidden: hiddenGroupKeys.has(key),
      count,
      regionTag: detectGroupCountryTag(key, sampleLang.get(key)),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'es'));
}

export type TvGroupIconKind =
  | 'sports'
  | 'movies'
  | 'series'
  | 'kids'
  | 'news'
  | 'docs'
  | 'music'
  | 'tdt'
  | 'movistar'
  | 'adult'
  | 'general';

/**
 * Maps any IPTV TV group name to a crisp Movistar Plus+ visual category icon kind.
 */
export function getTvGroupCategoryKind(groupName: string): TvGroupIconKind {
  const g = (groupName || '').toLowerCase();
  if (/(xxx|adult|adulto|porn|\+18|18\+)/i.test(g)) return 'adult';
  if (/(deport|sport|f[uú]tbol|futbol|laliga|la liga|champions|dazn|motor|f1|nba|tennis|tenis|golf|box|ufc|be[ií]n|eurosport)/i.test(g)) {
    return 'sports';
  }
  if (/(cine|pel[ií]cula|movie|estreno|taquilla|film|cinema|acci[oó]n|comedia|drama|terror|vod)/i.test(g)) {
    return 'movies';
  }
  if (/(serie|novela|ficci[oó]n|hbo|netflix|amazon|prime|apple|disney\+|skyshowtime|axn|fox|warner|syfy|calle 13)/i.test(g)) {
    return 'series';
  }
  if (/(infantil|kids|ni[ñn]os|dibujo|cartoon|disney|boing|clan|nick|baby|junior|familia)/i.test(g)) {
    return 'kids';
  }
  if (/(notic|news|info|24h|actualidad|econom|cnn|bbc|euronews)/i.test(g)) {
    return 'news';
  }
  if (/(documental|docu|natura|historia|history|discovery|national|nat geo|ciencia|viaj|odisea|caza|pesca|cocina)/i.test(g)) {
    return 'docs';
  }
  if (/(m[uú]sic|music|concierto|radio|mtv|vh1|hits|opera|cl[aá]sica)/i.test(g)) {
    return 'music';
  }
  if (/(tdt|auton[oó]m|regional|general|espa[ñn]a|spain|nacional|abierto)/i.test(g)) {
    return 'tdt';
  }
  if (/(movistar|m\+|plus\+|vamos|cero|#0)/i.test(g)) {
    return 'movistar';
  }
  return 'general';
}

