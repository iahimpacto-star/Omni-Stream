import type {
  ChannelAlternativeVersion,
  Episode,
  LiveChannel,
  ManualMatchOverride,
  MediaEditionGroup,
  MediaEditionType,
  MediaItem,
  StreamSource,
} from '../types/media';
import { getQualityScore } from '../utils/qualityRanker';
import { rankSourcesStrictHierarchy, type PlaybackDecisionContext } from './playbackDecisionEngine';

/**
 * 7-Level Media Matching Engine
 * 1. External IDs (tmdbId, imdbId, tvdbId scoped by kind; contradiction guard)
 * 2. Advanced title normalization (strip standalone technical tags only; Roman/Arabic; safe years; editions)
 * 3. Alternative titles & translations (local bilingual index + originalTitle + alternativeTitles)
 * 4. Bounded fuzzy matching (Levenshtein + Jaro-Winkler + token Jaccard within candidate buckets)
 * 5. Metadata verification (year anti-remake guard, sequel guard, regional variant guard, runtime, director/cast)
 * 6. Poster fingerprint evidence (supplementary only; NEVER merges solely by poster)
 * 7. Persistent manual corrections ("Corregir identificación": relink, merge, split, custom poster)
 */

export interface NormalizedTitleInfo {
  canonicalKey: string;
  displayTitle: string;
  extractedYear?: number;
  edition: MediaEditionType;
  editionLabel: string;
  sequelNumber?: number;
  regionTag?: 'uk' | 'us' | 'es';
  tokens: string[];
}

export interface MatchEvaluation {
  matched: boolean;
  confidence: number; // 0..100
  level: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
  autoMerge: boolean;
  needsVerification: boolean;
  reason: string;
}

const EDITION_LABELS: Record<MediaEditionType, string> = {
  theatrical: 'Versión estándar',
  extended: 'Versión extendida',
  directors_cut: 'Montaje del director',
  unrated: 'Sin censura',
  remastered: 'Remasterizada',
  special: 'Edición especial',
  unknown: 'Versión estándar',
};

// Local bilingual alternative-title index (ES <-> EN) for fast zero-network cross-language unification
const LOCAL_ALT_TITLES_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['el caballero oscuro', 'the dark knight'],
  ['el padrino', 'the godfather'],
  ['origen', 'inception'],
  ['la guerra de las galaxias', 'star wars'],
  ['el senor de los anillos la comunidad del anillo', 'the lord of the rings the fellowship of the ring'],
  ['el senor de los anillos las dos torres', 'the lord of the rings the two towers'],
  ['el senor de los anillos el retorno del rey', 'the lord of the rings the return of the king'],
  ['regreso al futuro', 'back to the future'],
  ['parque jurasico', 'jurassic park'],
  ['tiburon', 'jaws'],
  ['la jungla de cristal', 'die hard'],
  ['cadena perpetua', 'the shawshank redemption'],
  ['la lista de schindler', 'schindlers list'],
  ['club de la lucha', 'fight club'],
  ['el club de la lucha', 'fight club'],
  ['sonrisas y lagrimas', 'the sound of music'],
  ['los vengadores', 'the avengers'],
  ['la casa de papel', 'money heist'],
  ['juego de tronos', 'game of thrones'],
  ['los simpson', 'the simpsons'],
  ['los soprano', 'the sopranos'],
  ['como conoci a vuestra madre', 'how i met your mother'],
  ['el juego del calamar', 'squid game'],
  ['pesadilla antes de navidad', 'the nightmare before christmas'],
  ['buscando a nemo', 'finding nemo'],
  ['del reves', 'inside out'],
  ['el rey leon', 'the lion king'],
  ['la bella y la bestia', 'beauty and the beast'],
  ['dune parte dos', 'dune part two'],
  ['dune parte 2', 'dune part 2'],
  ['gladiator 2', 'gladiator ii'],
  ['spider man sin camino a casa', 'spider man no way home'],
  ['harry potter y la piedra filosofal', 'harry potter and the philosophers stone'],
  ['harry potter y la piedra filosofal', 'harry potter and the sorcerers stone'],
  ['harry potter y la camara secreta', 'harry potter and the chamber of secrets'],
  ['harry potter y el prisionero de azkaban', 'harry potter and the prisoner of azkaban'],
  ['harry potter y el caliz de fuego', 'harry potter and the goblet of fire'],
  ['harry potter y la orden del fenix', 'harry potter and the order of the phoenix'],
  ['harry potter y el misterio del principe', 'harry potter and the half blood prince'],
  ['harry potter y las reliquias de la muerte parte 1', 'harry potter and the deathly hallows part 1'],
  ['harry potter y las reliquias de la muerte parte 2', 'harry potter and the deathly hallows part 2'],
];

const ALT_TITLE_LOOKUP = (() => {
  const map = new Map<string, Set<string>>();
  for (const [a, b] of LOCAL_ALT_TITLES_PAIRS) {
    if (!map.has(a)) map.set(a, new Set());
    if (!map.has(b)) map.set(b, new Set());
    map.get(a)!.add(b);
    map.get(b)!.add(a);
  }
  return map;
})();

const STANDALONE_TECH_TOKENS = new Set([
  '4k', 'uhd', '2160p', 'fhd', '1080p', '1080i', '720p', '480p', '576p', 'hd', 'sd',
  'hevc', 'h265', 'h264', 'x265', 'x264', 'av1', 'avc', 'mpeg2', 'mpeg4',
  'hdr', 'hdr10', 'hdr10plus', 'dovi', 'dv', 'remux', 'bluray', 'bdrip', 'brrip',
  'webdl', 'webrip', 'hdtv', 'dvdrip', 'cam', 'camrip', 'ts', 'hdts', 'telesync',
  'screener', 'dvdscr', 'vod', 'raw', 'vip', '50fps', '60fps', '10bit', '8bit',
  'aac', 'ac3', 'eac3', 'dts', 'dtshd', 'atmos', 'truehd', 'ddp5', 'dd5',
  'multi', 'dual', 'vose', 'cast', 'castellano', 'lat', 'latam', 'latino',
  'es', 'esp', 'spa', 'eses', 'esmx', 'es419', 'en', 'eng', 'fr', 'de', 'it', 'pt',
]);

const ROMAN_TO_ARABIC: Record<string, string> = {
  ii: '2',
  iii: '3',
  iv: '4',
  v: '5',
  vi: '6',
  vii: '7',
  viii: '8',
  ix: '9',
  x: '10',
};

const WORD_TO_ARABIC_PART: Record<string, string> = {
  two: '2',
  dos: '2',
  three: '3',
  tres: '3',
  four: '4',
  cuatro: '4',
  five: '5',
  cinco: '5',
};

