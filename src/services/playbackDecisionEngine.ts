import type {
  CastilianStatus,
  MediaEditionType,
  ProviderAvailabilityLabel,
  SourceHealthMetric,
  SourceType,
  StreamSource,
  VideoQuality,
} from '../types/media';
import { getQualityScore, isLowQualityStream } from '../utils/qualityRanker';

/**
 * STRICT HIERARCHICAL PROVIDER PRIORITY:
 * 1. PLEX -> 2. IPTV -> 3. STREMIO
 * This order strictly overrides video resolution (e.g. Plex 1080p Castilian > IPTV 4K Castilian).
 */
export const STRICT_PROVIDER_ORDER: readonly SourceType[] = ['plex', 'iptv', 'stremio'] as const;

export interface CastilianDetectionResult {
  status: CastilianStatus;
  isConfirmedCastilian: boolean;
  label: string;
  reason: string;
}

export interface EvaluatedStreamSource {
  source: StreamSource;
  providerRank: number;
  castilian: CastilianDetectionResult;
  isDirectlyPlayable: boolean;
  isAvailable: boolean;
  isCompatible: boolean;
  qualityScore: number;
  stabilityScore: number;
  avgStartMs: number;
  errorCount: number;
  isRecommended: boolean;
}

export interface ProviderSummaryStatus {
  provider: 'plex' | 'iptv' | 'stremio';
  label: 'Plex' | 'IPTV' | 'Stremio';
  status: ProviderAvailabilityLabel;
  bestQuality?: VideoQuality;
  sourceCount: number;
  hasConfirmedCastilian: boolean;
}

export interface PlaybackDecision {
  recommended: EvaluatedStreamSource | null;
  status: 'ready' | 'no_confirmed_castilian' | 'unavailable';
  recommendationText: string;
  warningMessage?: string;
  evaluatedSources: EvaluatedStreamSource[];
  failoverCandidates: EvaluatedStreamSource[];
  providerStatuses: Record<'plex' | 'iptv' | 'stremio', ProviderSummaryStatus>;
}

export interface PlaybackDecisionContext {
  castilianIptvCategories?: Iterable<string>;
  offlineSourceIds?: Set<string>;
  healthBySourceId?: Record<string, SourceHealthMetric>;
  itemTitle?: string;
  iptvGroup?: string;
  stremioVerified?: boolean;
  providerOrder?: readonly SourceType[];
}

// Strict Castilian markers (Spain) — never triggered by generic ESP/SPA/ES/Spanish alone!
const EXPLICIT_CASTILIAN_RE =
  /(?:^|[\s[\]().|/_-])(?:es[-_]?es|castellano|cast(?:\s*es)?|español\s*(?:de\s*)?españa|spanish\s*(?:\(?\s*spain\s*\)?|castilian)|castilian)(?:$|[\s[\]().|/_-])|🇪🇸/i;

const EXPLICIT_LATAM_RE =
  /(?:^|[\s[\]().|/_-])(?:latino|latam|lat|es[-_]?419|es[-_]?mx|es[-_]?ar|es[-_]?co|es[-_]?cl|latin\s*spanish|español\s*latino)(?:$|[\s[\]().|/_-])|🇲🇽|🇦🇷|🇨🇴/i;

const GENERIC_SPANISH_RE =
  /(?:^|[\s[\]().|/_-])(?:esp|spa|es|spanish|español)(?:$|[\s[\]().|/_-])/i;

const FOREIGN_OR_SUB_RE =
  /(?:^|[\s[\]().|/_-])(?:vose|sub\s*es|subtitulado|eng|english|inglés|ingles|en[-_]?us|en[-_]?gb|en|fr|french|francés|de|german|alemán|it|italian|pt|portuguese|jp|japanese|kor|korean)(?:$|[\s[\]().|/_-])/i;

