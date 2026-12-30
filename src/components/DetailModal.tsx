import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  Check,
  CheckCircle2,
  ExternalLink,
  Film,
  FolderPlus,
  Layers,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Tv,
  X,
} from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import {
  fetchStremioAddonStreams,
  mergeEpisodesAcrossSources,
} from '../services/availabilityMatcher';
import { fetchMediaDetail, fetchSeriesSeasonEpisodes } from '../services/catalogService';
import { fetchXtreamSeriesEpisodes } from '../services/sourceConnectors';
import { formatDateEs } from '../services/tmdbService';
import type { Episode, MediaItem, StreamSource } from '../types/media';
import { formatDurationMinutes } from '../utils/mediaParsers';
import { sanitizeExternalUrl } from '../utils/sanitizer';
import {
  getCompactQualityBadge,
  getReleaseState,
  getSourceOriginShortName,
  isLowQualityStream,
  rankSourcesQualityFirst,
  splitPlayableAndP2pSources,
} from '../utils/qualityRanker';
import { DetailPanelSkeleton } from './CatalogSkeletons';
import { MediaArtwork, SOURCE_TYPE_META } from './MediaArtwork';

interface DetailModalProps {
  item: MediaItem;
  onClose: () => void;
  onPlay: (item: MediaItem, source?: StreamSource, episode?: Episode) => void;
  onOpenSettings: () => void;
}