const GENERIC_POSTER_PATTERNS = [
  /placeholder/i,
  /no[-_]?image/i,
  /default[-_]?(poster|thumb|logo)/i,
  /iptv[-_]?logo/i,
  /provider[-_]?logo/i,
];

const ADULT_CATEGORY_RE =
  /(?:^|[\s|:/_-])(?:adult|adultos?|xxx|18\+|\+18|porno?|erotic|erotico|sex|hentai|nsfw|onlyfans)(?:$|[\s|:/_-])/i;

export function isAdultIptvCategory(groupName?: string, itemTitle?: string): boolean {
  if (groupName && ADULT_CATEGORY_RE.test(groupName)) return true;
  if (itemTitle && /\b(?:xxx|porno?|18\+)\b/i.test(itemTitle)) return true;
  return false;
}

export function normalizeExternalImdb(id?: string): string | undefined {
  if (!id) return undefined;
  const m = id.trim().toLowerCase().match(/tt\d{5,}/);
  return m ? m[0] : undefined;
}

export function extractEditionFromText(raw: string): { edition: MediaEditionType; label: string } {
  const s = raw || '';
  if (/\b(?:director'?s?\s*cut|montaje\s+del\s+director)\b/i.test(s)) {
    return { edition: 'directors_cut', label: EDITION_LABELS.directors_cut };
  }
  if (/\b(?:extended(?:\s+edition|\s+cut)?|versi[oó]n\s+extendida|edici[oó]n\s+extendida)\b/i.test(s)) {
    return { edition: 'extended', label: EDITION_LABELS.extended };
  }
  if (/\b(?:unrated|sin\s+censura|uncut)\b/i.test(s)) {
    return { edition: 'unrated', label: EDITION_LABELS.unrated };
  }
  if (/\b(?:remastered|remasterizada?)\b/i.test(s)) {
    return { edition: 'remastered', label: EDITION_LABELS.remastered };
  }
  if (/\b(?:special\s+edition|edici[oó]n\s+especial)\b/i.test(s)) {
    return { edition: 'special', label: EDITION_LABELS.special };
  }
  return { edition: 'theatrical', label: EDITION_LABELS.theatrical };
}

/**
 * Level 2: Advanced Title Normalization.
 * Removes technical/provider tags ONLY when standalone or bracketed, preserves title words & numbers
 * (like 1917, 300, 2001, Gladiator II), extracts year safely, detects editions and UK/US variants.
 */
export function normalizeMediaTitle(rawTitle: string): NormalizedTitleInfo {
  const original = (rawTitle || '').trim();
  if (!original) {
    return {
      canonicalKey: '',
      displayTitle: '',
      edition: 'theatrical',
      editionLabel: EDITION_LABELS.theatrical,
      tokens: [],
    };
  }

  const { edition, label: editionLabel } = extractEditionFromText(original);

  // Detect explicit regional adaptation markers like "The Office (UK)" vs "The Office (US)"
  let regionTag: 'uk' | 'us' | 'es' | undefined;
  if (/(?:\(|\[|\s)(?:uk|gb|reino\s+unido)(?:\)|\]|$)/i.test(original)) {
    regionTag = 'uk';
  } else if (/(?:\(|\[|\s)(?:us|usa|eeuu)(?:\)|\]|$)/i.test(original)) {
    regionTag = 'us';
  }

  let working = original;

  // Strip leading IPTV provider/country prefix patterns: "ES | ", "[ES] ", "ES-ES: ", "VOD - ", "4K | "
  for (let pass = 0; pass < 3; pass++) {
    const next = working
      .replace(/^\s*(?:\[[^\]]{1,24}\]|\([^)]{1,24}\))\s*[:|\-–—]?\s*/g, '')
      .replace(
        /^\s*(?:ES[-_]?ES|ES|ESP|SPA|CAST|CASTELLANO|LAT|LATAM|EN|UK|US|FR|DE|IT|PT|VOD|CINE|PELIS|SERIES|4K|UHD|FHD|HD|SD|MULTI|DUAL|VOSE)\s*[|:\-–—]+\s*/i,
        ''
      );
    if (next === working) break;
    working = next;
  }

  // Extract year from bracketed/parenthetical "(2021)" or "[1984]" or trailing " 2021" (ONLY if title has other words!)
  let extractedYear: number | undefined;
  const bracketYear = working.match(/[([]((?:19|20)\d{2})[\])]/);
  if (bracketYear) {
    const yr = parseInt(bracketYear[1], 10);
    if (yr >= 1900 && yr <= 2035) {
      extractedYear = yr;
      working = working.replace(bracketYear[0], ' ');
    }
  } else {
    const trailingYear = working.match(/^(.+?)\s+((?:19|20)\d{2})\s*$/);
    if (trailingYear && trailingYear[1].trim().length >= 2) {
      const yr = parseInt(trailingYear[2], 10);
      if (yr >= 1900 && yr <= 2035) {
        extractedYear = yr;
        working = trailingYear[1];
      }
    }
  }

  // Remove bracketed technical tags like [1080p], (4K HDR), [Castellano], (Extended Edition), (UK)/(US)
  working = working.replace(/\[[^\]]*\]/g, ' ');
  working = working.replace(
    /\((?:[^)]*(?:4k|uhd|1080|720|hevc|x265|x264|hdr|dv|bluray|web[- ]?dl|extended|director|cut|unrated|remaster|castellano|latino|español|spanish|multi|dual|vose|uk|us|usa)[^)]*)\)/gi,
    ' '
  );

  // Strip standalone edition phrases from the title key
  working = working
    .replace(/\b(?:director'?s?\s*cut|montaje\s+del\s+director|extended(?:\s+edition|\s+cut)?|versi[oó]n\s+extendida|edici[oó]n\s+extendida|unrated|remastered|remasterizada?|special\s+edition|edici[oó]n\s+especial)\b/gi, ' ');

  // Normalize Unicode accents
  const ascii = working
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’'`]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const rawTokens = ascii.toLowerCase().split(' ').filter(Boolean);
  const cleanedTokens: string[] = [];

  for (let i = 0; i < rawTokens.length; i++) {
    const tok = rawTokens[i];
    // Preserve short numeric titles (e.g. "1917", "300", "2001") or if stripping would empty the title
    if (STANDALONE_TECH_TOKENS.has(tok) && rawTokens.length > 1) {
      // Only strip trailing/technical tokens, never the very first token if it's e.g. "it" (movie "It"!)
      if (tok === 'it' && i === 0) {
        cleanedTokens.push(tok);
        continue;
      }
      if (tok === 'us' && i === 0 && rawTokens.length <= 2) {
        cleanedTokens.push(tok);
        continue;
      }
      if (tok === 'es' && i === 0) {
        cleanedTokens.push(tok);
        continue;
      }
      continue;
    }

    // Normalize Roman numerals II..X when NOT the first token (e.g. "Gladiator II" -> "gladiator 2")
    if (i > 0 && ROMAN_TO_ARABIC[tok]) {
      cleanedTokens.push(ROMAN_TO_ARABIC[tok]);
      continue;
    }

    // Normalize "Part Two" / "Parte Dos" -> "part 2" / "parte 2"
    if (
      i > 0 &&
      (cleanedTokens[cleanedTokens.length - 1] === 'part' ||
        cleanedTokens[cleanedTokens.length - 1] === 'parte') &&
      WORD_TO_ARABIC_PART[tok]
    ) {
      cleanedTokens.push(WORD_TO_ARABIC_PART[tok]);
      continue;
    }

    cleanedTokens.push(tok);
  }

  const finalTokens = cleanedTokens.length > 0 ? cleanedTokens : rawTokens;
  const canonicalKey = finalTokens.join(' ');

  // Detect explicit sequel number (e.g. "gladiator 2", "dune part 2", "shrek 3")
  let sequelNumber: number | undefined;
  if (finalTokens.length >= 2) {
    const last = finalTokens[finalTokens.length - 1];
    if (/^[2-9]$|^1[0-5]$/.test(last)) {
      sequelNumber = parseInt(last, 10);
    }
  }

  return {
    canonicalKey,
    displayTitle: working.replace(/\s+/g, ' ').trim() || original,
    extractedYear,
    edition,
    editionLabel,
    sequelNumber,
    regionTag,
    tokens: finalTokens,
  };
}

/**
 * Level 6: Extract safe poster fingerprint (ignores generic/placeholder/provider logos).
 */
export function extractSafePosterFingerprint(posterUrl?: string): string | null {
  if (!posterUrl) return null;
  const trimmed = posterUrl.trim();
  if (!trimmed || trimmed.length < 10) return null;
  for (const pat of GENERIC_POSTER_PATTERNS) {
    if (pat.test(trimmed)) return null;
  }

  const tmdb = trimmed.match(/image\.tmdb\.org\/t\/p\/[^/]+\/([a-zA-Z0-9_-]+\.(?:jpg|jpeg|png|webp))/i);
  if (tmdb?.[1]) return `tmdb:${tmdb[1].toLowerCase()}`;

  const metahub = trimmed.match(/metahub\.space\/(?:poster|background)\/[^/]+\/(tt\d{5,})/i);
  if (metahub?.[1]) return `imdb:${metahub[1].toLowerCase()}`;

  // Normalize generic image path without query params / protocol
  try {
    const u = new URL(trimmed);
    const cleanPath = u.pathname.toLowerCase().replace(/\/+/g, '/');
    if (cleanPath.length < 8 || /\/logo\./i.test(cleanPath)) return null;
    return `url:${u.hostname.toLowerCase()}${cleanPath}`;
  } catch {
    return null;
  }
}

/**
 * Level 4 Similarity Algorithms: Levenshtein, Jaro-Winkler, and Token Jaccard.
 */
export function levenshteinSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a || !b) return 0;
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > Math.max(m, n) * 0.5) return 0;

  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return 1 - prev[n] / Math.max(m, n);
}