const NORMALIZE_CAT = (value?: string): string =>
  (value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Strictly classifies whether a stream is confirmed Castilian Spanish (Spain, es-ES).
 *
 * Rules:
 * - Confirmed: `es-ES`, `CAST`, `Castellano`, `Español España`, `Spanish Spain`, `Castilian`,
 *   confirmed audio track in es-ES/Castellano, or user-confirmed Castilian IPTV category.
 * - Generic `ESP`, `SPA`, `ES`, `Spanish` WITHOUT regional/audio confirmation => `ambiguous_spanish`
 *   (NOT eligible for automatic selection!).
 * - Latin Spanish, English, VOSE, or unknown => NEVER auto-selected as Castilian.
 */
export function classifyCastilianLanguage(
  source: StreamSource,
  context?: {
    castilianCategorySet?: Set<string>;
    itemTitle?: string;
    iptvGroup?: string;
  }
): CastilianDetectionResult {
  // 1. Explicit pre-verified flag or status
  if (source.confirmedCastilianAudio === true || source.castilianStatus === 'confirmed_castilian') {
    return {
      status: 'confirmed_castilian',
      isConfirmedCastilian: true,
      label: 'Castellano',
      reason: 'Pista de audio confirmada en castellano (es-ES)',
    };
  }

  // 2. Inspect structured audio tracks (Plex / Media3 / FFprobe / Stremio metadata)
  if (Array.isArray(source.audioTracks) && source.audioTracks.length > 0) {
    let sawLatamTrack = false;
    let sawGenericSpanishTrack = false;
    for (const track of source.audioTracks) {
      const combinedTrack = `${track.lang || ''} ${track.label || ''}`.trim();
      if (EXPLICIT_CASTILIAN_RE.test(combinedTrack) && !EXPLICIT_LATAM_RE.test(combinedTrack)) {
        return {
          status: 'confirmed_castilian',
          isConfirmedCastilian: true,
          label: 'Castellano',
          reason: `Pista de audio detectada: ${track.label || track.lang}`,
        };
      }
      if (EXPLICIT_LATAM_RE.test(combinedTrack)) {
        sawLatamTrack = true;
      } else if (GENERIC_SPANISH_RE.test(combinedTrack)) {
        sawGenericSpanishTrack = true;
      }
    }
    if (sawGenericSpanishTrack && !sawLatamTrack) {
      return {
        status: 'ambiguous_spanish',
        isConfirmedCastilian: false,
        label: 'Español sin confirmar',
        reason: 'Etiqueta de pista genérica (ES/SPA/Spanish) sin región España',
      };
    }
    if (sawLatamTrack) {
      return {
        status: 'latam',
        isConfirmedCastilian: false,
        label: 'Español Latino',
        reason: 'Pista en español latino excluida de selección automática',
      };
    }
  }

  // 3. Inspect explicit text markers from language, streamTitle, serverName, itemTitle
  const textBag = [
    source.language || '',
    source.streamTitle || '',
    source.addonName || '',
    context?.itemTitle || '',
  ]
    .filter(Boolean)
    .join(' ');

  const hasExplicitCastilian = EXPLICIT_CASTILIAN_RE.test(textBag);
  const hasExplicitLatam = EXPLICIT_LATAM_RE.test(textBag);

  if (hasExplicitCastilian) {
    return {
      status: 'confirmed_castilian',
      isConfirmedCastilian: true,
      label: 'Castellano',
      reason: 'Etiqueta explícita de castellano de España (es-ES)',
    };
  }

  if (hasExplicitLatam) {
    return {
      status: 'latam',
      isConfirmedCastilian: false,
      label: 'Español Latino',
      reason: 'Fuente en español latino',
    };
  }

  // 4. User-confirmed Castilian IPTV category (only if not explicitly foreign/VOSE/LatAm)
  const categoryCandidate = source.iptvCategory || context?.iptvGroup;
  const hasForeignOnly = FOREIGN_OR_SUB_RE.test(textBag) && !GENERIC_SPANISH_RE.test(textBag);
  if (
    source.sourceType === 'iptv' &&
    categoryCandidate &&
    context?.castilianCategorySet &&
    context.castilianCategorySet.has(NORMALIZE_CAT(categoryCandidate)) &&
    !hasForeignOnly
  ) {
    return {
      status: 'confirmed_castilian',
      isConfirmedCastilian: true,
      label: 'Castellano',
      reason: `Categoría IPTV confirmada como Castellano (${categoryCandidate})`,
    };
  }

  // 5. Generic Spanish tag without regional/audio confirmation -> ambiguous (NOT auto-confirmed!)
  if (GENERIC_SPANISH_RE.test(textBag)) {
    return {
      status: 'ambiguous_spanish',
      isConfirmedCastilian: false,
      label: 'Español sin confirmar',
      reason: 'Etiqueta genérica ESP/SPA/ES sin confirmación de castellano de España',
    };
  }

  // 6. Foreign / VOSE
  if (FOREIGN_OR_SUB_RE.test(textBag)) {
    return {
      status: 'foreign',
      isConfirmedCastilian: false,
      label: /vose|sub/i.test(textBag) ? 'VOSE' : 'Otro idioma',
      reason: 'Idioma distinto de castellano de España',
    };
  }

  return {
    status: 'unknown',
    isConfirmedCastilian: false,
    label: 'Idioma sin confirmar',
    reason: 'Sin información confirmada de audio en castellano',
  };
}

export function getStrictProviderRank(
  sourceType: SourceType,
  providerOrder: readonly SourceType[] = STRICT_PROVIDER_ORDER
): number {
  const idx = providerOrder.indexOf(sourceType);
  return idx === -1 ? 99 : idx;
}

export function getProviderDisplayName(provider: SourceType): string {
  switch (provider) {
    case 'plex':
      return 'Plex';
    case 'iptv':
      return 'IPTV';
    case 'stremio':
      return 'Stremio';
    default:
      return 'Otra fuente';
  }
}

export function getCompactQualityLabel(quality: VideoQuality): string {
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
      return '1080p';
    case '720p':
      return '720p';
    case 'SD':
      return 'SD';
    case 'CAM/TS':
      return 'CAM';
    default:
      return 'HD';
  }
}