export const DetailModal: React.FC<DetailModalProps> = ({
  item,
  onClose,
  onPlay,
  onOpenSettings,
}) => {
  const {
    state,
    hasTmdbKey,
    activeProfile,
    matchItemSources,
    registerCatalogItem,
    enrichMediaItem,
    toggleWatchlist,
    toggleWatchedMedia,
    toggleWatchedEpisode,
    markSeasonWatched,
    createCollection,
    toggleMediaInCollection,
  } = useMediaStore();

  const [detailItem, setDetailItem] = useState<MediaItem>(item);
  const [detailLoading, setDetailLoading] = useState(!item.detailLoaded);
  const [seasonLoading, setSeasonLoading] = useState(false);
  const [xtreamEpisodesLoading, setXtreamEpisodesLoading] = useState(false);
  const [xtreamEpisodesError, setXtreamEpisodesError] = useState<string | null>(null);
  const [stremioStreams, setStremioStreams] = useState<StreamSource[]>([]);
  const [scanningSources, setScanningSources] = useState(false);
  const [collectionMenuOpen, setCollectionMenuOpen] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState('');

  // Reset when item changes
  useEffect(() => {
    setDetailItem(item);
    setStremioStreams([]);
  }, [item]);

  const seasonTabs = useMemo(() => {
    if (detailItem.seasons && detailItem.seasons.length > 0) {
      return detailItem.seasons.map((s) => ({
        seasonNumber: s.seasonNumber,
        label: s.name || `Temporada ${s.seasonNumber}`,
      }));
    }
    if (!detailItem.episodes?.length) return [];
    return Array.from(new Set(detailItem.episodes.map((e) => e.seasonNumber)))
      .sort((a, b) => a - b)
      .map((sNum) => {
        const epWithName = detailItem.episodes?.find((e) => e.seasonNumber === sNum && e.seasonName);
        return {
          seasonNumber: sNum,
          label: epWithName?.seasonName || `Temporada ${sNum}`,
        };
      });
  }, [detailItem.seasons, detailItem.episodes]);

  const seasons = useMemo(() => seasonTabs.map((t) => t.seasonNumber), [seasonTabs]);

  const [selectedSeason, setSelectedSeason] = useState<number>(seasons[0] || 1);

  useEffect(() => {
    if (seasons.length > 0 && !seasons.includes(selectedSeason)) {
      setSelectedSeason(seasons[0]);
    }
  }, [seasons, selectedSeason]);

  // Lazily load additional TMDB seasons in Spanish when the user switches season tabs
  useEffect(() => {
    if (detailItem.kind !== 'series' || !detailItem.tmdbId || !hasTmdbKey) return;
    const alreadyHasSeason = (detailItem.episodes || []).some((e) => e.seasonNumber === selectedSeason);
    const alreadyAttempted = (detailItem.loadedSeasonNumbers || []).includes(selectedSeason);
    if (alreadyHasSeason || alreadyAttempted) return;

    let active = true;
    setSeasonLoading(true);
    void fetchSeriesSeasonEpisodes(
      detailItem.tmdbId,
      selectedSeason,
      detailItem.id,
      {
        tmdbApiKey: state.settings.tmdbApiKey,
        region: state.settings.region,
        language: state.settings.language,
      },
      detailItem.backdrop,
      detailItem.durationMinutes || 45
    ).then((res) => {
      if (!active) return;
      setSeasonLoading(false);
      if (!res) return;
      setDetailItem((prev) => {
        const mergedEpisodes = mergeEpisodesAcrossSources(
          prev.episodes,
          res.episodes,
          state.settings.sourcePriority
        );
        const updated: MediaItem = {
          ...prev,
          episodes: mergedEpisodes,
          loadedSeasonNumbers: Array.from(new Set([...(prev.loadedSeasonNumbers || []), selectedSeason])),
          seasons: prev.seasons?.map((s) =>
            s.seasonNumber === selectedSeason ? { ...s, name: res.seasonName } : s
          ),
        };
        registerCatalogItem(updated);
        return updated;
      });
    });

    return () => {
      active = false;
    };
  }, [
    detailItem.kind,
    detailItem.tmdbId,
    detailItem.id,
    detailItem.backdrop,
    detailItem.durationMinutes,
    detailItem.episodes,
    detailItem.loadedSeasonNumbers,
    selectedSeason,
    hasTmdbKey,
    state.settings.tmdbApiKey,
    state.settings.region,
    state.settings.language,
    registerCatalogItem,
  ]);

  // Lazily load Xtream Codes IPTV Series seasons & episodes on demand (`action=get_series_info`)
  useEffect(() => {
    const meta = detailItem.xtreamSeriesMeta;
    if (detailItem.kind !== 'series' || !meta) return;
    if (detailItem.episodes && detailItem.episodes.length > 0) return;

    let active = true;
    setXtreamEpisodesLoading(true);
    setXtreamEpisodesError(null);

    void fetchXtreamSeriesEpisodes(meta)
      .then((res) => {
        if (!active) return;
        setXtreamEpisodesLoading(false);
        if (!res || res.episodes.length === 0) {
          setXtreamEpisodesError('No se encontraron episodios disponibles en el servidor IPTV.');
          return;
        }
        setDetailItem((prev) => {
          const mergedEpisodes = mergeEpisodesAcrossSources(
            prev.episodes,
            res.episodes,
            state.settings.sourcePriority
          );
          const updated: MediaItem = {
            ...prev,
            seasons: res.seasons.length > 0 ? res.seasons : prev.seasons,
            episodes: mergedEpisodes,
            synopsis: res.synopsis || prev.synopsis,
            backdrop: res.backdrop || prev.backdrop,
            cast: res.cast && res.cast.length > 0 ? res.cast : prev.cast,
            director: res.director || prev.director,
          };
          registerCatalogItem(updated);
          enrichMediaItem(updated.id, {
            seasons: updated.seasons,
            episodes: updated.episodes,
            synopsis: updated.synopsis,
            backdrop: updated.backdrop,
            cast: updated.cast,
            director: updated.director,
          });
          return updated;
        });
      })
      .catch(() => {
        if (!active) return;
        setXtreamEpisodesLoading(false);
        setXtreamEpisodesError('Error cargando los episodios de esta serie IPTV.');
      });

    return () => {
      active = false;
    };
  }, [detailItem.id, detailItem.kind, detailItem.xtreamSeriesMeta, detailItem.episodes, registerCatalogItem, enrichMediaItem]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const sortedEpisodes = useMemo(() => {
    if (!detailItem.episodes?.length) return [];
    return [...detailItem.episodes].sort(
      (a, b) => a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber
    );
  }, [detailItem.episodes]);

  const allSeriesEpisodeIds = useMemo(
    () => sortedEpisodes.map((e) => e.id),
    [sortedEpisodes]
  );

  const nextEpisode = useMemo(() => {
    if (!sortedEpisodes.length) return undefined;
    const unwatched = sortedEpisodes.find((ep) => !activeProfile.watchedEpisodeIds.includes(ep.id));
    return unwatched || sortedEpisodes[0];
  }, [sortedEpisodes, activeProfile.watchedEpisodeIds]);

  const scanAllSources = useCallback(
    async (target: MediaItem, forceRefresh = false) => {
      setScanningSources(true);
      try {
        const stremioAddons = state.sources.filter((s) => s.type === 'stremio' && s.enabled);
        if (stremioAddons.length > 0 && (target.imdbId || target.id.startsWith('tt'))) {
          const foundStreams = await fetchStremioAddonStreams(
            target,
            stremioAddons,
            state.settings.corsProxyUrl,
            {
              episode: target.kind === 'series' ? nextEpisode : undefined,
              sourcePriority: state.settings.sourcePriority,
              forceRefresh,
            }
          );
          setStremioStreams(foundStreams);
        } else {
          setStremioStreams([]);
        }
      } finally {
        setScanningSources(false);
      }
    },
    [state.sources, state.settings.corsProxyUrl, state.settings.sourcePriority, nextEpisode]
  );

  // Lazy-fetch real full metadata (TMDB / Cinemeta, 24h cache) + scan Stremio addons (30m cache)
  useEffect(() => {
    let active = true;

    (async () => {
      setDetailLoading(true);
      try {
        const enriched = await fetchMediaDetail(item, {
          tmdbApiKey: state.settings.tmdbApiKey,
          region: state.settings.region,
          language: state.settings.language,
        });
        if (!active) return;
        setDetailItem(enriched);
        registerCatalogItem(enriched);
        setDetailLoading(false);
        await scanAllSources(enriched, false);
      } catch {
        if (!active) return;
        setDetailLoading(false);
        await scanAllSources(item, false);
      }
    })();

    return () => {
      active = false;
    };
  }, [item, state.settings.tmdbApiKey, state.settings.region, state.settings.language, registerCatalogItem, scanAllSources]);

  const handleRescan = async () => {
    setDetailLoading(true);
    try {
      const refreshed = await fetchMediaDetail(
        detailItem,
        {
          tmdbApiKey: state.settings.tmdbApiKey,
          region: state.settings.region,
          language: state.settings.language,
        },
        true
      );
      setDetailItem(refreshed);
      registerCatalogItem(refreshed);
      await scanAllSources(refreshed, true);
    } finally {
      setDetailLoading(false);
    }
  };

  // Combine local matched sources (Plex, IPTV VOD, Catálogo Propio) + live Stremio addon streams,
  // strictly ranked by quality first, breaking ties via user's configurable sourcePriority
  const rankedSources = useMemo(() => {
    const localMatched = matchItemSources(detailItem);
    const merged: StreamSource[] = [];
    const seen = new Set<string>();

    const pushSource = (src: StreamSource) => {
      // Never treat Xtream series catalog marker stub (`xtream-series://`) as a direct video URL
      if (src.url.startsWith('xtream-series://')) return;
      const key = src.isP2p ? `p2p::${src.infoHash || src.id}` : `${src.sourceId}::${src.url}`;
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(src);
      }
    };

    for (const s of localMatched) pushSource(s);
    if (detailItem.kind === 'series' && nextEpisode?.sources?.length) {
      for (const s of nextEpisode.sources) pushSource(s);
    }
    for (const st of stremioStreams) pushSource(st);

    return rankSourcesQualityFirst(merged, state.settings.sourcePriority);
  }, [detailItem, nextEpisode, matchItemSources, stremioStreams, state.settings.sourcePriority]);

  const { playable: playableSources, p2p: p2pSources } = useMemo(
    () => splitPlayableAndP2pSources(rankedSources),
    [rankedSources]
  );

  const winningSource = playableSources[0];
  const releaseState = useMemo(() => getReleaseState(detailItem.releaseDate), [detailItem.releaseDate]);

  // Determine exact Plex Discover visual state: C (Upcoming), A (Available playable), B (Unavailable)
  const visualState: 'upcoming' | 'available' | 'unavailable' = releaseState.isUpcoming
    ? 'upcoming'
    : playableSources.length > 0
    ? 'available'
    : 'unavailable';

  const inWatchlist = activeProfile.watchlistIds.includes(detailItem.id);
  const isWatched = activeProfile.watchedMediaIds.includes(detailItem.id);
  const progress = activeProfile.progress[detailItem.id];

  const watchedEpisodesCount = useMemo(
    () =>
      sortedEpisodes.filter((ep) => activeProfile.watchedEpisodeIds.includes(ep.id)).length,
    [sortedEpisodes, activeProfile.watchedEpisodeIds]
  );

  // Unified platform summary across Plex, Stremio, and IPTV (with highest quality per platform)
  const ecosystemAvailability = useMemo(() => {
    const platforms: Array<{
      type: 'plex' | 'stremio' | 'iptv';
      label: string;
      color: string;
      configured: boolean;
      bestPlayable?: StreamSource;
      totalCount: number;
      p2pCount: number;
    }> = [
      {
        type: 'plex',
        label: 'Plex',
        color: SOURCE_TYPE_META.plex.color,
        configured: state.sources.some((s) => s.type === 'plex' && s.enabled),
        totalCount: 0,
        p2pCount: 0,
      },
      {
        type: 'stremio',
        label: 'Stremio',
        color: SOURCE_TYPE_META.stremio.color,
        configured: state.sources.some((s) => s.type === 'stremio' && s.enabled),
        totalCount: 0,
        p2pCount: 0,
      },
      {
        type: 'iptv',
        label: 'IPTV',
        color: SOURCE_TYPE_META.iptv.color,
        configured: state.sources.some((s) => s.type === 'iptv' && s.enabled),
        totalCount: 0,
        p2pCount: 0,
      },
    ];

    for (const p of platforms) {
      const matchingPlayable = playableSources.filter((s) => s.sourceType === p.type);
      const matchingP2p = p2pSources.filter((s) => s.sourceType === p.type);
      p.bestPlayable = matchingPlayable[0];
      p.totalCount = matchingPlayable.length + matchingP2p.length;
      p.p2pCount = matchingP2p.length;
    }

    return platforms;
  }, [state.sources, playableSources, p2pSources]);

  const seasonEpisodes = useMemo(
    () => sortedEpisodes.filter((e) => e.seasonNumber === selectedSeason),
    [sortedEpisodes, selectedSeason]
  );

  const allSeasonWatched = useMemo(
    () =>
      seasonEpisodes.length > 0 &&
      seasonEpisodes.every((ep) => activeProfile.watchedEpisodeIds.includes(ep.id)),
    [seasonEpisodes, activeProfile.watchedEpisodeIds]
  );

  const providers = detailItem.watchProviders;
  const hasAnyOfficialProvider = Boolean(
    providers && (providers.flatrate.length > 0 || providers.rent.length > 0 || providers.buy.length > 0)
  );

  const handleCreateAndAssignCollection = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newCollectionName.trim();
    if (!clean) return;
    const id = createCollection(clean);
    if (id) {
      toggleMediaInCollection(id, detailItem.id);
      setNewCollectionName('');
    }
  };

  const renderRecommendedCtaLabel = () => {
    if (!winningSource) return 'Reproducir';
    const origin = winningSource.serverName || getSourceOriginShortName(winningSource.sourceType);
    const qualityBadge = getCompactQualityBadge(winningSource.quality);
    return `Recomendado: Ver en ${origin} · ${qualityBadge}`;
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Ficha de ${detailItem.title}`}
      className="fixed inset-0 z-50 flex items-center justify-center p-0 sm:p-6 bg-black/80 backdrop-blur-md overflow-y-auto"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="relative w-full max-w-5xl bg-[#0E121B] sm:rounded-2xl border border-white/10 shadow-2xl overflow-hidden my-auto max-h-[94vh] flex flex-col">
        {/* Close button */}
        <button
          type="button"
          onClick={onClose}
          aria-label="Cerrar ficha"
          className="absolute top-4 right-4 z-30 w-10 h-10 rounded-full bg-black/60 hover:bg-black/85 backdrop-blur-md border border-white/15 flex items-center justify-center text-white transition-colors cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="overflow-y-auto">
          {/* Panoramic Hero Header */}
          <div className="relative min-h-[280px] sm:min-h-[340px] flex items-end overflow-hidden">
            <div className="absolute inset-0">
              <MediaArtwork
                src={detailItem.backdrop || detailItem.poster}
                alt={detailItem.title}
                title={detailItem.title}
                palette={detailItem.artworkPalette}
                variant="backdrop"
                showTitleOnFallback={false}
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#0E121B] via-[#0E121B]/75 to-black/30" />
              <div
                className="absolute inset-0 opacity-35 pointer-events-none"
                style={{
                  background: `radial-gradient(circle at 20% 25%, ${detailItem.ambientColor}55, transparent 60%)`,
                }}
              />
            </div>

            <div className="relative z-10 w-full p-6 sm:p-8 pt-16">
              {/* STATE C: Upcoming Countdown Banner */}
              {visualState === 'upcoming' && (
                <div className="inline-flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-xl bg-amber-400/15 border border-amber-400/40 text-amber-200 text-xs font-semibold mb-3">
                  <CalendarClock className="w-4 h-4 text-amber-300" />
                  <span>{releaseState.countdownBanner}</span>
                  {releaseState.formattedDateEs && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-amber-100">Se estrena el {releaseState.formattedDateEs}</span>
                    </>
                  )}
                </div>
              )}

              {/* STATE A: Best Quality Recommended Badge */}
              {visualState === 'available' && winningSource && (
                <div className="inline-flex items-center gap-2 text-xs font-medium text-emerald-300 mb-2.5">
                  {isLowQualityStream(winningSource) ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-400/35 text-amber-200">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      <span>Única fuente detectada en baja calidad ({winningSource.quality})</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-400/35 text-emerald-200">
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>
                        Recomendada por mayor calidad disponible ({winningSource.quality})
                      </span>
                    </span>
                  )}
                </div>
              )}

              {/* Clean metadata strip */}
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-300 mb-2">
                <span className="font-semibold text-white">
                  {detailItem.kind === 'series' ? 'Serie' : 'Película'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{detailItem.year}</span>
                {detailItem.durationMinutes > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {formatDurationMinutes(detailItem.durationMinutes)}
                    </span>
                  </>
                )}
                {detailItem.rating > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-amber-400 font-mono tabular-nums">
                      ★ {detailItem.rating.toFixed(1)}
                    </span>
                  </>
                )}
                {detailItem.statusLabel && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-sky-200 font-medium">{detailItem.statusLabel}</span>
                  </>
                )}
                {detailItem.imdbId && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono text-slate-400">{detailItem.imdbId}</span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <span>{detailItem.ageRating}</span>
                {isWatched && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1 text-emerald-300 font-semibold">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Visto</span>
                    </span>
                  </>
                )}
                {!isWatched && detailItem.kind === 'series' && watchedEpisodesCount > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-emerald-300 font-mono tabular-nums">
                      {watchedEpisodesCount}/{sortedEpisodes.length} vistos
                    </span>
                  </>
                )}
              </div>

              <h2 className="font-display text-2xl sm:text-4xl font-extrabold text-white tracking-tight mb-3">
                {detailItem.title}
              </h2>

              {/* Unified Plex · Stremio · IPTV Availability Matrix */}
              {visualState !== 'upcoming' && (
                <div
                  data-testid="unified-ecosystem-bar"
                  className="flex flex-wrap items-center gap-2 mb-4"
                >
                  {ecosystemAvailability.map((eco) => {
                    const isRecommended =
                      Boolean(winningSource) && eco.bestPlayable?.id === winningSource?.id;
                    const available = eco.totalCount > 0;
                    const bestQuality = eco.bestPlayable
                      ? getCompactQualityBadge(eco.bestPlayable.quality)
                      : eco.p2pCount > 0
                        ? 'P2P'
                        : null;

                    return (
                      <button
                        key={eco.type}
                        type="button"
                        disabled={!eco.bestPlayable}
                        onClick={() => {
                          if (eco.bestPlayable) {
                            onPlay(
                              detailItem,
                              eco.bestPlayable,
                              detailItem.kind === 'series' ? nextEpisode : undefined
                            );
                          }
                        }}
                        className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs transition-colors ${
                          isRecommended
                            ? 'bg-emerald-500/15 border-emerald-400/45 text-white cursor-pointer hover:bg-emerald-500/25'
                            : available
                              ? 'bg-white/[0.07] border-white/15 text-slate-100 cursor-pointer hover:bg-white/[0.14]'
                              : 'bg-black/35 border-white/[0.07] text-slate-500 cursor-default'
                        }`}
                      >
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: available ? eco.color : '#475569' }}
                        />
                        <span className="font-semibold">{eco.label}</span>
                        <span className="font-mono text-[11px] tabular-nums">
                          {scanningSources && eco.type === 'stremio' && !available
                            ? 'Buscando...'
                            : bestQuality
                              ? `${bestQuality}${eco.totalCount > 1 ? ` (${eco.totalCount})` : ''}`
                              : eco.configured
                                ? 'No disp.'
                                : 'Sin conectar'}
                        </span>
                        {isRecommended && (
                          <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-300">
                            ★ Mejor
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Primary CTA Row tailored per visual state */}
              <div className="flex flex-wrap items-center gap-2.5">
                {visualState === 'available' && winningSource && (
                  <button
                    type="button"
                    onClick={() =>
                      onPlay(
                        detailItem,
                        winningSource,
                        detailItem.kind === 'series' ? nextEpisode : undefined
                      )
                    }
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-white text-[#090B10] font-semibold text-sm hover:bg-slate-200 transition-colors cursor-pointer"
                  >
                    <Play className="w-4 h-4 fill-current shrink-0" />
                    <span>
                      {progress && !progress.completed ? 'Continuar · ' : ''}
                      {detailItem.kind === 'series' && nextEpisode
                        ? `T${nextEpisode.seasonNumber}E${nextEpisode.episodeNumber} · `
                        : ''}
                      {renderRecommendedCtaLabel()}
                    </span>
                  </button>
                )}

                {visualState === 'upcoming' && (
                  <>
                    <button
                      type="button"
                      onClick={() => toggleWatchlist(detailItem.id)}
                      className={`inline-flex items-center gap-2 px-5 py-2.5 rounded-xl font-semibold text-sm transition-colors cursor-pointer ${
                        inWatchlist
                          ? 'bg-sky-500 text-[#090B10] hover:bg-sky-400'
                          : 'bg-white text-[#090B10] hover:bg-slate-200'
                      }`}
                    >
                      {inWatchlist ? <Check className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
                      <span>{inWatchlist ? 'Siguiendo estreno en Mi Lista' : 'Guardar en Mi Lista'}</span>
                    </button>

                    {sanitizeExternalUrl(detailItem.trailerUrl) && (
                      <a
                        href={sanitizeExternalUrl(detailItem.trailerUrl)!}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/[0.1] hover:bg-white/[0.16] text-white border border-white/15 text-sm font-medium transition-colors"
                      >
                        <Film className="w-4 h-4" />
                        <span>Ver tráiler</span>
                        <ExternalLink className="w-3.5 h-3.5 opacity-70" />
                      </a>
                    )}
                  </>
                )}

                {visualState === 'unavailable' && (
                  <>
                    <button
                      type="button"
                      onClick={() => toggleWatchlist(detailItem.id)}
                      className={`inline-flex items-center gap-2 px-5 py-2.5 rounded-xl font-semibold text-sm transition-colors cursor-pointer ${
                        inWatchlist
                          ? 'bg-sky-500 text-[#090B10] hover:bg-sky-400'
                          : 'bg-white text-[#090B10] hover:bg-slate-200'
                      }`}
                    >
                      {inWatchlist ? <Check className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
                      <span>{inWatchlist ? 'En Mi Lista' : 'Guardar en Mi Lista'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleRescan()}
                      disabled={scanningSources || detailLoading}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] text-white border border-white/15 text-sm font-medium transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-4 h-4 ${scanningSources ? 'animate-spin' : ''}`} />
                      <span>{scanningSources ? 'Escaneando...' : 'Reescanear fuentes'}</span>
                    </button>

                    {detailItem.trailerUrl && (
                      <a
                        href={detailItem.trailerUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 border border-white/10 text-sm font-medium transition-colors"
                      >
                        <Film className="w-4 h-4" />
                        <span>Tráiler</span>
                      </a>
                    )}
                  </>
                )}

                {/* Secondary universal controls */}
                {visualState === 'available' && (
                  <button
                    type="button"
                    onClick={() => toggleWatchlist(detailItem.id)}
                    className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border text-sm font-medium transition-colors cursor-pointer ${
                      inWatchlist
                        ? 'bg-sky-500/20 border-sky-400/40 text-sky-100'
                        : 'bg-white/[0.07] border-white/10 text-white hover:bg-white/[0.13]'
                    }`}
                  >
                    {inWatchlist ? <Check className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
                    <span>{inWatchlist ? 'En Mi Lista' : 'Mi Lista'}</span>
                  </button>
                )}

                {visualState !== 'upcoming' && (
                  <button
                    type="button"
                    onClick={() => toggleWatchedMedia(detailItem.id)}
                    className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border text-sm font-medium transition-colors cursor-pointer ${
                      isWatched
                        ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-100'
                        : 'bg-white/[0.07] border-white/10 text-slate-200 hover:bg-white/[0.13]'
                    }`}
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{isWatched ? 'Visto' : 'Marcar visto'}</span>
                  </button>
                )}

                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setCollectionMenuOpen((v) => !v)}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/[0.07] hover:bg-white/[0.13] border border-white/10 text-slate-200 text-sm font-medium transition-colors cursor-pointer"
                  >
                    <FolderPlus className="w-4 h-4" />
                    <span>Colecciones</span>
                  </button>

                  {collectionMenuOpen && (
                    <div className="absolute left-0 sm:right-0 sm:left-auto mt-2 w-64 rounded-xl bg-[#121620] border border-white/15 shadow-2xl p-3 z-30">
                      <div className="text-xs font-medium text-slate-400 mb-2">Añadir a colección</div>
                      <div className="space-y-1 max-h-40 overflow-y-auto mb-2.5">
                        {activeProfile.collections.map((col) => {
                          const has = col.mediaIds.includes(detailItem.id);
                          return (
                            <button
                              key={col.id}
                              type="button"
                              onClick={() => toggleMediaInCollection(col.id, detailItem.id)}
                              className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs text-slate-200 hover:bg-white/10 transition-colors"
                            >
                              <span className="truncate">{col.name}</span>
                              {has && <Check className="w-3.5 h-3.5 text-sky-400 shrink-0" />}
                            </button>
                          );
                        })}
                        {activeProfile.collections.length === 0 && (
                          <div className="text-xs text-slate-500 py-1">Aún no tienes colecciones.</div>
                        )}
                      </div>
                      <form onSubmit={handleCreateAndAssignCollection} className="flex gap-1.5">
                        <input
                          type="text"
                          value={newCollectionName}
                          onChange={(e) => setNewCollectionName(e.target.value)}
                          placeholder="Nueva colección..."
                          className="flex-1 min-w-0 bg-black/40 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder:text-slate-500"
                        />
                        <button
                          type="submit"
                          className="px-2.5 py-1.5 rounded-lg bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200"
                        >
                          Crear
                        </button>
                      </form>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Body Grid */}
          <div className="p-6 sm:p-8 grid grid-cols-1 lg:grid-cols-3 gap-8">
            {/* Left 2 cols: Synopsis, Metadata, Official Watch Providers (if needed), Episodes */}
            <div className="lg:col-span-2 space-y-6">
              <div>
                <div className="flex flex-wrap items-center gap-2 mb-2">
                  <h3 className="font-display text-sm font-semibold text-slate-300">Sinopsis</h3>
                  {detailItem.synopsisMissingEs && (
                    <span className="text-[11px] text-slate-400 italic">
                      (Sin sinopsis en castellano)
                    </span>
                  )}
                </div>
                {detailLoading && !detailItem.synopsis ? (
                  <div className="space-y-2 animate-pulse">
                    <div className="h-4 w-full rounded bg-white/10" />
                    <div className="h-4 w-5/6 rounded bg-white/[0.07]" />
                  </div>
                ) : (
                  <p className="text-sm sm:text-base text-slate-200 leading-relaxed">
                    {detailItem.synopsis || 'Sin sinopsis disponible todavía.'}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3 border-t border-white/[0.08]">
                <div>
                  <div className="text-xs text-slate-400 mb-1">Géneros</div>
                  <div className="text-sm text-slate-200">{detailItem.genres.join(' · ')}</div>
                </div>
                {releaseState.formattedDateEs && (
                  <div>
                    <div className="text-xs text-slate-400 mb-1">Fecha de estreno</div>
                    <div className="text-sm text-slate-200">{releaseState.formattedDateEs}</div>
                  </div>
                )}
                {detailItem.director && (
                  <div>
                    <div className="text-xs text-slate-400 mb-1">Dirección</div>
                    <div className="text-sm text-slate-200">{detailItem.director}</div>
                  </div>
                )}
                {detailItem.cast.length > 0 && (
                  <div className="sm:col-span-2">
                    <div className="text-xs text-slate-400 mb-1">Reparto principal</div>
                    <div className="text-sm text-slate-200">{detailItem.cast.join(', ')}</div>
                  </div>
                )}
              </div>

              {/* STATE B (or informational): Dónde verla en plataformas oficiales */}
              {visualState !== 'upcoming' && (
                <div className="pt-4 border-t border-white/[0.08]">
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <h3 className="font-display text-sm font-semibold text-white flex items-center gap-2">
                      <Tv className="w-4 h-4 text-sky-400" />
                      <span>
                        Dónde verla en plataformas oficiales ({state.settings.region || 'ES'})
                      </span>
                    </h3>
                    {providers?.link && (
                      <a
                        href={providers.link}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs text-sky-300 hover:text-white inline-flex items-center gap-1"
                      >
                        <span>JustWatch / TMDB</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>

                  {!hasTmdbKey ? (
                    <div className="p-4 rounded-xl bg-[#121620] border border-white/[0.08] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <p className="text-xs text-slate-300 leading-relaxed">
                        Conecta una API Key gratuita de TMDB en Ajustes para consultar en qué plataformas oficiales
                        (Netflix, Prime Video, Disney+, Apple TV+, Max...) está disponible en tu país.
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenSettings();
                        }}
                        className="px-3.5 py-2 rounded-lg bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Conectar TMDB gratis para ver en qué plataformas está
                      </button>
                    </div>
                  ) : detailLoading ? (
                    <div className="h-16 rounded-xl bg-[#121620] border border-white/[0.06] animate-pulse" />
                  ) : hasAnyOfficialProvider && providers ? (
                    <div className="space-y-3 p-4 rounded-xl bg-[#121620] border border-white/[0.08]">
                      {[
                        { label: 'Suscripción', list: providers.flatrate },
                        { label: 'Alquiler', list: providers.rent },
                        { label: 'Compra', list: providers.buy },
                      ]
                        .filter((group) => group.list.length > 0)
                        .map((group) => (
                          <div key={group.label}>
                            <div className="text-[11px] font-medium text-slate-400 mb-2">
                              {group.label}
                            </div>
                            <div className="flex flex-wrap items-center gap-2.5">
                              {group.list.map((prov) => (
                                <div
                                  key={`${group.label}-${prov.providerId}`}
                                  className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-white/[0.05] border border-white/[0.08]"
                                >
                                  {prov.logoUrl && (
                                    <img
                                      src={prov.logoUrl}
                                      alt={prov.providerName}
                                      loading="lazy"
                                      className="w-6 h-6 rounded-md object-cover"
                                    />
                                  )}
                                  <span className="text-xs font-medium text-slate-100">
                                    {prov.providerName}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        ))}
                    </div>
                  ) : (
                    <div className="p-4 rounded-xl bg-[#121620] border border-white/[0.08] text-xs text-slate-400">
                      Todavía no figura disponible en plataformas oficiales de streaming, alquiler o compra en{' '}
                      <span className="text-slate-200 font-medium">{state.settings.region || 'ES'}</span>.
                    </div>
                  )}
                </div>
              )}

              {/* Episodes list for Series (including lazy Xtream IPTV series loading) */}
              {detailItem.kind === 'series' && (seasonTabs.length > 0 || xtreamEpisodesLoading || xtreamEpisodesError) && (
                <div className="pt-4 border-t border-white/[0.08]">
                  <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                    <div className="flex items-center gap-3">
                      <h3 className="font-display text-base font-bold text-white">Episodios</h3>
                      {seasonEpisodes.length > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            markSeasonWatched(
                              detailItem.id,
                              seasonEpisodes.map((e) => e.id),
                              allSeriesEpisodeIds
                            )
                          }
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                            allSeasonWatched
                              ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300'
                              : 'bg-white/[0.05] border-white/10 text-slate-300 hover:text-white hover:bg-white/10'
                          }`}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>{allSeasonWatched ? 'Temporada vista' : 'Marcar temporada vista'}</span>
                        </button>
                      )}
                    </div>
                    {seasonTabs.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 bg-[#121620] p-1 rounded-lg border border-white/[0.08]">
                        {seasonTabs.slice(0, 20).map((s) => (
                          <button
                            key={s.seasonNumber}
                            type="button"
                            onClick={() => setSelectedSeason(s.seasonNumber)}
                            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                              selectedSeason === s.seasonNumber
                                ? 'bg-white text-[#090B10]'
                                : 'text-slate-300 hover:text-white'
                            }`}
                          >
                            {s.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {(seasonLoading || xtreamEpisodesLoading) && seasonEpisodes.length === 0 ? (
                    <div className="space-y-3">
                      {xtreamEpisodesLoading && (
                        <div className="text-xs text-sky-300 flex items-center gap-2">
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          <span>Cargando temporadas y episodios desde IPTV...</span>
                        </div>
                      )}
                      <div className="space-y-3 animate-pulse">
                        {[1, 2, 3].map((k) => (
                          <div key={k} className="h-24 rounded-xl bg-[#121620] border border-white/[0.06]" />
                        ))}
                      </div>
                    </div>
                  ) : xtreamEpisodesError && seasonEpisodes.length === 0 ? (
                    <div className="p-4 rounded-xl bg-[#121620] border border-white/[0.08] text-xs text-slate-300">
                      {xtreamEpisodesError}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {seasonEpisodes.map((ep) => {
                        const epWatched = activeProfile.watchedEpisodeIds.includes(ep.id);
                        const epProg = progress?.episodeId === ep.id ? progress : undefined;
                        const epPct =
                          epProg && epProg.durationSec > 0
                            ? Math.min(100, Math.round((epProg.currentTimeSec / epProg.durationSec) * 100))
                            : 0;
                        const playableEpSource = ep.sources[0] || winningSource;
                        const epDateEs = ep.releaseDate ? formatDateEs(ep.releaseDate) : '';

                        return (
                          <div
                            key={ep.id}
                            className="flex flex-col sm:flex-row gap-3.5 p-3 rounded-xl bg-[#121620] border border-white/[0.08] hover:border-white/20 transition-colors"
                          >
                            <div className="relative w-full sm:w-44 aspect-video rounded-lg overflow-hidden shrink-0 bg-[#090B10]">
                              <MediaArtwork
                                src={ep.thumbnail || detailItem.backdrop}
                                alt={ep.title}
                                title={`E${ep.episodeNumber}`}
                                palette={ep.artworkPalette || detailItem.artworkPalette}
                                variant="thumb"
                                showTitleOnFallback={false}
                              />
                              {playableEpSource && (
                                <button
                                  type="button"
                                  onClick={() => onPlay(detailItem, playableEpSource, ep)}
                                  aria-label={`Reproducir episodio ${ep.episodeNumber}`}
                                  className="absolute inset-0 bg-black/35 hover:bg-black/15 flex items-center justify-center transition-colors cursor-pointer"
                                >
                                  <span className="w-9 h-9 rounded-full bg-white/95 text-[#090B10] flex items-center justify-center">
                                    <Play className="w-4 h-4 fill-current ml-0.5" />
                                  </span>
                                </button>
                              )}
                              {epPct > 0 && (
                                <div className="absolute bottom-0 inset-x-0 h-1 bg-white/25">
                                  <div className="h-full bg-sky-400" style={{ width: `${epPct}%` }} />
                                </div>
                              )}
                            </div>

                            <div className="flex-1 min-w-0 flex flex-col justify-between">
                              <div>
                                <div className="flex items-start justify-between gap-2">
                                  <div className="font-display text-sm font-semibold text-white">
                                    {ep.episodeNumber}. {ep.title}
                                  </div>
                                  <span className="font-mono text-xs text-slate-400 shrink-0 tabular-nums">
                                    {ep.durationMinutes} min
                                  </span>
                                </div>
                                <p className="text-xs text-slate-400 mt-1 line-clamp-2">
                                  {ep.synopsis || '(Sin sinopsis en castellano)'}
                                </p>
                              </div>

                              <div className="flex items-center justify-between gap-2 mt-2.5">
                                <span className="text-[11px] text-slate-400">
                                  {playableEpSource
                                    ? `${playableEpSource.serverName} (${playableEpSource.quality})`
                                    : epDateEs || 'Sin fuente vinculada'}
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    toggleWatchedEpisode(detailItem.id, ep.id, allSeriesEpisodeIds)
                                  }
                                  className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
                                    epWatched
                                      ? 'bg-emerald-500/15 text-emerald-300'
                                      : 'text-slate-400 hover:text-white hover:bg-white/10'
                                  }`}
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  <span>{epWatched ? 'Visto' : 'Marcar visto'}</span>
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Right col: User Sources Availability Panel (State A / B / C) */}
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-display text-sm font-semibold text-white flex items-center gap-2">
                  <Layers className="w-4 h-4 text-sky-400" />
                  <span>
                    {rankedSources.length > 0
                      ? `Todas tus fuentes disponibles (${rankedSources.length})`
                      : 'Disponibilidad en tus fuentes'}
                  </span>
                </h3>
                <button
                  type="button"
                  onClick={() => void handleRescan()}
                  disabled={scanningSources}
                  title="Reescanear fuentes"
                  className="p-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-300 hover:text-white transition-colors cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${scanningSources ? 'animate-spin' : ''}`} />
                </button>
              </div>

              {scanningSources && rankedSources.length === 0 ? (
                <DetailPanelSkeleton />
              ) : rankedSources.length > 0 ? (
                <div className="space-y-2.5">
                  {visualState === 'upcoming' && (
                    <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-400/25 text-xs text-amber-200">
                      Título pendiente de estreno oficial ({releaseState.formattedDateEs}), pero detectamos{' '}
                      {rankedSources.length} coincidencia(s) en tus fuentes conectadas:
                    </div>
                  )}

                  {playableSources.map((src, idx) => {
                    const meta = SOURCE_TYPE_META[src.sourceType];
                    const lowQ = isLowQualityStream(src);
                    const isWinner = idx === 0 && visualState === 'available';

                    return (
                      <div
                        key={src.id}
                        className={`p-3.5 rounded-xl border transition-colors ${
                          isWinner
                            ? 'bg-white/[0.09] border-sky-400/40'
                            : 'bg-[#121620] border-white/[0.08] hover:border-white/20'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2 mb-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-black/50 border border-white/10"
                                style={{ color: meta.color }}
                              >
                                {getSourceOriginShortName(src.sourceType)}
                              </span>
                              {isWinner && !lowQ && (
                                <span className="text-[10px] font-semibold text-emerald-300">
                                  ★ Mejor calidad
                                </span>
                              )}
                              {lowQ && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-300 bg-amber-500/15 px-1.5 py-0.5 rounded">
                                  <AlertTriangle className="w-3 h-3" />
                                  Baja calidad
                                </span>
                              )}
                            </div>

                            <div className="text-sm font-semibold text-white truncate mt-1">
                              {src.serverName}
                            </div>
                            {src.streamTitle && (
                              <div className="text-[11px] text-slate-300 truncate mt-0.5">{src.streamTitle}</div>
                            )}
                            <div className="text-xs text-slate-400 mt-0.5 flex flex-wrap items-center gap-1.5">
                              <span>{src.format.toUpperCase()}</span>
                              {src.language && (
                                <>
                                  <span>·</span>
                                  <span className="text-slate-200">{src.language}</span>
                                </>
                              )}
                              {src.codec && (
                                <>
                                  <span>·</span>
                                  <span className="font-mono text-slate-300">{src.codec}</span>
                                </>
                              )}
                              {src.fileSize && (
                                <>
                                  <span>·</span>
                                  <span className="font-mono text-slate-300">{src.fileSize}</span>
                                </>
                              )}
                              {src.bitrateMbps ? ` · ${src.bitrateMbps} Mbps` : ''}
                            </div>
                          </div>

                          <span
                            className={`font-mono text-xs font-bold shrink-0 px-2 py-0.5 rounded-md ${
                              lowQ
                                ? 'bg-amber-500/15 text-amber-300'
                                : 'bg-sky-500/15 text-sky-300'
                            }`}
                          >
                            {src.quality}
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={() =>
                            onPlay(detailItem, src, detailItem.kind === 'series' ? nextEpisode : undefined)
                          }
                          className={`w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                            isWinner
                              ? 'bg-white text-[#090B10] hover:bg-slate-200'
                              : 'bg-white/[0.08] text-white hover:bg-white/[0.16]'
                          }`}
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                          <span>Reproducir en {getSourceOriginShortName(src.sourceType)}</span>
                        </button>
                      </div>
                    );
                  })}

                  {/* P2P / Torrent Stremio Streams (Never sent to HTML5 <video>) */}
                  {p2pSources.length > 0 && (
                    <div className="pt-2 space-y-2">
                      <div className="text-[11px] font-semibold text-slate-400">
                        Fuentes externas P2P / Torrent ({p2pSources.length})
                      </div>
                      {p2pSources.slice(0, 8).map((src) => (
                        <div
                          key={src.id}
                          className="p-3.5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-2.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-violet-500/15 border border-violet-400/30 text-violet-200">
                                  Requiere Stremio / P2P
                                </span>
                                {src.language && (
                                  <span className="text-[10px] text-slate-300">{src.language}</span>
                                )}
                              </div>
                              <div className="text-xs font-semibold text-white truncate mt-1">
                                {src.serverName}
                              </div>
                              {src.streamTitle && (
                                <div className="text-[11px] text-slate-400 truncate mt-0.5">
                                  {src.streamTitle}
                                </div>
                              )}
                              <div className="text-[11px] text-slate-400 mt-0.5 flex flex-wrap items-center gap-1.5">
                                {src.codec && <span className="font-mono">{src.codec}</span>}
                                {src.fileSize && (
                                  <>
                                    {src.codec && <span>·</span>}
                                    <span className="font-mono text-slate-300">{src.fileSize}</span>
                                  </>
                                )}
                              </div>
                            </div>
                            <span className="font-mono text-xs font-bold shrink-0 px-2 py-0.5 rounded-md bg-white/[0.08] text-slate-200">
                              {src.quality}
                            </span>
                          </div>

                          <div className="grid grid-cols-2 gap-2">
                            {src.stremioDeepLink && (
                              <a
                                href={src.stremioDeepLink}
                                className="inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg bg-violet-500/20 hover:bg-violet-500/30 border border-violet-400/30 text-violet-100 text-[11px] font-semibold transition-colors"
                              >
                                <ExternalLink className="w-3 h-3" />
                                <span>Abrir en Stremio</span>
                              </a>
                            )}
                            {src.magnetUrl && (
                              <a
                                href={src.magnetUrl}
                                className="inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] text-slate-200 text-[11px] font-medium transition-colors"
                              >
                                <ExternalLink className="w-3 h-3" />
                                <span>Magnet</span>
                              </a>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : visualState === 'upcoming' ? (
                <div className="p-4 rounded-xl bg-[#121620] border border-white/[0.08] space-y-2.5">
                  <div className="text-sm font-semibold text-amber-200 flex items-center gap-2">
                    <CalendarClock className="w-4 h-4 text-amber-300 shrink-0" />
                    <span>Aún no estrenada</span>
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Estreno previsto el{' '}
                    <span className="text-slate-200 font-medium">{releaseState.formattedDateEs}</span>. Guárdala en Mi
                    Lista para tenerla localizada cuando llegue a tu Plex, Stremio o IPTV.
                  </p>
                </div>
              ) : (
                <div className="p-4 rounded-xl bg-[#121620] border border-white/[0.08] space-y-3">
                  <div className="text-sm font-semibold text-white">
                    No disponible actualmente en tu Plex, Stremio ni IPTV
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Hemos buscado coincidencias en tus servidores Plex, addons de Stremio activos, listas IPTV VOD y
                    Catálogo Propio sin encontrar un stream reproducible para este título.
                  </p>
                  <div className="flex flex-col gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void handleRescan()}
                      disabled={scanningSources}
                      className="w-full inline-flex items-center justify-center gap-2 py-2 px-3 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-xs font-medium text-white transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${scanningSources ? 'animate-spin' : ''}`} />
                      <span>Reescanear fuentes</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenSettings();
                      }}
                      className="w-full py-2 px-3 rounded-lg border border-white/10 hover:bg-white/[0.06] text-xs font-medium text-slate-300 hover:text-white transition-colors cursor-pointer"
                    >
                      Añadir o revisar mis fuentes
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