export function jaroWinklerSimilarity(s1: string, s2: string): number {
  if (s1 === s2) return 1;
  if (!s1 || !s2) return 0;

  const len1 = s1.length;
  const len2 = s2.length;
  const matchDist = Math.max(0, Math.floor(Math.max(len1, len2) / 2) - 1);
  const s1Matches = new Array<boolean>(len1).fill(false);
  const s2Matches = new Array<boolean>(len2).fill(false);

  let matches = 0;
  for (let i = 0; i < len1; i++) {
    const start = Math.max(0, i - matchDist);
    const end = Math.min(i + matchDist + 1, len2);
    for (let j = start; j < end; j++) {
      if (s2Matches[j] || s1[i] !== s2[j]) continue;
      s1Matches[i] = true;
      s2Matches[j] = true;
      matches++;
      break;
    }
  }
  if (matches === 0) return 0;

  let k = 0;
  let transpositions = 0;
  for (let i = 0; i < len1; i++) {
    if (!s1Matches[i]) continue;
    while (!s2Matches[k]) k++;
    if (s1[i] !== s2[k]) transpositions++;
    k++;
  }

  const jaro =
    (matches / len1 + matches / len2 + (matches - transpositions / 2) / matches) / 3;
  let prefix = 0;
  for (let i = 0; i < Math.min(4, len1, len2); i++) {
    if (s1[i] === s2[i]) prefix++;
    else break;
  }
  return jaro + prefix * 0.1 * (1 - jaro);
}

export function tokenJaccardSimilarity(tokensA: string[], tokensB: string[]): number {
  if (tokensA.length === 0 || tokensB.length === 0) return 0;
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}

function getAllNormalizedTitleVariants(item: Pick<MediaItem, 'title' | 'originalTitle' | 'alternativeTitles'>): {
  primary: NormalizedTitleInfo;
  variants: NormalizedTitleInfo[];
  expandedKeys: Set<string>;
} {
  const primary = normalizeMediaTitle(item.title);
  const variants: NormalizedTitleInfo[] = [primary];
  const expandedKeys = new Set<string>();
  if (primary.canonicalKey) expandedKeys.add(primary.canonicalKey);

  const extras: string[] = [];
  if (item.originalTitle) extras.push(item.originalTitle);
  if (Array.isArray(item.alternativeTitles)) extras.push(...item.alternativeTitles);

  for (const raw of extras) {
    const norm = normalizeMediaTitle(raw);
    if (norm.canonicalKey && !expandedKeys.has(norm.canonicalKey)) {
      variants.push(norm);
      expandedKeys.add(norm.canonicalKey);
    }
  }

  // Level 3: expand via local ES <-> EN alternative title dictionary
  for (const key of Array.from(expandedKeys)) {
    const alts = ALT_TITLE_LOOKUP.get(key);
    if (alts) {
      for (const alt of alts) expandedKeys.add(alt);
    }
  }

  return { primary, variants, expandedKeys };
}

function resolveReliableYear(item: Pick<MediaItem, 'year' | 'releaseDate'>, norm: NormalizedTitleInfo): number | undefined {
  if (item.releaseDate) {
    const m = item.releaseDate.match(/^((?:19|20)\d{2})/);
    if (m) return parseInt(m[1], 10);
  }
  if (item.year && item.year >= 1900 && item.year <= 2035) return item.year;
  if (norm.extractedYear) return norm.extractedYear;
  return undefined;
}

