import type { EpgProgram, MediaItem } from '../types/media';
import { evaluateMediaMatch, normalizeMediaTitle } from './mediaMatchingEngine';
import {
  decidePlayback,
  type PlaybackDecision,
  type PlaybackDecisionContext,
} from './playbackDecisionEngine';

export interface EpgVodMatch {
  mediaItem: MediaItem;
  decision: PlaybackDecision;
  confidence: number;
  hasVodFromStart: boolean;
}

const NON_MOVIE_EPG_RE =
  /\b(?:telediario|informativo|noticias|el tiempo|previsi[oó]n|bolet[ií]n|debate|tertulia|gala|sorteo|loter[ií]a|f[uú]tbol|liga|champions|f[oó]rmula\s*1|motogp|tenis|baloncesto|directo|resumen|documental\s*express|teleshop|teletienda|programaci[oó]n|emisi[oó]n)\b/i;

/**
 * Safely links a Live TV EPG program (movie or series) to a unified VOD catalog item
 * using the existing 7-level MediaMatchingEngine — NEVER creating a second matching engine
 * and NEVER associating uncertain/news/sports broadcasts.
 */
export function findVodMatchForEpgProgram(
  program: EpgProgram | undefined | null,
  unifiedCatalog: MediaItem[],
  decisionContext?: PlaybackDecisionContext
): EpgVodMatch | null {
  if (!program || !program.title || unifiedCatalog.length === 0) return null;

  const rawTitle = program.title.trim();
  if (rawTitle.length < 3) return null;
  if (NON_MOVIE_EPG_RE.test(`${rawTitle} ${program.category || ''}`)) return null;

  // Strip common Spanish TV broadcast prefixes like "Cine: ", "El peliculón: ", "Sesión de tarde: "
  const cleanedTitle = rawTitle
    .replace(
      /^(?:cine(?:\s+cuatro|\s+de\s+barrio|\s+en\s+casa|\s+cl[aá]sico|\s+estreno)?|el\s+pelicul[oó]n|pel[ií]cula\s+de\s+la\s+semana|sesi[oó]n\s+de\s+tarde|multicine|home\s+cinema|estreno|serie)\s*[:\-–—]\s*/i,
      ''
    )
    .trim();

  const normalized = normalizeMediaTitle(cleanedTitle);
  if (normalized.canonicalKey.length < 3) return null;

  // Extract optional year mentioned in title or description "(2014)"
  const yearMatch = `${cleanedTitle} ${program.description || ''}`.match(/\b((?:19|20)\d{2})\b/);
  const inferredYear = yearMatch ? parseInt(yearMatch[1], 10) : 0;
  const inferredKind: 'movie' | 'series' =
    program.episodeLabel || /serie|temporada|cap[ií]tulo|episodio/i.test(`${program.category} ${program.description}`)
      ? 'series'
      : 'movie';

  const syntheticProbe: MediaItem = {
    id: `epg-probe-${program.id}`,
    kind: inferredKind,
    title: cleanedTitle,
    year: inferredYear,
    durationMinutes: Math.max(0, Math.round((program.endTime - program.startTime) / 60_000)),
    rating: 0,
    popularity: 0,
    genres: program.category ? [program.category] : [],
    synopsis: program.description || '',
    cast: [],
    ageRating: '+12',
    isKidsFriendly: false,
    ambientColor: '#F59E0B',
    artworkPalette: {
      from: '#1e293b',
      via: '#0f172a',
      to: '#07080b',
      accent: '#F59E0B',
      motif: 'cinema',
    },
    addedAt: 0,
    sources: [],
  };

  let bestItem: MediaItem | null = null;
  let bestConfidence = 0;

  for (let i = 0; i < unifiedCatalog.length; i++) {
    const candidate = unifiedCatalog[i];
    if (candidate.kind !== inferredKind) continue;
    // Fast prefilter before invoking full MediaMatchingEngine
    const candNorm = normalizeMediaTitle(candidate.title);
    const altMatch = (candidate.alternativeTitles || []).some(
      (alt) => normalizeMediaTitle(alt).canonicalKey === normalized.canonicalKey
    );
    const origMatch =
      candidate.originalTitle &&
      normalizeMediaTitle(candidate.originalTitle).canonicalKey === normalized.canonicalKey;
    if (candNorm.canonicalKey !== normalized.canonicalKey && !altMatch && !origMatch) {
      continue;
    }

    // Strict anti-false-positive guard: if multiple years exist (remake like Dune 1984 vs 2021)
    // and EPG gave no year, do NOT guess blindly!
    if (inferredYear === 0) {
      const sameTitleDifferentYears = unifiedCatalog.filter(
        (other) =>
          other.kind === candidate.kind &&
          other.id !== candidate.id &&
          normalizeMediaTitle(other.title).canonicalKey === candNorm.canonicalKey &&
          other.year > 1900 &&
          candidate.year > 1900 &&
          Math.abs(other.year - candidate.year) > 1
      );
      if (sameTitleDifferentYears.length > 0) {
        return null;
      }
    }

    const ev = evaluateMediaMatch(candidate, syntheticProbe);
    if (ev.autoMerge && ev.confidence >= 88 && ev.confidence > bestConfidence) {
      bestConfidence = ev.confidence;
      bestItem = candidate;
    }
  }

  if (!bestItem) return null;

  const decision = decidePlayback(bestItem.sources, decisionContext);
  return {
    mediaItem: bestItem,
    decision,
    confidence: bestConfidence,
    hasVodFromStart: decision.status === 'ready' && Boolean(decision.recommended),
  };
}