function evaluateSingleSource(
  source: StreamSource,
  context: PlaybackDecisionContext,
  castilianCategorySet: Set<string>
): EvaluatedStreamSource {
  const health = context.healthBySourceId?.[source.sourceId];
  const isOffline =
    source.providerOnline === false ||
    Boolean(context.offlineSourceIds?.has(source.sourceId)) ||
    health?.online === false;
  const isAvailable = source.available !== false && !isOffline;
  const isCompatible = source.compatible !== false;
  const isDirectlyPlayable =
    !source.isP2p && Boolean(source.url && /^https?:\/\//i.test(source.url)) && isAvailable && isCompatible;

  const castilian = classifyCastilianLanguage(source, {
    castilianCategorySet,
    itemTitle: context.itemTitle,
    iptvGroup: context.iptvGroup,
  });

  const qualityScore = source.qualityScore ?? getQualityScore(source.quality);
  const stabilityScore = source.stabilityScore ?? health?.stabilityScore ?? 75;
  const avgStartMs = source.avgStartMs ?? health?.avgStartupMs ?? 1200;
  const errorCount = (source.errorCount ?? 0) + (health?.errorCount ?? 0);

  return {
    source,
    providerRank: getStrictProviderRank(source.sourceType, context.providerOrder),
    castilian,
    isDirectlyPlayable,
    isAvailable,
    isCompatible,
    qualityScore: isLowQualityStream(source) ? Math.min(qualityScore, 10) : qualityScore,
    stabilityScore,
    avgStartMs,
    errorCount,
    isRecommended: false,
  };
}

/**
 * Comparator implementing the strict hierarchy:
 * 1. Directly playable & available & compatible
 * 2. Confirmed Castilian Spanish (es-ES)
 * 3. STRICT PROVIDER ORDER: 1. Plex -> 2. IPTV -> 3. Stremio (overrides resolution!)
 * 4. Video quality/resolution within the same provider (4K > 1080p > 720p > SD)
 * 5. Bitrate / direct play
 * 6. Stability
 * 7. Faster startup
 * 8. Fewer historical errors
 */
export function compareEvaluatedSources(a: EvaluatedStreamSource, b: EvaluatedStreamSource): number {
  // 1. Directly playable & available first
  if (a.isDirectlyPlayable !== b.isDirectlyPlayable) {
    return a.isDirectlyPlayable ? -1 : 1;
  }

  // 2. Confirmed Castilian Spanish first (never pick English/LatAm/ambiguous over confirmed Castilian)
  if (a.castilian.isConfirmedCastilian !== b.castilian.isConfirmedCastilian) {
    return a.castilian.isConfirmedCastilian ? -1 : 1;
  }

  // 3. STRICT PROVIDER PRIORITY: Plex (0) -> IPTV (1) -> Stremio (2)
  if (a.providerRank !== b.providerRank) {
    return a.providerRank - b.providerRank;
  }

  // 4. Resolution / quality within the same provider
  if (a.qualityScore !== b.qualityScore) {
    return b.qualityScore - a.qualityScore;
  }

  // 5. Higher bitrate
  const bitrateDiff = (b.source.bitrateMbps || 0) - (a.source.bitrateMbps || 0);
  if (bitrateDiff !== 0) return bitrateDiff;

  // 6. Direct play preferred over transcoding
  const directDiff = Number(b.source.directPlay === true) - Number(a.source.directPlay === true);
  if (directDiff !== 0) return directDiff;

  // 7. Stability score
  if (a.stabilityScore !== b.stabilityScore) {
    return b.stabilityScore - a.stabilityScore;
  }

  // 8. Startup speed (lower ms is better)
  if (a.avgStartMs !== b.avgStartMs) {
    return a.avgStartMs - b.avgStartMs;
  }

  // 9. Lower historical error count
  return a.errorCount - b.errorCount;
}

/**
 * Evaluates all available sources for a movie or episode and produces the single
 * recommended playback decision, failover chain, and exact per-provider status badges.
 */
export function decidePlayback(
  sources: StreamSource[],
  context: PlaybackDecisionContext = {}
): PlaybackDecision {
  const castilianCategorySet = new Set<string>();
  if (context.castilianIptvCategories) {
    for (const cat of context.castilianIptvCategories) {
      const n = NORMALIZE_CAT(cat);
      if (n) castilianCategorySet.add(n);
    }
  }

  // Filter strictly to the 3 supported providers (Plex, IPTV, Stremio)
  const validProviderSources = sources.filter(
    (s) => s.sourceType === 'plex' || s.sourceType === 'iptv' || s.sourceType === 'stremio'
  );

  const evaluated = validProviderSources
    .map((src) => evaluateSingleSource(src, context, castilianCategorySet))
    .sort(compareEvaluatedSources);

  // Recommended source MUST be directly playable, available, compatible AND confirmed Castilian
  const bestCastilian = evaluated.find((e) => e.isDirectlyPlayable && e.castilian.isConfirmedCastilian) || null;
  if (bestCastilian) {
    bestCastilian.isRecommended = true;
  }

  // Failover chain: all directly playable confirmed Castilian sources in strict priority order
  const failoverCandidates = evaluated.filter(
    (e) => e.isDirectlyPlayable && e.castilian.isConfirmedCastilian
  );

  // Build exact status for each of the 3 providers
  const buildProviderStatus = (provider: 'plex' | 'iptv' | 'stremio'): ProviderSummaryStatus => {
    const label = provider === 'plex' ? 'Plex' : provider === 'iptv' ? 'IPTV' : 'Stremio';
    const matching = evaluated.filter((e) => e.source.sourceType === provider);
    if (matching.length === 0) {
      return {
        provider,
        label,
        status: provider === 'stremio' && context.stremioVerified === false ? 'No verificado' : 'No disponible',
        sourceCount: 0,
        hasConfirmedCastilian: false,
      };
    }

    const anyAvailable = matching.some((m) => m.isAvailable);
    if (!anyAvailable) {
      return {
        provider,
        label,
        status: 'Proveedor desconectado',
        bestQuality: matching[0].source.quality,
        sourceCount: matching.length,
        hasConfirmedCastilian: matching.some((m) => m.castilian.isConfirmedCastilian),
      };
    }

    const castilianPlayable = matching.find((m) => m.isDirectlyPlayable && m.castilian.isConfirmedCastilian);
    if (castilianPlayable) {
      return {
        provider,
        label,
        status: 'Disponible',
        bestQuality: castilianPlayable.source.quality,
        sourceCount: matching.length,
        hasConfirmedCastilian: true,
      };
    }

    const otherLangPlayable = matching.find((m) => m.isDirectlyPlayable || m.isAvailable);
    return {
      provider,
      label,
      status: otherLangPlayable ? 'Disponible en otro idioma' : 'No disponible',
      bestQuality: matching[0].source.quality,
      sourceCount: matching.length,
      hasConfirmedCastilian: false,
    };
  };

  const providerStatuses: Record<'plex' | 'iptv' | 'stremio', ProviderSummaryStatus> = {
    plex: buildProviderStatus('plex'),
    iptv: buildProviderStatus('iptv'),
    stremio: buildProviderStatus('stremio'),
  };

  if (bestCastilian) {
    const pName = getProviderDisplayName(bestCastilian.source.sourceType);
    const qLabel = getCompactQualityLabel(bestCastilian.source.quality);
    return {
      recommended: bestCastilian,
      status: 'ready',
      recommendationText: `${pName} · ${qLabel} · Castellano · Recomendada`,
      evaluatedSources: evaluated,
      failoverCandidates,
      providerStatuses,
    };
  }

  const anyAvailable = evaluated.some((e) => e.isDirectlyPlayable || e.isAvailable);
  if (anyAvailable) {
    return {
      recommended: null,
      status: 'no_confirmed_castilian',
      recommendationText: 'No disponible en castellano confirmado',
      warningMessage:
        'No disponible en castellano confirmado. Puedes elegir manualmente otra fuente en «Ver fuentes».',
      evaluatedSources: evaluated,
      failoverCandidates: [],
      providerStatuses,
    };
  }

  return {
    recommended: null,
    status: 'unavailable',
    recommendationText: 'Sin fuentes disponibles ahora mismo',
    warningMessage: 'Ningún proveedor tiene una fuente disponible en este momento.',
    evaluatedSources: evaluated,
    failoverCandidates: [],
    providerStatuses,
  };
}

/**
 * Convenience helper returning StreamSource[] sorted by strict priority (Plex -> IPTV -> Stremio, Castilian first).
 */
export function rankSourcesStrictHierarchy(
  sources: StreamSource[],
  context: PlaybackDecisionContext = {}
): StreamSource[] {
  return decidePlayback(sources, context).evaluatedSources.map((e) => e.source);
}

/**
 * Returns the next failover source after a playback error on `failedSourceId`.
 */
export function getNextFailoverSource(
  decision: PlaybackDecision,
  attemptedSourceIds: Set<string>,
  allowNonCastilianFallback = false
): EvaluatedStreamSource | null {
  const nextCastilian = decision.failoverCandidates.find(
    (c) => !attemptedSourceIds.has(c.source.id)
  );
  if (nextCastilian) return nextCastilian;

  if (allowNonCastilianFallback) {
    return (
      decision.evaluatedSources.find(
        (c) => c.isDirectlyPlayable && !attemptedSourceIds.has(c.source.id)
      ) || null
    );
  }
  return null;
}

/**
 * Determines whether playback position can be preserved safely when failing over
 * or resuming across providers (checks edition match and compatible duration).
 */
export function canPreservePositionAcrossSources(
  fromSource: Pick<StreamSource, 'edition' | 'durationSec'> | undefined,
  toSource: Pick<StreamSource, 'edition' | 'durationSec'> | undefined
): boolean {
  if (!fromSource || !toSource) return true;
  const edA: MediaEditionType = fromSource.edition || 'theatrical';
  const edB: MediaEditionType = toSource.edition || 'theatrical';
  if (edA !== 'unknown' && edB !== 'unknown' && edA !== edB) {
    return false;
  }
  if (
    fromSource.durationSec &&
    toSource.durationSec &&
    fromSource.durationSec > 300 &&
    toSource.durationSec > 300
  ) {
    const diff = Math.abs(fromSource.durationSec - toSource.durationSec);
    const maxAllowed = Math.max(120, Math.min(fromSource.durationSec, toSource.durationSec) * 0.04);
    if (diff > maxAllowed) return false;
  }
  return true;
}

/**
 * Stable playback policy: NEVER interrupt stable playback just because a higher-priority
 * provider comes back online. Only switch if the current stream fails or user requests it.
 */
export function shouldSwitchMidPlayback(state: {
  isPlayingStably: boolean;
  hasFatalError: boolean;
  userRequestedSwitch: boolean;
}): boolean {
  if (state.userRequestedSwitch) return true;
  if (state.hasFatalError) return true;
  return !state.isPlayingStably;
}