/**
 * Evaluates two MediaItems across Levels 1–6 and returns a confidence score (0..100)
 * plus strict anti-false-positive guards.
 */
export function evaluateMediaMatch(a: MediaItem, b: MediaItem): MatchEvaluation {
  if (a.kind !== b.kind) {
    return { matched: false, confidence: 0, level: 0, autoMerge: false, needsVerification: false, reason: 'Distinto tipo (película vs serie)' };
  }

  const imdbA = normalizeExternalImdb(a.imdbId || a.id);
  const imdbB = normalizeExternalImdb(b.imdbId || b.id);
  const tmdbA = a.tmdbId && a.tmdbId > 0 ? a.tmdbId : undefined;
  const tmdbB = b.tmdbId && b.tmdbId > 0 ? b.tmdbId : undefined;
  const tvdbA = a.tvdbId && a.tvdbId > 0 ? a.tvdbId : undefined;
  const tvdbB = b.tvdbId && b.tvdbId > 0 ? b.tvdbId : undefined;

  // Level 1 contradiction guard: NEVER merge contradictory external IDs!
  if (imdbA && imdbB && imdbA !== imdbB) {
    return { matched: false, confidence: 0, level: 1, autoMerge: false, needsVerification: false, reason: 'IDs IMDb contradictorios' };
  }
  if (tmdbA && tmdbB && tmdbA !== tmdbB) {
    return { matched: false, confidence: 0, level: 1, autoMerge: false, needsVerification: false, reason: 'IDs TMDB contradictorios' };
  }
  if (tvdbA && tvdbB && tvdbA !== tvdbB) {
    return { matched: false, confidence: 0, level: 1, autoMerge: false, needsVerification: false, reason: 'IDs TVDB contradictorios' };
  }

  // Level 1 direct external ID match
  if ((imdbA && imdbB && imdbA === imdbB) || (tmdbA && tmdbB && tmdbA === tmdbB) || (tvdbA && tvdbB && tvdbA === tvdbB)) {
    return {
      matched: true,
      confidence: 100,
      level: 1,
      autoMerge: true,
      needsVerification: false,
      reason: 'Coincidencia directa por identificador externo (TMDB/IMDb/TVDB)',
    };
  }

  const infoA = getAllNormalizedTitleVariants(a);
  const infoB = getAllNormalizedTitleVariants(b);

  if (!infoA.primary.canonicalKey || !infoB.primary.canonicalKey) {
    return { matched: false, confidence: 0, level: 0, autoMerge: false, needsVerification: false, reason: 'Título vacío' };
  }

  // Anti-false-positive Guard A: Regional remakes (e.g. The Office UK vs The Office US)
  const regionA = infoA.variants.find((v) => v.regionTag)?.regionTag;
  const regionB = infoB.variants.find((v) => v.regionTag)?.regionTag;
  if (regionA && regionB && regionA !== regionB) {
    return { matched: false, confidence: 0, level: 5, autoMerge: false, needsVerification: false, reason: `Adaptación regional distinta (${regionA.toUpperCase()} vs ${regionB.toUpperCase()})` };
  }

  // Anti-false-positive Guard B: Sequel mismatch (e.g. Gladiator vs Gladiator II, Dune vs Dune Part Two)
  const seqA = infoA.primary.sequelNumber;
  const seqB = infoB.primary.sequelNumber;
  if ((seqA ?? 1) !== (seqB ?? 1)) {
    return { matched: false, confidence: 0, level: 5, autoMerge: false, needsVerification: false, reason: 'Secuela distinta' };
  }

  // Anti-false-positive Guard C: Year difference guard (Dune 1984 vs 2021, It 1990 vs 2017, The Office 2001 vs 2005)
  const yearA = resolveReliableYear(a, infoA.primary);
  const yearB = resolveReliableYear(b, infoB.primary);
  const hasBothYears = Boolean(yearA && yearB);
  const yearDiff = hasBothYears ? Math.abs(yearA! - yearB!) : 0;

  if (hasBothYears && yearDiff > 2) {
    return {
      matched: false,
      confidence: Math.max(0, 40 - yearDiff),
      level: 5,
      autoMerge: false,
      needsVerification: false,
      reason: `Años incompatibles (${yearA} vs ${yearB})`,
    };
  }

  // Level 2 & 3: Exact normalized title or alternative title match
  let exactTitleMatch = false;
  let viaAltTitle = false;
  if (infoA.primary.canonicalKey === infoB.primary.canonicalKey) {
    exactTitleMatch = true;
  } else {
    for (const k of infoA.expandedKeys) {
      if (infoB.expandedKeys.has(k)) {
        exactTitleMatch = true;
        viaAltTitle = true;
        break;
      }
    }
  }

  let confidence = 0;
  let level: 0 | 1 | 2 | 3 | 4 | 5 | 6 = 0;

  if (exactTitleMatch) {
    // Very short single-word titles (like "It" or "Us") require year or metadata confirmation
    const isShortTitle = infoA.primary.canonicalKey.length <= 3;
    if (hasBothYears && yearDiff === 0) {
      confidence = viaAltTitle ? 94 : 96;
    } else if (hasBothYears && yearDiff <= 1) {
      confidence = viaAltTitle ? 91 : 93;
    } else if (hasBothYears && yearDiff === 2) {
      confidence = isShortTitle ? 72 : 84;
    } else {
      // One side missing year (common in IPTV)
      confidence = isShortTitle ? 68 : viaAltTitle ? 88 : 90;
    }
    level = viaAltTitle ? 3 : 2;
  } else {
    // Level 4: Fuzzy similarity (Levenshtein + Jaro-Winkler + Token Jaccard)
    let bestFuzzy = 0;
    for (const vA of infoA.variants) {
      for (const vB of infoB.variants) {
        const lev = levenshteinSimilarity(vA.canonicalKey, vB.canonicalKey);
        const jw = jaroWinklerSimilarity(vA.canonicalKey, vB.canonicalKey);
        const jac = tokenJaccardSimilarity(vA.tokens, vB.tokens);
        const combined = lev * 0.4 + jw * 0.35 + jac * 0.25;
        if (combined > bestFuzzy) bestFuzzy = combined;
      }
    }

    if (bestFuzzy >= 0.88) {
      confidence = Math.round(bestFuzzy * 90);
      if (hasBothYears && yearDiff === 0) confidence += 6;
      else if (hasBothYears && yearDiff <= 1) confidence += 3;
      level = 4;
    } else {
      return { matched: false, confidence: Math.round(bestFuzzy * 60), level: 4, autoMerge: false, needsVerification: false, reason: 'Similitud de título insuficiente' };
    }
  }

  // Level 5: Additional metadata confirmation (runtime, director, cast, genres)
  if (a.director && b.director && normalizeMediaTitle(a.director).canonicalKey === normalizeMediaTitle(b.director).canonicalKey) {
    confidence = Math.min(99, confidence + 6);
    if (level < 5) level = 5;
  }
  if (a.durationMinutes > 30 && b.durationMinutes > 30) {
    const durRatio = Math.abs(a.durationMinutes - b.durationMinutes) / Math.max(a.durationMinutes, b.durationMinutes);
    const editionDiff = infoA.primary.edition !== infoB.primary.edition;
    if (durRatio <= 0.1) {
      confidence = Math.min(99, confidence + 4);
    } else if (durRatio > 0.35 && !editionDiff) {
      confidence = Math.max(0, confidence - 18);
    }
  }
  if (a.cast?.length && b.cast?.length) {
    const setCastA = new Set(a.cast.slice(0, 6).map((c) => c.toLowerCase()));
    const sharedCast = b.cast.slice(0, 6).filter((c) => setCastA.has(c.toLowerCase())).length;
    if (sharedCast >= 2) confidence = Math.min(99, confidence + 5);
  }

  // Level 6: Poster fingerprint evidence — supplementary ONLY (never merges solely by poster!)
  const posterA = extractSafePosterFingerprint(a.poster);
  const posterB = extractSafePosterFingerprint(b.poster);
  if (posterA && posterB && posterA === posterB && confidence >= 65) {
    confidence = Math.min(98, confidence + 10);
    level = 6;
  }

  const autoMerge = confidence >= 90;
  const needsVerification = confidence >= 75 && confidence < 90;

  return {
    matched: autoMerge,
    confidence,
    level,
    autoMerge,
    needsVerification,
    reason: autoMerge
      ? `Unificado automáticamente (nivel ${level}, confianza ${confidence}%)`
      : needsVerification
      ? `Candidato pendiente de verificación (${confidence}%)`
      : `Mantener separado (${confidence}%)`,
  };
}

