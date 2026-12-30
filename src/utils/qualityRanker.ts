import type { SourceType, StreamSource, VideoQuality } from '../types/media';

export const DEFAULT_SOURCE_PRIORITY: SourceType[] = ['plex', 'stremio', 'iptv', 'catalog'];

export interface DetailedQualityInfo {
  quality: VideoQuality;
  score: number;
  label: string;
  compactLabel: string;
  isLowQuality: boolean;
  codec?: string;
  language?: string;
  fileSize?: string;
}

const QUALITY_SCORE_MAP: Record<VideoQuality, number> = {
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

export function getQualityScore(quality: VideoQuality | undefined): number {
  if (!quality) return 20;
  return QUALITY_SCORE_MAP[quality] ?? 20;
}

export function isLowQualityStream(source: Pick<StreamSource, 'quality' | 'isLowQuality'>): boolean {
  return Boolean(source.isLowQuality) || source.quality === 'CAM/TS' || getQualityScore(source.quality) <= 10;
}

/**
 * Parses technical metadata (resolution, Dolby Vision / HDR10+, CAM/TS, codec, language, size)
 * from IPTV labels, Plex stream profiles, or Stremio stream descriptions.
 */
export function detectDetailedQuality(rawText: string): DetailedQualityInfo {
  const text = rawText || '';

  // Codec extraction
  let codec: string | undefined;
  if (/\bREMUX\b/i.test(text)) codec = 'REMUX';
  else if (/\b(HEVC|H\.?265|X265)\b/i.test(text)) codec = 'HEVC';
  else if (/\bAV1\b/i.test(text)) codec = 'AV1';
  else if (/\b(H\.?264|X264|AVC)\b/i.test(text)) codec = 'H.264';

  // File size extraction (e.g. 14.5 GB, 850 MB, 4,2GB)
  const sizeMatch = text.match(/\b(\d{1,3}(?:[.,]\d{1,2})?)\s*(GB|GiB|MB|MiB)\b/i);
  const fileSize = sizeMatch
    ? `${sizeMatch[1].replace(',', '.')} ${sizeMatch[2].toUpperCase().replace('GIB', 'GB').replace('MIB', 'MB')}`
    : undefined;

  // Language extraction
  let language: string | undefined;
  if (/\b(CASTELLANO|ESP(?:AÑOL)?|ES-ES|SPAIN)\b|🇪🇸/i.test(text)) {
    language = 'Castellano';
  } else if (/\b(LATINO|LAT|ES-MX|ES-419)\b|🇲🇽/i.test(text)) {
    language = 'Latino';
  } else if (/\b(MULTI|DUAL)\b/i.test(text)) {
    language = 'Multi';
  } else if (/\b(VOSE|SUB\s*ES)\b/i.test(text)) {
    language = 'VOSE';
  } else if (/\b(ENG|ENGLISH|EN)\b|🇬🇧|🇺🇸/i.test(text)) {
    language = 'Inglés';
  }

  // 1. Low quality releases (CAM / TS / HDTS / Screener) ALWAYS override resolution claims -> score 10
  if (/\b(HD-?CAM|CAMRIP|CAM|HD-?TS|TELESYNC|TELECINE|TS|TC|SCREENER|DVDSCR|BDSCR|SCR|WORKPRINT|R5)\b/i.test(text)) {
    return {
      quality: 'CAM/TS',
      score: 10,
      label: 'CAM / TS',
      compactLabel: 'CAM',
      isLowQuality: true,
      codec,
      language,
      fileSize,
    };
  }

  const has4k = /\b(4K|2160P|UHD|ULTRA\s*HD)\b/i.test(text);
  const hasDvOrHdr10Plus = /\b(DOLBY\s*VISION|DOVI|DV|HDR10\+|HDR10PLUS)\b/i.test(text);
  const hasHdr = hasDvOrHdr10Plus || /\b(HDR10|HDR)\b/i.test(text);
  const has1080 = /\b(1080P|1080I|FHD|FULL\s*HD)\b/i.test(text);
  const has720 = /\b(720P|HDTV|HD\s*READY|\bHD\b)\b/i.test(text);
  const hasSd = /\b(480P|576P|360P|DVDRIP|SD)\b/i.test(text);

  if (has4k && hasDvOrHdr10Plus) {
    return {
      quality: '4K DV/HDR10+',
      score: 100,
      label: '4K DV / HDR10+',
      compactLabel: '4K DV',
      isLowQuality: false,
      codec,
      language,
      fileSize,
    };
  }

  if (has4k && hasHdr) {
    return {
      quality: '4K HDR',
      score: 100,
      label: '4K HDR',
      compactLabel: '4K HDR',
      isLowQuality: false,
      codec,
      language,
      fileSize,
    };
  }

  if (has4k) {
    return {
      quality: '4K',
      score: 90,
      label: '4K UHD',
      compactLabel: '4K',
      isLowQuality: false,
      codec,
      language,
      fileSize,
    };
  }

  if (has1080 && hasHdr) {
    return {
      quality: '1080p HDR',
      score: 80,
      label: '1080p HDR',
      compactLabel: 'FHD HDR',
      isLowQuality: false,
      codec,
      language,
      fileSize,
    };
  }

  if (has1080) {
    return {
      quality: '1080p',
      score: 70,
      label: '1080p FHD',
      compactLabel: 'FHD',
      isLowQuality: false,
      codec,
      language,
      fileSize,
    };
  }

  if (has720) {
    return {
      quality: '720p',
      score: 50,
      label: '720p HD',
      compactLabel: 'HD',
      isLowQuality: false,
      codec,
      language,
      fileSize,
    };
  }

  if (hasSd) {
    return {
      quality: 'SD',
      score: 30,
      label: 'SD 480p',
      compactLabel: 'SD',
      isLowQuality: false,
      codec,
      language,
      fileSize,
    };
  }

  return {
    quality: 'Desconocida',
    score: 20,
    label: 'Calidad desconocida',
    compactLabel: 'VOD',
    isLowQuality: false,
    codec,
    language,
    fileSize,
  };
}

/**
 * Ranks sources strictly by:
 * 1) Highest quality score FIRST (100 -> 90 -> 80 -> 70 -> 50 -> 30 -> 20 -> 10)
 * 2) Exact quality tie-breaker using user's configurable source priority (default: Plex -> Stremio -> IPTV -> Catalog)
 * 3) Higher bitrate if known
 */
export function rankSourcesQualityFirst(
  sources: StreamSource[],
  sourcePriority: SourceType[] = DEFAULT_SOURCE_PRIORITY
): StreamSource[] {
  const priorityList = sourcePriority.length > 0 ? sourcePriority : DEFAULT_SOURCE_PRIORITY;

  const getPrioIndex = (type: SourceType) => {
    const idx = priorityList.indexOf(type);
    return idx === -1 ? 99 : idx;
  };

  return [...sources]
    .map((src) => {
      const score = src.qualityScore ?? getQualityScore(src.quality);
      const lowQ = isLowQualityStream(src);
      return {
        ...src,
        qualityScore: score,
        isLowQuality: lowQ,
      };
    })
    .sort((a, b) => {
      // Direct playable streams always come before P2P / external Stremio torrent streams
      const p2pDiff = Number(Boolean(a.isP2p)) - Number(Boolean(b.isP2p));
      if (p2pDiff !== 0) return p2pDiff;

      const scoreDiff = (b.qualityScore ?? getQualityScore(b.quality)) - (a.qualityScore ?? getQualityScore(a.quality));
      if (scoreDiff !== 0) return scoreDiff;

      const prioDiff = getPrioIndex(a.sourceType) - getPrioIndex(b.sourceType);
      if (prioDiff !== 0) return prioDiff;

      return (b.bitrateMbps || 0) - (a.bitrateMbps || 0);
    });
}

/**
 * Separates directly playable HTTP/HLS/MP4 sources from P2P/Torrent sources (infoHash without direct URL)
 * so the built-in HTML5/HLS player never attempts to play a magnet or raw torrent hash.
 */
export function splitPlayableAndP2pSources(sources: StreamSource[]): {
  playable: StreamSource[];
  p2p: StreamSource[];
} {
  const playable: StreamSource[] = [];
  const p2p: StreamSource[] = [];
  for (const src of sources) {
    if (src.isP2p || (!src.url && src.infoHash)) {
      p2p.push(src);
    } else if (src.url && /^https?:\/\//i.test(src.url)) {
      playable.push(src);
    }
  }
  return { playable, p2p };
}

export interface StremioRawStream {
  name?: string;
  title?: string;
  description?: string;
  url?: string;
  infoHash?: string;
  fileIdx?: number;
  sources?: string[];
  externalUrl?: string;
  behaviorHints?: {
    filename?: string;
    videoSize?: number;
  };
}

export interface StremioStreamContext {
  kind?: 'movie' | 'series';
  imdbId?: string;
}

const VALID_INFOHASH_RE = /^(?:[a-f0-9]{40}|[a-z2-7]{32})$/i;

/**
 * Parses a Stremio addon stream object using regex to extract quality, HDR/DV,
 * language, codec, file size, and CAM/TS flags.
 * - Direct HTTP/HTTPS/HLS `url` streams become directly playable (`isP2p: false`).
 * - Torrent `infoHash` streams (without direct `url`) are preserved cleanly as `isP2p: true`
 *   with safe `magnet:` and `stremio://detail/...` deep links so the UI never passes them to `<video>`.
 */
export function parseStremioStreamMetadata(
  stream: StremioRawStream,
  addonName: string,
  sourceId: string,
  index: number,
  context?: StremioStreamContext
): StreamSource | null {
  const rawUrl = stream.url?.trim();
  const hasDirectUrl = Boolean(rawUrl && /^https?:\/\//i.test(rawUrl));
  const rawHash = stream.infoHash?.trim();
  const hasValidHash = Boolean(rawHash && VALID_INFOHASH_RE.test(rawHash));

  if (!hasDirectUrl && !hasValidHash) {
    return null;
  }

  const combinedMeta = [
    stream.name || '',
    stream.title || '',
    stream.description || '',
    stream.behaviorHints?.filename || '',
  ].join(' ');

  const detected = detectDetailedQuality(combinedMeta);

  // Fallback file size from behaviorHints.videoSize (bytes)
  let fileSize = detected.fileSize;
  if (!fileSize && typeof stream.behaviorHints?.videoSize === 'number' && stream.behaviorHints.videoSize > 0) {
    const bytes = stream.behaviorHints.videoSize;
    if (bytes >= 1024 ** 3) {
      fileSize = `${(bytes / 1024 ** 3).toFixed(1)} GB`;
    } else {
      fileSize = `${Math.round(bytes / 1024 ** 2)} MB`;
    }
  }

  const cleanAddon = (stream.name?.split('\n')[0]?.trim() || addonName || 'Stremio').slice(0, 42);
  const rawTitleLine = (stream.title || stream.description || stream.behaviorHints?.filename || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(' · ')
    .slice(0, 140);

  if (hasDirectUrl && rawUrl) {
    const format: 'hls' | 'mp4' = /\.m3u8(\?|$)/i.test(rawUrl) ? 'hls' : 'mp4';

    return {
      id: `stremio-stream-${sourceId}-${index}-${rawUrl.slice(-12)}`,
      sourceId,
      sourceType: 'stremio',
      serverName: addonName || cleanAddon,
      addonName: cleanAddon,
      streamTitle: rawTitleLine || undefined,
      url: rawUrl,
      format,
      quality: detected.quality,
      qualityScore: detected.score,
      qualityLabel: detected.label,
      isLowQuality: detected.isLowQuality,
      language: detected.language,
      codec: detected.codec,
      fileSize,
      isP2p: false,
    };
  }

  // P2P / Torrent stream (infoHash without direct playable HTTP/HTTPS URL)
  const cleanHash = rawHash!.toLowerCase();
  const dn = encodeURIComponent(rawTitleLine || cleanAddon || 'OmniStream');
  const trackers = Array.isArray(stream.sources)
    ? stream.sources
        .filter((s) => typeof s === 'string' && s.startsWith('tracker:'))
        .slice(0, 4)
        .map((s) => `&tr=${encodeURIComponent(s.replace(/^tracker:/, ''))}`)
        .join('')
    : '';
  const magnetUrl = `magnet:?xt=urn:btih:${cleanHash}&dn=${dn}${trackers}`;
  const stremioType = context?.kind === 'series' ? 'series' : 'movie';
  const cleanImdb = context?.imdbId?.match(/tt\d{5,}/i)?.[0]?.toLowerCase();
  const stremioDeepLink = cleanImdb ? `stremio://detail/${stremioType}/${cleanImdb}` : magnetUrl;

  return {
    id: `stremio-p2p-${sourceId}-${index}-${cleanHash.slice(0, 12)}`,
    sourceId,
    sourceType: 'stremio',
    serverName: addonName || cleanAddon,
    addonName: cleanAddon,
    streamTitle: rawTitleLine || undefined,
    url: '',
    format: 'mp4',
    quality: detected.quality,
    qualityScore: detected.score,
    qualityLabel: detected.label,
    isLowQuality: detected.isLowQuality,
    language: detected.language,
    codec: detected.codec,
    fileSize,
    isP2p: true,
    infoHash: cleanHash,
    fileIdx: typeof stream.fileIdx === 'number' ? stream.fileIdx : undefined,
    magnetUrl,
    stremioDeepLink,
  };
}

export function getSourceOriginShortName(type: SourceType): string {
  switch (type) {
    case 'plex':
      return 'Plex';
    case 'stremio':
      return 'Stremio';
    case 'iptv':
      return 'IPTV';
    case 'catalog':
      return 'Catálogo';
  }
}

export function getCompactQualityBadge(quality: VideoQuality): string {
  switch (quality) {
    case '4K DV/HDR10+':
      return '4K DV';
    case '4K HDR':
      return '4K HDR';
    case '4K':
      return '4K';
    case '1080p HDR':
      return '1080p HDR';
    case '1080p':
      return 'FHD';
    case '720p':
      return 'HD';
    case 'SD':
      return 'SD';
    case 'CAM/TS':
      return 'CAM';
    default:
      return 'VOD';
  }
}

export function formatSourceCornerBadge(source: StreamSource): string {
  const origin = getSourceOriginShortName(source.sourceType);
  const q = getCompactQualityBadge(source.quality);
  return `${origin} · ${q}`;
}

const ES_LONG_DATE_FMT = new Intl.DateTimeFormat('es-ES', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

const ES_SHORT_MONTH_FMT = new Intl.DateTimeFormat('es-ES', {
  month: 'short',
  timeZone: 'UTC',
});

function formatShortMonthEs(dateObj: Date): string {
  const raw = ES_SHORT_MONTH_FMT.format(dateObj).replace(/\.$/, '').trim();
  if (!raw) return '';
  return raw.charAt(0).toUpperCase() + raw.slice(1, 3).toLowerCase();
}

export interface ReleaseStateInfo {
  isUpcoming: boolean;
  daysUntil: number;
  countdownPill: string;
  countdownBanner: string;
  formattedDateEs: string;
  shortDateEs: string;
}

/**
 * Computes exact upcoming / released state and Spanish countdown labels from an ISO release date,
 * formatting dates with Intl.DateTimeFormat('es-ES').
 */
export function getReleaseState(releaseDate?: string, nowMs: number = Date.now()): ReleaseStateInfo {
  if (!releaseDate) {
    return {
      isUpcoming: false,
      daysUntil: -1,
      countdownPill: '',
      countdownBanner: '',
      formattedDateEs: '',
      shortDateEs: '',
    };
  }

  const match = releaseDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) {
    return {
      isUpcoming: false,
      daysUntil: -1,
      countdownPill: '',
      countdownBanner: '',
      formattedDateEs: '',
      shortDateEs: '',
    };
  }

  const year = parseInt(match[1], 10);
  const monthIdx = parseInt(match[2], 10) - 1;
  const day = parseInt(match[3], 10);

  if (monthIdx < 0 || monthIdx > 11 || day < 1 || day > 31) {
    return {
      isUpcoming: false,
      daysUntil: -1,
      countdownPill: '',
      countdownBanner: '',
      formattedDateEs: '',
      shortDateEs: '',
    };
  }

  const nowDate = new Date(nowMs);
  const todayUtc = Date.UTC(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
  const releaseUtc = Date.UTC(year, monthIdx, day);
  const releaseDateObj = new Date(releaseUtc);
  const daysUntil = Math.round((releaseUtc - todayUtc) / 86_400_000);

  const formattedDateEs = ES_LONG_DATE_FMT.format(releaseDateObj);
  const shortMonth = formatShortMonthEs(releaseDateObj);
  const shortDateEs =
    year !== nowDate.getFullYear()
      ? `${day} ${shortMonth} ${year}`
      : `${day} ${shortMonth}`;

  if (daysUntil <= 0) {
    return {
      isUpcoming: false,
      daysUntil,
      countdownPill: daysUntil === 0 ? 'Estreno hoy' : '',
      countdownBanner: daysUntil === 0 ? 'Estreno hoy' : '',
      formattedDateEs,
      shortDateEs,
    };
  }

  let countdownPill: string;
  let countdownBanner: string;

  if (daysUntil === 1) {
    countdownPill = 'Mañana';
    countdownBanner = 'Estreno mañana';
  } else if (daysUntil < 14) {
    countdownPill = `En ${daysUntil} días`;
    countdownBanner = `Próximo estreno · Faltan ${daysUntil} días`;
  } else if (daysUntil <= 45) {
    const weeks = Math.round(daysUntil / 7);
    countdownPill = weeks === 1 ? 'En 1 semana' : `En ${weeks} semanas`;
    countdownBanner = `Próximo estreno · Faltan ${daysUntil} días`;
  } else {
    countdownPill = shortDateEs;
    countdownBanner = `Próximo estreno · Faltan ${daysUntil} días`;
  }

  return {
    isUpcoming: true,
    daysUntil,
    countdownPill,
    countdownBanner,
    formattedDateEs,
    shortDateEs,
  };
}