/**
 * Parses episode season/episode numbers from any common naming pattern:
 * S01E01, 1x01, T01E01, T1 E1, Temporada 1 Capítulo 1, Season 1 Episode 1,
 * Specials (S00E01), Double episodes (S01E01-E02, S01E01E02).
 */
export interface ParsedEpisodeNumbering {
  seasonNumber: number;
  episodeNumber: number;
  endEpisodeNumber?: number;
  isSpecial: boolean;
}

export function parseEpisodeNumbering(text: string): ParsedEpisodeNumbering | null {
  const s = text || '';

  // Double episode: S01E01-E02 or S01E01E02 or T01E01-E02
  const doubleMatch = s.match(/\b[ST](\d{1,2})\s*[-_.]?\s*[EC](\d{1,3})\s*[-–—]?\s*[EC](\d{1,3})\b/i);
  if (doubleMatch) {
    const seasonNumber = parseInt(doubleMatch[1], 10);
    const episodeNumber = parseInt(doubleMatch[2], 10);
    const endEpisodeNumber = parseInt(doubleMatch[3], 10);
    return {
      seasonNumber,
      episodeNumber,
      endEpisodeNumber: endEpisodeNumber > episodeNumber ? endEpisodeNumber : undefined,
      isSpecial: seasonNumber === 0,
    };
  }

  // Standard S01E01 / T01E01 / T1 C01
  const seMatch = s.match(/\b[ST](\d{1,2})\s*[-_.]?\s*[EC](\d{1,3})\b/i);
  if (seMatch) {
    const seasonNumber = parseInt(seMatch[1], 10);
    return {
      seasonNumber,
      episodeNumber: parseInt(seMatch[2], 10),
      isSpecial: seasonNumber === 0,
    };
  }

  // 1x01 / 01x02-03
  const xMatch = s.match(/\b(\d{1,2})x(\d{1,3})(?:\s*[-–—]\s*(\d{1,3}))?\b/i);
  if (xMatch) {
    const seasonNumber = parseInt(xMatch[1], 10);
    const episodeNumber = parseInt(xMatch[2], 10);
    const endEp = xMatch[3] ? parseInt(xMatch[3], 10) : undefined;
    return {
      seasonNumber,
      episodeNumber,
      endEpisodeNumber: endEp && endEp > episodeNumber ? endEp : undefined,
      isSpecial: seasonNumber === 0,
    };
  }

  // Temporada 1 Capítulo 2 / Season 1 Episode 2
  const longMatch = s.match(
    /\b(?:temporada|season|temp\.?)\s*(\d{1,2})\s*[,.\-|:/]?\s*(?:cap[ií]tulo|episodio|episode|cap\.?|ep\.?)\s*(\d{1,3})\b/i
  );
  if (longMatch) {
    const seasonNumber = parseInt(longMatch[1], 10);
    return {
      seasonNumber,
      episodeNumber: parseInt(longMatch[2], 10),
      isSpecial: seasonNumber === 0,
    };
  }

  // Especiales (S00)
  const specialMatch = s.match(/\b(?:especial|special|ova)\s*#?\s*(\d{1,2})\b/i);
  if (specialMatch) {
    return {
      seasonNumber: 0,
      episodeNumber: parseInt(specialMatch[1], 10),
      isSpecial: true,
    };
  }

  return null;
}

/**
 * Computes a stable non-URL source key for persistent Level 7 ManualMatchOverrides.
 */
export function getStableSourceMediaKey(item: Pick<MediaItem, 'id' | 'kind' | 'title' | 'year' | 'sources'>): string {
  const firstSrc = item.sources[0];
  if (firstSrc?.externalItemId) {
    return `${firstSrc.sourceId}::${firstSrc.externalItemId}`;
  }
  const norm = normalizeMediaTitle(item.title);
  return `${firstSrc?.sourceId || 'local'}::${item.kind}::${norm.canonicalKey || item.id}::${item.year || 0}`;
}

function buildEditionGroups(sources: StreamSource[]): MediaEditionGroup[] {
  const map = new Map<MediaEditionType, StreamSource[]>();
  for (const s of sources) {
    const ed: MediaEditionType = s.edition || 'theatrical';
    const list = map.get(ed);
    if (list) list.push(s);
    else map.set(ed, [s]);
  }
  return Array.from(map.entries()).map(([edition, list]) => ({
    edition,
    label: EDITION_LABELS[edition] || EDITION_LABELS.theatrical,
    sources: list,
  }));
}

function mergeEpisodesStrict(
  aEps: Episode[] | undefined,
  bEps: Episode[] | undefined,
  decisionCtx?: PlaybackDecisionContext
): Episode[] | undefined {
  if (!aEps?.length && !bEps?.length) return undefined;
  const byKey = new Map<string, Episode>();

  const ingest = (list?: Episode[]) => {
    if (!list) return;
    for (const ep of list) {
      const key = `S${ep.seasonNumber}E${ep.episodeNumber}`;
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, {
          ...ep,
          sources: rankSourcesStrictHierarchy(ep.sources, decisionCtx),
        });
      } else {
        const seen = new Set<string>();
        const combined: StreamSource[] = [];
        for (const s of [...existing.sources, ...ep.sources]) {
          const sk = s.isP2p ? `p2p::${s.infoHash || s.id}` : `${s.sourceId}::${s.url}`;
          if (seen.has(sk)) continue;
          seen.add(sk);
          combined.push(s);
        }
        const preferExtraTitle =
          (!existing.title || /^episodio\s+\d+$/i.test(existing.title)) &&
          Boolean(ep.title) &&
          !/^episodio\s+\d+$/i.test(ep.title);

        byKey.set(key, {
          ...existing,
          endEpisodeNumber: existing.endEpisodeNumber || ep.endEpisodeNumber,
          isSpecial: existing.isSpecial || ep.isSpecial || existing.seasonNumber === 0,
          title: preferExtraTitle ? ep.title : existing.title,
          synopsis:
            (ep.synopsis?.length || 0) > (existing.synopsis?.length || 0) && !ep.synopsisMissingEs
              ? ep.synopsis
              : existing.synopsis || ep.synopsis,
          thumbnail: existing.thumbnail || ep.thumbnail,
          releaseDate: existing.releaseDate || ep.releaseDate,
          durationMinutes: existing.durationMinutes || ep.durationMinutes,
          sources: rankSourcesStrictHierarchy(combined, decisionCtx),
        });
      }
    }
  };

  ingest(aEps);
  ingest(bEps);

  return Array.from(byKey.values()).sort(
    (x, y) => x.seasonNumber - y.seasonNumber || x.episodeNumber - y.episodeNumber
  );
}

function mergeUnifiedPair(
  base: MediaItem,
  incoming: MediaItem,
  confidence: number,
  level: number,
  decisionCtx?: PlaybackDecisionContext
): MediaItem {
  const seen = new Set<string>();
  const combinedSources: StreamSource[] = [];

  const attachSource = (src: StreamSource, owner: MediaItem) => {
    const sk = src.isP2p ? `p2p::${src.infoHash || src.id}` : `${src.sourceId}::${src.url}`;
    if (seen.has(sk)) return;
    seen.add(sk);
    const ed = src.edition || owner.edition || extractEditionFromText(`${owner.title} ${src.streamTitle || ''}`).edition;
    combinedSources.push({
      ...src,
      edition: ed,
      editionLabel: src.editionLabel || EDITION_LABELS[ed],
      iptvCategory: src.iptvCategory || owner.iptvGroup,
    });
  };

  for (const s of base.sources) attachSource(s, base);
  for (const s of incoming.sources) attachSource(s, incoming);

  const rankedSources = rankSourcesStrictHierarchy(combinedSources, decisionCtx);
  const editions = buildEditionGroups(rankedSources);
  const episodes = mergeEpisodesStrict(base.episodes, incoming.episodes, decisionCtx);

  // Merge seasons across providers (e.g. T1 on Plex, T2 on IPTV, T3 on Stremio -> 3 unified seasons)
  const seasonsByNum = new Map<number, NonNullable<MediaItem['seasons']>[number]>();
  for (const s of [...(base.seasons || []), ...(incoming.seasons || [])]) {
    const prev = seasonsByNum.get(s.seasonNumber);
    if (!prev) {
      seasonsByNum.set(s.seasonNumber, s);
    } else {
      seasonsByNum.set(s.seasonNumber, {
        ...prev,
        name: prev.name || s.name,
        episodeCount: Math.max(prev.episodeCount || 0, s.episodeCount || 0),
        airDate: prev.airDate || s.airDate,
        poster: prev.poster || s.poster,
      });
    }
  }
  if (episodes) {
    for (const ep of episodes) {
      if (!seasonsByNum.has(ep.seasonNumber)) {
        seasonsByNum.set(ep.seasonNumber, {
          seasonNumber: ep.seasonNumber,
          name: ep.seasonNumber === 0 ? 'Especiales' : `Temporada ${ep.seasonNumber}`,
          episodeCount: 1,
        });
      }
    }
  }
  const mergedSeasons =
    seasonsByNum.size > 0
      ? Array.from(seasonsByNum.values()).sort((a, b) => a.seasonNumber - b.seasonNumber)
      : undefined;

  const altSet = new Set<string>([
    ...(base.alternativeTitles || []),
    ...(incoming.alternativeTitles || []),
  ]);
  if (incoming.originalTitle && incoming.originalTitle !== base.title) altSet.add(incoming.originalTitle);
  if (incoming.title && incoming.title !== base.title) altSet.add(incoming.title);

  return {
    ...base,
    imdbId: base.imdbId || incoming.imdbId,
    tmdbId: base.tmdbId || incoming.tmdbId,
    tvdbId: base.tvdbId || incoming.tvdbId,
    originalTitle: base.originalTitle || incoming.originalTitle,
    alternativeTitles: altSet.size > 0 ? Array.from(altSet) : undefined,
    year: base.year >= 1900 ? base.year : incoming.year,
    releaseDate: base.releaseDate || incoming.releaseDate,
    durationMinutes: base.durationMinutes || incoming.durationMinutes,
    rating: Math.max(base.rating || 0, incoming.rating || 0),
    popularity: Math.max(base.popularity || 0, incoming.popularity || 0),
    genres: base.genres.length >= incoming.genres.length ? base.genres : incoming.genres,
    synopsis:
      (incoming.synopsis?.length || 0) > (base.synopsis?.length || 0) &&
      !/^disponible en /i.test(incoming.synopsis || '')
        ? incoming.synopsis
        : base.synopsis,
    cast: base.cast.length >= incoming.cast.length ? base.cast : incoming.cast,
    director: base.director || incoming.director,
    poster: base.poster || incoming.poster,
    backdrop: base.backdrop || incoming.backdrop,
    logoUrl: base.logoUrl || incoming.logoUrl,
    iptvGroup: base.iptvGroup || incoming.iptvGroup,
    xtreamSeriesMeta: base.xtreamSeriesMeta || incoming.xtreamSeriesMeta,
    plexSeriesMeta: base.plexSeriesMeta || incoming.plexSeriesMeta,
    plexCompositeKey: base.plexCompositeKey || incoming.plexCompositeKey,
    plexAccountScope: base.plexAccountScope || incoming.plexAccountScope,
    plexMachineId: base.plexMachineId || incoming.plexMachineId,
    plexRatingKey: base.plexRatingKey || incoming.plexRatingKey,
    plexSectionKey: base.plexSectionKey || incoming.plexSectionKey,
    plexSectionTitle: base.plexSectionTitle || incoming.plexSectionTitle,
    isPersonalVideo: base.isPersonalVideo || incoming.isPersonalVideo,
    editions: editions.length > 1 ? editions : undefined,
    matchConfidence: Math.max(base.matchConfidence || 0, confidence),
    matchLevel: Math.min(base.matchLevel || 99, level),
    sources: rankedSources,
    seasons: mergedSeasons,
    episodes,
  };
}

/**
 * Unifies a full catalog (Plex + IPTV + Stremio) using the 7-level MediaMatchingEngine.
 * Uses O(1) ID maps + exact title buckets + bounded prefix buckets for fast O(N) performance
 * even on 50,000+ movies / 10,000+ series.
 */
export function unifyCatalogWithMatchingEngine(
  items: MediaItem[],
  options?: {
    manualOverrides?: ManualMatchOverride[];
    decisionContext?: PlaybackDecisionContext;
    enableFuzzy?: boolean;
  }
): MediaItem[] {
  const overrides = options?.manualOverrides || [];
  const enableFuzzy = options?.enableFuzzy !== false;
  const relinkBySourceKey = new Map<string, ManualMatchOverride>();
  const splitBySourceKey = new Map<string, Set<string>>();
  const customPosterByCanonicalId = new Map<string, string>();
  const mergeTargetByCanonicalId = new Map<string, string>();

  for (const ov of overrides) {
    if (ov.action === 'relink') relinkBySourceKey.set(ov.sourceKey, ov);
    if (ov.action === 'split' && ov.excludedCanonicalId) {
      const set = splitBySourceKey.get(ov.sourceKey) || new Set<string>();
      set.add(ov.excludedCanonicalId);
      splitBySourceKey.set(ov.sourceKey, set);
    }
    if (ov.action === 'custom_poster' && ov.targetCanonicalId && ov.customPoster) {
      customPosterByCanonicalId.set(ov.targetCanonicalId, ov.customPoster);
    }
    if (ov.action === 'merge' && ov.targetCanonicalId) {
      mergeTargetByCanonicalId.set(ov.sourceKey, ov.targetCanonicalId);
    }
  }

  const unified: MediaItem[] = [];
  const byId = new Map<string, number>();
  const byImdb = new Map<string, number>();
  const byTmdb = new Map<string, number>();
  const byTvdb = new Map<string, number>();
  const byTitleKey = new Map<string, number[]>();
  const byPrefixBucket = new Map<string, number[]>();

  const registerIndices = (idx: number, item: MediaItem, keys: Set<string>, primaryKey: string) => {
    byId.set(item.id, idx);
    const imdb = normalizeExternalImdb(item.imdbId || item.id);
    if (imdb) byImdb.set(`${item.kind}:${imdb}`, idx);
    if (item.tmdbId && item.tmdbId > 0) byTmdb.set(`${item.kind}:${item.tmdbId}`, idx);
    if (item.tvdbId && item.tvdbId > 0) byTvdb.set(`${item.kind}:${item.tvdbId}`, idx);
    for (const k of keys) {
      const bk = `${item.kind}:${k}`;
      const list = byTitleKey.get(bk);
      if (list) {
        if (!list.includes(idx)) list.push(idx);
      } else {
        byTitleKey.set(bk, [idx]);
      }
    }
    if (enableFuzzy && primaryKey.length >= 4) {
      const pKey = `${item.kind}:${primaryKey.slice(0, 4)}`;
      const pList = byPrefixBucket.get(pKey);
      if (pList) {
        if (pList.length < 24 && !pList.includes(idx)) pList.push(idx);
      } else {
        byPrefixBucket.set(pKey, [idx]);
      }
    }
  };

  for (let i = 0; i < items.length; i++) {
    let item = items[i];
    const srcKey = getStableSourceMediaKey(item);

    // Level 7: Manual relink / split / merge
    const relink = relinkBySourceKey.get(srcKey);
    if (relink) {
      item = {
        ...item,
        tmdbId: relink.tmdbId ?? item.tmdbId,
        imdbId: relink.imdbId ?? item.imdbId,
        tvdbId: relink.tvdbId ?? item.tvdbId,
      };
    }

    const excludedTargets = splitBySourceKey.get(srcKey);
    const forcedMergeTarget = relink?.targetCanonicalId || mergeTargetByCanonicalId.get(item.id) || mergeTargetByCanonicalId.get(srcKey);

    const { primary, expandedKeys } = getAllNormalizedTitleVariants(item);
    const imdb = normalizeExternalImdb(item.imdbId || item.id);
    const tmdb = item.tmdbId && item.tmdbId > 0 ? item.tmdbId : undefined;
    const tvdb = item.tvdbId && item.tvdbId > 0 ? item.tvdbId : undefined;

    let matchIdx: number | undefined;
    let matchConfidence = 100;
    let matchLevel = 1;

    // 7. Manual forced target first
    if (forcedMergeTarget && byId.has(forcedMergeTarget)) {
      matchIdx = byId.get(forcedMergeTarget);
      matchConfidence = 100;
      matchLevel = 7;
    }

    // 1. Direct External ID lookup
    if (matchIdx === undefined && imdb) {
      const candidate = byImdb.get(`${item.kind}:${imdb}`);
      if (candidate !== undefined && !excludedTargets?.has(unified[candidate].id)) {
        const ev = evaluateMediaMatch(unified[candidate], item);
        if (ev.autoMerge) {
          matchIdx = candidate;
          matchConfidence = ev.confidence;
          matchLevel = ev.level;
        }
      }
    }
    if (matchIdx === undefined && tmdb) {
      const candidate = byTmdb.get(`${item.kind}:${tmdb}`);
      if (candidate !== undefined && !excludedTargets?.has(unified[candidate].id)) {
        const ev = evaluateMediaMatch(unified[candidate], item);
        if (ev.autoMerge) {
          matchIdx = candidate;
          matchConfidence = ev.confidence;
          matchLevel = ev.level;
        }
      }
    }
    if (matchIdx === undefined && tvdb) {
      const candidate = byTvdb.get(`${item.kind}:${tvdb}`);
      if (candidate !== undefined && !excludedTargets?.has(unified[candidate].id)) {
        const ev = evaluateMediaMatch(unified[candidate], item);
        if (ev.autoMerge) {
          matchIdx = candidate;
          matchConfidence = ev.confidence;
          matchLevel = ev.level;
        }
      }
    }

    // 2 & 3. Exact normalized title & alternative title buckets
    if (matchIdx === undefined) {
      for (const key of expandedKeys) {
        const bucket = byTitleKey.get(`${item.kind}:${key}`);
        if (!bucket) continue;
        for (let b = 0; b < bucket.length; b++) {
          const candIdx = bucket[b];
          if (excludedTargets?.has(unified[candIdx].id)) continue;
          const ev = evaluateMediaMatch(unified[candIdx], item);
          if (ev.autoMerge) {
            matchIdx = candIdx;
            matchConfidence = ev.confidence;
            matchLevel = ev.level;
            break;
          }
        }
        if (matchIdx !== undefined) break;
      }
    }

    // 4. Bounded prefix fuzzy bucket (only if not matched above & bucket is small)
    if (matchIdx === undefined && enableFuzzy && primary.canonicalKey.length >= 4) {
      const pBucket = byPrefixBucket.get(`${item.kind}:${primary.canonicalKey.slice(0, 4)}`);
      if (pBucket) {
        for (let b = 0; b < pBucket.length; b++) {
          const candIdx = pBucket[b];
          if (excludedTargets?.has(unified[candIdx].id)) continue;
          const ev = evaluateMediaMatch(unified[candIdx], item);
          if (ev.autoMerge) {
            matchIdx = candIdx;
            matchConfidence = ev.confidence;
            matchLevel = ev.level;
            break;
          }
        }
      }
    }

    if (matchIdx !== undefined) {
      const merged = mergeUnifiedPair(unified[matchIdx], item, matchConfidence, matchLevel, options?.decisionContext);
      const customPoster = customPosterByCanonicalId.get(merged.id);
      unified[matchIdx] = customPoster ? { ...merged, poster: customPoster } : merged;
      registerIndices(matchIdx, unified[matchIdx], expandedKeys, primary.canonicalKey);
    } else {
      const nextIdx = unified.length;
      const customPoster = customPosterByCanonicalId.get(item.id);
      const prepared: MediaItem = {
        ...item,
        poster: customPoster || item.poster,
        edition: item.edition || primary.edition,
        editionLabel: item.editionLabel || primary.editionLabel,
        sources: rankSourcesStrictHierarchy(item.sources, options?.decisionContext),
      };
      unified.push(prepared);
      registerIndices(nextIdx, prepared, expandedKeys, primary.canonicalKey);
    }
  }

  return unified;
}

// ---------------------------------------------------------------------------
// Live TV Channel Version Grouping (e.g. "La 1 HD", "La 1 FHD", "La 1 4K" -> "La 1")
// ---------------------------------------------------------------------------

const CHANNEL_QUALITY_SUFFIX_RE =
  /(?:^|\s)(?:4k|uhd|fhd|full\s*hd|hd|sd|hevc|h\.?265|h\.?264|raw|50fps|60fps|vip|backup|bkp|alt|low|hq|lq|1080p|720p|2160p)(?=$|\s)/gi;

const REGIONAL_CHANNEL_TOKENS_RE =
  /\b(?:madrid|catalu[nñ]a|catalunya|andaluc[ií]a|galicia|valencia|euskadi|pa[ií]s\s*vasco|canarias|baleares|arag[oó]n|asturias|cantabria|murcia|navarra|extremadura|rioja|castilla|sur|norte|internacional|eu|uk|us|fr|de|it|pt|latam|mx|ar)\b/i;

export function normalizeLiveChannelBaseName(rawName: string): {
  baseKey: string;
  displayName: string;
  regionalToken: string;
} {
  let clean = (rawName || '').trim();
  // Strip country prefix like "ES | ", "ES: ", "[ES] "
  clean = clean
    .replace(/^\s*(?:\[[^\]]{1,12}\]|\([^)]{1,12}\))\s*[:|\-–—]?\s*/g, '')
    .replace(/^\s*(?:ES[-_]?ES|ES|ESP|SPA|TDT)\s*[|:\-–—]+\s*/i, '')
    .trim();

  // Preserve regional distinction (never merge "Canal Sur Andalucía" with "La 1 Cataluña")
  const regMatch = clean.match(REGIONAL_CHANNEL_TOKENS_RE);
  const regionalToken = regMatch ? regMatch[0].toLowerCase() : '';

  const stripped = clean
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(CHANNEL_QUALITY_SUFFIX_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const displayName = stripped || clean || rawName;
  const baseKey = displayName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s+]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return { baseKey, displayName, regionalToken };
}

/**
 * Groups duplicate quality versions of the same Live TV channel (e.g. `La 1 HD`, `La 1 FHD`, `La 1 4K`)
 * into a single canonical channel entry (`La 1`) selecting the best quality version as default
 * while preserving all alternative streams in `alternativeVersions`.
 * Never merges distinct regional channels or different channels.
 */
export function groupLiveChannelVersions<T extends LiveChannel>(channels: T[]): T[] {
  const byKey = new Map<string, T[]>();
  const order: string[] = [];

  for (const ch of channels) {
    const { baseKey, regionalToken } = normalizeLiveChannelBaseName(ch.name);
    const key = `${baseKey}::${regionalToken}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.push(ch);
    } else {
      byKey.set(key, [ch]);
      order.push(key);
    }
  }

  const grouped: T[] = [];
  for (const key of order) {
    const variants = byKey.get(key)!;
    if (variants.length === 1) {
      grouped.push(variants[0]);
      continue;
    }

    // Pick best quality variant as primary (4K > 1080p > 720p > SD), preferring logo & EPG
    const sorted = [...variants].sort((a, b) => {
      const qDiff = getQualityScore(b.quality) - getQualityScore(a.quality);
      if (qDiff !== 0) return qDiff;
      const epgDiff = Number(Boolean(b.epgId)) - Number(Boolean(a.epgId));
      if (epgDiff !== 0) return epgDiff;
      return Number(Boolean(b.logo)) - Number(Boolean(a.logo));
    });

    const primary = sorted[0];
    const { displayName } = normalizeLiveChannelBaseName(primary.name);
    const altVersions: ChannelAlternativeVersion[] = sorted.map((v) => ({
      channelId: v.id,
      sourceId: v.sourceId,
      name: v.name,
      streamUrl: v.streamUrl,
      format: v.format,
      quality: v.quality,
      codec: v.codec,
      language: v.language,
      epgId: v.epgId,
    }));

    grouped.push({
      ...primary,
      name: displayName,
      logo: primary.logo || sorted.find((v) => v.logo)?.logo,
      epgId: primary.epgId || sorted.find((v) => v.epgId)?.epgId,
      hasCatchup: primary.hasCatchup || sorted.some((v) => v.hasCatchup),
      alternativeVersions: altVersions,
    });
  }

  return grouped;
}
