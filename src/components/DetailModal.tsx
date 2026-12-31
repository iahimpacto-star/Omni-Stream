import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  ExternalLink,
  Film,
  FolderPlus,
  Layers,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Tv,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import {
  fetchStremioAddonStreams,
  mergeEpisodesAcrossSources,
} from '../services/availabilityMatcher';
import { fetchMediaDetail, fetchSeriesSeasonEpisodes } from '../services/catalogService';
import { getStableSourceMediaKey } from '../services/mediaMatchingEngine';
import { getCompactQualityLabel, getProviderDisplayName } from '../services/playbackDecisionEngine';
import { smartFetchJson } from '../services/httpClient';
import {
  fetchPlexItemDetails,
  fetchPlexSeriesEpisodes,
  type PlexJsonFetcher,
} from '../services/plexCatalogEngine';
import { fetchXtreamSeriesEpisodes } from '../services/sourceConnectors';
import { formatDateEs } from '../services/tmdbService';
import type { Episode, MediaItem, StreamSource } from '../types/media';
import { formatDurationMinutes } from '../utils/mediaParsers';
import { sanitizeExternalUrl } from '../utils/sanitizer';
import {
  getReleaseState,
  getSourceOriginShortName,
  isLowQualityStream,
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
    allMedia,
    matchItemSources,
    decidePlaybackForMedia,
    getUnifiedProgress,
    addManualMatchOverride,
    removeManualMatchOverride,
    registerCatalogItem,
    enrichMediaItem,
    toggleWatchlist,
    toggleWatchedMedia,
    toggleWatchedEpisode,
    markSeasonWatched,
    markSeriesWatched,
    clearProgress,
    updateSettings,
    createCollection,
    toggleMediaInCollection,
  } = useMediaStore();

  const [detailItem, setDetailItem] = useState<MediaItem>(item);
  const [detailLoading, setDetailLoading] = useState(!item.detailLoaded);
  const [seasonLoading, setSeasonLoading] = useState(false);
  const [xtreamEpisodesLoading, setXtreamEpisodesLoading] = useState(false);
  const [xtreamEpisodesError, setXtreamEpisodesError] = useState<string | null>(null);
  const [stremioStreams, setStremioStreams] = useState<StreamSource[]>([]);
  const [stremioScanned, setStremioScanned] = useState(false);
  const [scanningSources, setScanningSources] = useState(false);
  const [collectionMenuOpen, setCollectionMenuOpen] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState('');
  const [selectedPerson, setSelectedPerson] = useState<string | null>(null);
  const [fixMatchOpen, setFixMatchOpen] = useState(false);
  const [fixTmdbInput, setFixTmdbInput] = useState(item.tmdbId ? String(item.tmdbId) : '');
  const [fixImdbInput, setFixImdbInput] = useState(item.imdbId || '');
  const [fixPosterInput, setFixPosterInput] = useState(item.poster || '');
  const [fixSavedNotice, setFixSavedNotice] = useState<string | null>(null);
  const [synopsisExpanded, setSynopsisExpanded] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [plexHydrating, setPlexHydrating] = useState(false);
  const [plexEpisodesLoading, setPlexEpisodesLoading] = useState(false);

  // Reset when item changes
  useEffect(() => {
    setDetailItem(item);
    setStremioStreams([]);
    setStremioScanned(false);
    setSelectedPerson(null);
    setFixTmdbInput(item.tmdbId ? String(item.tmdbId) : '');
    setFixImdbInput(item.imdbId || '');
    setFixPosterInput(item.poster || '');
    setFixSavedNotice(null);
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

  // On-demand Plex detail hydration when listing lacked audio/subtitle tracks
  useEffect(() => {
    const pendingSources = (detailItem.sources || []).filter(
      (s) =>
        s.sourceType === 'plex' &&
        s.tracksPendingHydration &&
        s.plexRatingKey
    );
    if (pendingSources.length === 0) return;

    let active = true;
    setPlexHydrating(true);
    const plexFetcher: PlexJsonFetcher = async (url, timeoutMs = 15_000) => {
      const res = await smartFetchJson<unknown>(url, {
        headers: { Accept: 'application/json' },
        timeoutMs,
      });
      return {
        ok: res.ok,
        status: res.status || (res.ok ? 200 : 0),
        data: res.data,
        error: res.error,
      };
    };

    void (async () => {
      const updatedSources = [...detailItem.sources];
      let changed = false;
      for (const pSrc of pendingSources) {
        const cfg = state.sources.find(
          (c) =>
            c.type === 'plex' &&
            (c.id === pSrc.sourceId ||
              (pSrc.plexMachineId && c.plexServerMachineId === pSrc.plexMachineId))
        );
        const serverUrl = cfg?.serverUrl;
        const accessToken = cfg?.plexToken || state.plexAccount?.authToken;
        if (!serverUrl || !accessToken || !pSrc.plexRatingKey) continue;
        const hydratedItem = await fetchPlexItemDetails(
          {
            serverUrl,
            serverName: cfg?.name || 'Plex',
            sourceId: cfg?.id || pSrc.sourceId,
            machineIdentifier: cfg?.plexServerMachineId || pSrc.plexMachineId || cfg?.id || pSrc.sourceId,
            accountScope: pSrc.plexAccountScope || cfg?.plexAccountScope || 'local',
            sectionKey: pSrc.plexSectionKey || '',
            sectionTitle: pSrc.plexSectionTitle || '',
            accessToken,
            ratingKey: pSrc.plexRatingKey,
          },
          plexFetcher
        );
        const hydratedSources = hydratedItem?.sources || [];
        if (!active || hydratedSources.length === 0) continue;
        changed = true;
        // Replace the pending stub(s) for this (machineId, ratingKey) with full hydrated Media/Part tracks
        for (let i = updatedSources.length - 1; i >= 0; i--) {
          if (
            updatedSources[i].sourceType === 'plex' &&
            updatedSources[i].plexRatingKey === pSrc.plexRatingKey &&
            updatedSources[i].sourceId === pSrc.sourceId
          ) {
            updatedSources.splice(i, 1);
          }
        }
        updatedSources.push(...hydratedSources);
      }
      if (active) {
        setPlexHydrating(false);
        if (changed) {
          setDetailItem((prev) => ({ ...prev, sources: updatedSources }));
          enrichMediaItem(detailItem.id, { sources: updatedSources });
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [detailItem.id, detailItem.sources, state.sources, state.plexAccount?.authToken, enrichMediaItem]);

  // On-demand Plex series episodes hydration when show was indexed at show level (episodesPending)
  useEffect(() => {
    const pMeta = detailItem.plexSeriesMeta;
    if (detailItem.kind !== 'series' || !pMeta || !pMeta.episodesPending) return;
    if (detailItem.episodes && detailItem.episodes.length > 0) return;

    const cfg = state.sources.find(
      (c) =>
        c.type === 'plex' &&
        (c.id === pMeta.sourceId ||
          (pMeta.machineId && c.plexServerMachineId === pMeta.machineId))
    );
    const serverUrl = pMeta.serverUrl || cfg?.serverUrl;
    const accessToken = pMeta.plexToken || cfg?.plexToken || state.plexAccount?.authToken;
    if (!serverUrl || !accessToken) return;

    const plexFetcher: PlexJsonFetcher = async (url, timeoutMs = 18_000) => {
      const res = await smartFetchJson<unknown>(url, {
        headers: { Accept: 'application/json' },
        timeoutMs,
      });
      return {
        ok: res.ok,
        status: res.status || (res.ok ? 200 : 0),
        data: res.data,
        error: res.error,
      };
    };

    let active = true;
    setPlexEpisodesLoading(true);
    void fetchPlexSeriesEpisodes(
      {
        serverUrl,
        serverName: pMeta.serverName || cfg?.name || 'Plex',
        sourceId: pMeta.sourceId,
        machineIdentifier: pMeta.machineId || cfg?.plexServerMachineId || pMeta.sourceId,
        accountScope: pMeta.accountScope || cfg?.plexAccountScope || 'local',
        sectionKey: pMeta.sectionKey,
        sectionTitle: pMeta.sectionTitle,
        accessToken,
        seriesRatingKey: pMeta.ratingKey,
      },
      plexFetcher
    )
      .then((res) => {
        if (!active) return;
        setPlexEpisodesLoading(false);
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
            plexSeriesMeta: prev.plexSeriesMeta
              ? { ...prev.plexSeriesMeta, episodesPending: false }
              : undefined,
          };
          registerCatalogItem(updated);
          enrichMediaItem(updated.id, {
            seasons: updated.seasons,
            episodes: updated.episodes,
            plexSeriesMeta: updated.plexSeriesMeta,
          });
          return updated;
        });
      })
      .catch(() => {
        if (active) setPlexEpisodesLoading(false);
      });

    return () => {
      active = false;
    };
  }, [
    detailItem.id,
    detailItem.kind,
    detailItem.plexSeriesMeta,
    detailItem.episodes,
    detailItem.backdrop,
    detailItem.artworkPalette,
    state.sources,
    state.plexAccount,
    state.settings.sourcePriority,
    registerCatalogItem,
    enrichMediaItem,
  ]);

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
        setStremioScanned(true);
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

  // Combine local matched sources (Plex, IPTV VOD) + live Stremio addon streams,
  // evaluated strictly via PlaybackDecisionEngine (Confirmed Castilian -> 1. Plex -> 2. IPTV -> 3. Stremio -> Resolution)
  const combinedCandidateSources = useMemo(() => {
    const localMatched = matchItemSources(detailItem);
    const merged: StreamSource[] = [];
    const seen = new Set<string>();

    const pushSource = (src: StreamSource) => {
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

    return merged;
  }, [detailItem, nextEpisode, matchItemSources, stremioStreams]);

  const playbackDecision = useMemo(
    () => decidePlaybackForMedia(detailItem, combinedCandidateSources, stremioScanned),
    [decidePlaybackForMedia, detailItem, combinedCandidateSources, stremioScanned]
  );

  const rankedSources = useMemo(
    () => playbackDecision.evaluatedSources.map((e) => e.source),
    [playbackDecision]
  );

  const { playable: playableSources, p2p: p2pSources } = useMemo(
    () => splitPlayableAndP2pSources(rankedSources),
    [rankedSources]
  );

  const recommendedEval = playbackDecision.recommended;
  const winningSource = recommendedEval?.source;
  const releaseState = useMemo(() => getReleaseState(detailItem.releaseDate), [detailItem.releaseDate]);

  const visualState: 'upcoming' | 'available' | 'no_castilian' | 'unavailable' = releaseState.isUpcoming
    ? 'upcoming'
    : winningSource
    ? 'available'
    : playableSources.length > 0
    ? 'no_castilian'
    : 'unavailable';

  const inWatchlist = activeProfile.watchlistIds.includes(detailItem.id);
  const isWatched = activeProfile.watchedMediaIds.includes(detailItem.id);
  const progress = getUnifiedProgress(detailItem);

  const watchedEpisodesCount = useMemo(
    () =>
      sortedEpisodes.filter((ep) => activeProfile.watchedEpisodeIds.includes(ep.id)).length,
    [sortedEpisodes, activeProfile.watchedEpisodeIds]
  );

  const ecosystemAvailability = useMemo(
    () => [
      playbackDecision.providerStatuses.plex,
      playbackDecision.providerStatuses.iptv,
      playbackDecision.providerStatuses.stremio,
    ],
    [playbackDecision]
  );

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

  const missingEpisodeCount = useMemo(() => {
    if (seasonEpisodes.length < 2) return 0;
    const maxEp = Math.max(...seasonEpisodes.map((e) => e.episodeNumber));
    const presentNums = new Set(seasonEpisodes.map((e) => e.episodeNumber));
    let missing = 0;
    for (let n = 1; n <= maxEp; n++) {
      if (!presentNums.has(n)) missing++;
    }
    return missing;
  }, [seasonEpisodes]);

  const relatedBySelectedPerson = useMemo(() => {
    if (!selectedPerson) return [];
    const target = selectedPerson.toLowerCase();
    return allMedia
      .filter(
        (m) =>
          m.id !== detailItem.id &&
          ((m.director && m.director.toLowerCase().includes(target)) ||
            m.cast.some((c) => c.toLowerCase().includes(target)))
      )
      .slice(0, 12);
  }, [selectedPerson, allMedia, detailItem.id]);

  const hideSpoilers = Boolean(state.settings.hideEpisodeSpoilers);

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

  const handleSaveManualFix = (e: React.FormEvent) => {
    e.preventDefault();
    const srcKey = getStableSourceMediaKey(detailItem);
    const parsedTmdb = parseInt(fixTmdbInput.trim(), 10);
    const cleanImdb = fixImdbInput.trim().toLowerCase().match(/tt\d{5,}/)?.[0];
    const cleanPoster = sanitizeExternalUrl(fixPosterInput.trim()) || undefined;

    if ((parsedTmdb > 0) || cleanImdb) {
      addManualMatchOverride({
        action: 'relink',
        sourceKey: srcKey,
        tmdbId: parsedTmdb > 0 ? parsedTmdb : undefined,
        imdbId: cleanImdb,
        note: `Corrección manual para ${detailItem.title}`,
      });
    }
    if (cleanPoster && cleanPoster !== detailItem.poster) {
      addManualMatchOverride({
        action: 'custom_poster',
        sourceKey: srcKey,
        targetCanonicalId: detailItem.id,
        customPoster: cleanPoster,
      });
    }
    enrichMediaItem(detailItem.id, {
      tmdbId: parsedTmdb > 0 ? parsedTmdb : detailItem.tmdbId,
      imdbId: cleanImdb || detailItem.imdbId,
      poster: cleanPoster || detailItem.poster,
    });
    setDetailItem((prev) => ({
      ...prev,
      tmdbId: parsedTmdb > 0 ? parsedTmdb : prev.tmdbId,
      imdbId: cleanImdb || prev.imdbId,
      poster: cleanPoster || prev.poster,
    }));
    setFixSavedNotice('Corrección guardada. Se respetará automáticamente en futuras sincronizaciones.');
  };

  const existingManualOverrides = useMemo(() => {
    const srcKey = getStableSourceMediaKey(detailItem);
    return (state.manualMatchOverrides || []).filter(
      (o) => o.sourceKey === srcKey || o.targetCanonicalId === detailItem.id
    );
  }, [state.manualMatchOverrides, detailItem]);

  const scrollToSourcesPanel = () => {
    document.getElementById('detail-sources-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Ficha de ${detailItem.title}`}
      className="fixed inset-0 z-50 flex items-center justify-center p-0 sm:p-5 bg-black/85 backdrop-blur-md overflow-y-auto"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        data-testid="nuvio-detail-modal"
        className="relative w-full max-w-[1160px] bg-[#0D0D0D] sm:rounded-[20px] border border-white/[0.1] shadow-[0_28px_80px_rgba(0,0,0,0.85)] overflow-hidden my-auto max-h-[95vh] flex flex-col"
      >
        {/* Close button */}
        <button
          type="button"
          onClick={onClose}
          aria-label="Cerrar ficha"
          className="absolute top-4 right-4 z-30 w-10 h-10 rounded-full bg-[#1A1A1A]/85 hover:bg-[#303030] backdrop-blur-xl border border-white/[0.14] flex items-center justify-center text-white transition-colors cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="overflow-y-auto">
          {/* NuvioTV HeroSection / NuvioMobile Backdrop Header */}
          <div className="relative min-h-[340px] sm:min-h-[440px] flex items-end overflow-hidden bg-[#0D0D0D]">
            <div className="absolute inset-0">
              <MediaArtwork
                src={detailItem.backdrop || detailItem.poster}
                alt={detailItem.title}
                title={detailItem.title}
                palette={detailItem.artworkPalette}
                variant="backdrop"
                showTitleOnFallback={false}
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#0D0D0D] via-[#0D0D0D]/72 to-[#0D0D0D]/20" />
              <div className="absolute inset-0 bg-gradient-to-r from-[#0D0D0D]/95 via-[#0D0D0D]/55 to-transparent" />
            </div>

            <div className="relative z-10 w-full p-5 sm:p-10 pt-20">
              {/* STATE C: Upcoming Countdown Banner */}
              {visualState === 'upcoming' && (
                <div className="inline-flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-full bg-[#1A1A1A]/90 border border-white/[0.16] text-white text-xs font-medium mb-3">
                  <CalendarClock className="w-3.5 h-3.5 text-[#FFD700]" />
                  <span>{releaseState.countdownBanner}</span>
                  {releaseState.formattedDateEs && (
                    <>
                      <span aria-hidden="true" className="text-[#808080]">·</span>
                      <span className="text-[#B3B3B3]">Se estrena el {releaseState.formattedDateEs}</span>
                    </>
                  )}
                </div>
              )}

              {/* Content Logo (exact NuvioTV 100px max height) or Inter Display Title */}
              {detailItem.logoUrl ? (
                <img
                  src={detailItem.logoUrl}
                  alt={detailItem.title}
                  className="max-h-[84px] sm:max-h-[100px] max-w-[72%] sm:max-w-[440px] w-auto object-contain mb-4 drop-shadow-[0_6px_24px_rgba(0,0,0,0.85)]"
                />
              ) : (
                <h2 className="text-2xl sm:text-4xl font-bold text-white tracking-[-0.02em] leading-[1.12] mb-3">
                  {detailItem.title}
                </h2>
              )}

              {/* Clean Nuvio metadata strip */}
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-[#B3B3B3] mb-3.5">
                <span className="font-semibold text-white">
                  {detailItem.kind === 'series' ? 'Serie' : 'Película'}
                </span>
                <span aria-hidden="true" className="text-[#808080]">·</span>
                <span className="tabular-nums">{detailItem.year}</span>
                {detailItem.durationMinutes > 0 && (
                  <>
                    <span aria-hidden="true" className="text-[#808080]">·</span>
                    <span className="tabular-nums">
                      {formatDurationMinutes(detailItem.durationMinutes)}
                    </span>
                  </>
                )}
                {detailItem.rating > 0 && (
                  <>
                    <span aria-hidden="true" className="text-[#808080]">·</span>
                    <span className="text-[#FFD700] font-semibold tabular-nums">
                      ★ {detailItem.rating.toFixed(1)}
                    </span>
                  </>
                )}
                {detailItem.statusLabel && (
                  <>
                    <span aria-hidden="true" className="text-[#808080]">·</span>
                    <span className="text-white/90 font-medium">{detailItem.statusLabel}</span>
                  </>
                )}
                {detailItem.imdbId && (
                  <>
                    <span aria-hidden="true" className="text-[#808080]">·</span>
                    <span className="font-mono text-xs text-[#808080]">{detailItem.imdbId}</span>
                  </>
                )}
                <span aria-hidden="true" className="text-[#808080]">·</span>
                <span>{detailItem.ageRating}</span>
                {isWatched && (
                  <>
                    <span aria-hidden="true" className="text-[#808080]">·</span>
                    <span className="inline-flex items-center gap-1 text-white font-semibold">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Visto</span>
                    </span>
                  </>
                )}
                {!isWatched && detailItem.kind === 'series' && watchedEpisodesCount > 0 && (
                  <>
                    <span aria-hidden="true" className="text-[#808080]">·</span>
                    <span className="text-white/90 font-medium tabular-nums">
                      {watchedEpisodesCount}/{sortedEpisodes.length} vistos
                    </span>
                  </>
                )}
              </div>

              {/* Google TV-inspired "Disponible en" Provider Availability Row */}
              {visualState !== 'upcoming' && (
                <div
                  data-testid="unified-ecosystem-bar"
                  className="mb-4 space-y-1.5"
                >
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#BCC5D2]">
                    Disponible en
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {ecosystemAvailability.map((eco) => {
                      const isRec = recommendedEval?.source.sourceType === eco.provider;
                      const isAvail = eco.status === 'Disponible';
                      const isOtherLang = eco.status === 'Disponible en otro idioma';
                      const isOffline = eco.status === 'Proveedor desconectado';
                      const isPending =
                        (scanningSources && eco.provider === 'stremio' && !stremioScanned) ||
                        (plexHydrating && eco.provider === 'plex');

                      const badgeText = isPending
                        ? 'Pendiente'
                        : isRec
                          ? `Recomendada${eco.bestQuality ? ` · ${getCompactQualityLabel(eco.bestQuality)}` : ''}`
                          : isAvail
                            ? `Disponible${eco.bestQuality ? ` · ${getCompactQualityLabel(eco.bestQuality)}` : ''}`
                            : isOtherLang
                              ? 'Sin castellano'
                              : isOffline
                                ? 'Sin conexión'
                                : 'No disponible';

                      return (
                        <div
                          key={eco.provider}
                          className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-[12px] border text-xs ${
                            isRec
                              ? 'bg-[#202632] border-[#65D6A3]/60 text-[#F7F9FC]'
                              : isAvail
                                ? 'bg-[#141821] border-[#303846] text-[#F7F9FC]'
                                : isPending
                                  ? 'bg-[#141821] border-[#8CCAFF]/45 text-[#8CCAFF]'
                                  : isOtherLang
                                    ? 'bg-[#141821] border-[#FFD080]/45 text-[#FFD080]'
                                    : isOffline
                                      ? 'bg-[#141821] border-[#FF9292]/45 text-[#FF9292]'
                                      : 'bg-[#141821]/70 border-[#303846]/60 text-[#BCC5D2]'
                          }`}
                        >
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{
                              backgroundColor: isRec || isAvail
                                ? '#65D6A3'
                                : isPending
                                  ? '#8CCAFF'
                                  : isOtherLang
                                    ? '#FFD080'
                                    : isOffline
                                      ? '#FF9292'
                                      : '#525252',
                            }}
                          />
                          <span className="font-semibold text-[#F7F9FC]">{eco.label}</span>
                          <span className="text-[11px] font-medium">{badgeText}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Primary 1-click CTA + Discreet Recommendation + Ver fuentes + Corregir identificación */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center gap-2.5">
                  {visualState === 'available' && winningSource && (
                    <>
                      <button
                        type="button"
                        data-focusable="true"
                        onClick={() =>
                          onPlay(
                            detailItem,
                            winningSource,
                            detailItem.kind === 'series' ? nextEpisode : undefined
                          )
                        }
                        className="min-h-[44px] inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-white text-[#07080B] font-bold text-sm hover:bg-slate-200 transition-colors cursor-pointer"
                      >
                        <Play className="w-4 h-4 fill-current shrink-0" />
                        <span>
                          {progress && !progress.completed ? 'Continuar' : 'Reproducir'}
                          {detailItem.kind === 'series' && nextEpisode
                            ? ` · T${nextEpisode.seasonNumber} E${nextEpisode.episodeNumber}`
                            : ''}
                        </span>
                      </button>

                      {progress && !progress.completed && progress.currentTimeSec > 10 && (
                        <button
                          type="button"
                          onClick={() => {
                            clearProgress(detailItem.id);
                            onPlay(
                              detailItem,
                              winningSource,
                              detailItem.kind === 'series' ? nextEpisode : undefined
                            );
                          }}
                          className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] border border-white/12 text-slate-200 hover:text-white text-sm font-medium transition-colors cursor-pointer"
                        >
                          <RotateCcw className="w-4 h-4" />
                          <span>Desde el principio</span>
                        </button>
                      )}
                    </>
                  )}

                  {visualState === 'no_castilian' && (
                    <button
                      type="button"
                      onClick={scrollToSourcesPanel}
                      className="min-h-[44px] inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-amber-400 text-[#07080B] font-bold text-sm hover:bg-amber-300 transition-colors cursor-pointer"
                    >
                      <Layers className="w-4 h-4" />
                      <span>Ver fuentes ({playableSources.length})</span>
                    </button>
                  )}

                  {visualState === 'available' && (
                    <button
                      type="button"
                      onClick={scrollToSourcesPanel}
                      className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] border border-white/12 text-white text-sm font-medium transition-colors cursor-pointer"
                    >
                      <Layers className="w-4 h-4" />
                      <span>Ver fuentes ({rankedSources.length})</span>
                    </button>
                  )}

                  {visualState === 'upcoming' && (
                    <button
                      type="button"
                      onClick={() => toggleWatchlist(detailItem.id)}
                      className="min-h-[44px] inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-white text-[#07080B] font-semibold text-sm hover:bg-slate-200 transition-colors cursor-pointer"
                    >
                      {inWatchlist ? <Check className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
                      <span>{inWatchlist ? 'En Mi lista' : 'Guardar en Mi lista'}</span>
                    </button>
                  )}

                  {visualState === 'unavailable' && (
                    <button
                      type="button"
                      onClick={() => void handleRescan()}
                      disabled={scanningSources || detailLoading}
                      className="min-h-[44px] inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-white text-[#07080B] font-semibold text-sm hover:bg-slate-200 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-4 h-4 ${scanningSources ? 'animate-spin' : ''}`} />
                      <span>{scanningSources ? 'Comprobando…' : 'Comprobar fuentes'}</span>
                    </button>
                  )}

                  {visualState !== 'upcoming' && (
                    <button
                      type="button"
                      onClick={() => toggleWatchlist(detailItem.id)}
                      className={`min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border text-sm font-medium transition-colors cursor-pointer ${
                        inWatchlist
                          ? 'bg-white/15 border-white/30 text-white'
                          : 'bg-white/[0.07] border-white/10 text-white hover:bg-white/[0.13]'
                      }`}
                    >
                      {inWatchlist ? <Check className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
                      <span>{inWatchlist ? 'En Mi lista' : 'Mi lista'}</span>
                    </button>
                  )}

                  {visualState !== 'upcoming' && (
                    <button
                      type="button"
                      onClick={() => toggleWatchedMedia(detailItem.id)}
                      className={`min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-[12px] border text-sm font-medium transition-colors cursor-pointer ${
                        isWatched
                          ? 'bg-[#303030] border-white/35 text-white'
                          : 'bg-[#242424]/85 border-white/[0.12] text-[#B3B3B3] hover:text-white hover:bg-[#303030]'
                      }`}
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>{isWatched ? 'Vista' : 'Marcar vista'}</span>
                    </button>
                  )}

                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setMoreMenuOpen((v) => !v)}
                      className={`min-h-[44px] inline-flex items-center gap-2 px-3.5 py-2.5 rounded-[12px] border text-xs font-medium transition-colors cursor-pointer ${
                        moreMenuOpen || fixMatchOpen
                          ? 'bg-[#202632] border-[#8CCAFF]/60 text-[#F7F9FC]'
                          : 'bg-[#141821] md:bg-[#1A1A1A]/85 border-[#303846] md:border-white/[0.1] text-[#BCC5D2] hover:text-white hover:bg-[#303030]'
                      }`}
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5" />
                      <span>Más</span>
                    </button>

                    {moreMenuOpen && (
                      <div className="absolute right-0 sm:left-0 sm:right-auto mt-2 w-56 rounded-[16px] bg-[#202632] border border-[#303846] shadow-2xl p-1.5 z-30 space-y-1">
                        <button
                          type="button"
                          onClick={() => {
                            setFixMatchOpen((v) => !v);
                            setMoreMenuOpen(false);
                          }}
                          className="w-full min-h-[44px] px-3 rounded-[10px] hover:bg-[#141821] text-left text-xs font-medium text-[#F7F9FC] flex items-center gap-2 cursor-pointer"
                        >
                          <Wrench className="w-3.5 h-3.5 text-[#8CCAFF]" />
                          <span>Corregir identificación</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCollectionMenuOpen((v) => !v);
                            setMoreMenuOpen(false);
                          }}
                          className="w-full min-h-[44px] px-3 rounded-[10px] hover:bg-[#141821] text-left text-xs font-medium text-[#F7F9FC] flex items-center gap-2 cursor-pointer"
                        >
                          <FolderPlus className="w-3.5 h-3.5 text-[#8CCAFF]" />
                          <span>Colecciones</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* Discreet Recommendation Line or Strict Castilian Warning */}
                <div className="text-xs flex items-center gap-2">
                  {playbackDecision.status === 'ready' ? (
                    <span className="text-[#B3B3B3] font-medium inline-flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-white" />
                      <span>{playbackDecision.recommendationText}</span>
                    </span>
                  ) : playbackDecision.status === 'no_confirmed_castilian' ? (
                    <span className="text-amber-300 font-medium inline-flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      <span>{playbackDecision.warningMessage || 'No disponible en castellano confirmado.'}</span>
                    </span>
                  ) : null}
                </div>

                {/* Level 7 Manual Correction Panel ("Corregir identificación") */}
                {fixMatchOpen && (
                  <form
                    onSubmit={handleSaveManualFix}
                    className="mt-3 p-4 rounded-[16px] bg-[#161616] border border-white/[0.16] space-y-3 max-w-2xl"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                        <span>Corregir identificación (persistente entre sincronizaciones)</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setFixMatchOpen(false)}
                        className="text-xs text-[#808080] hover:text-white cursor-pointer"
                      >
                        Cerrar
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <label className="text-[11px] text-[#B3B3B3] space-y-1">
                        <span>TMDB ID</span>
                        <input
                          type="text"
                          value={fixTmdbInput}
                          onChange={(e) => setFixTmdbInput(e.target.value)}
                          placeholder="Ej: 438631"
                          className="w-full px-2.5 py-1.5 rounded-[10px] bg-[#0D0D0D] border border-white/[0.14] text-xs text-white font-mono"
                        />
                      </label>
                      <label className="text-[11px] text-[#B3B3B3] space-y-1">
                        <span>IMDb ID</span>
                        <input
                          type="text"
                          value={fixImdbInput}
                          onChange={(e) => setFixImdbInput(e.target.value)}
                          placeholder="Ej: tt1160419"
                          className="w-full px-2.5 py-1.5 rounded-[10px] bg-[#0D0D0D] border border-white/[0.14] text-xs text-white font-mono"
                        />
                      </label>
                      <label className="text-[11px] text-[#B3B3B3] space-y-1">
                        <span>Carátula personalizada (URL)</span>
                        <input
                          type="url"
                          value={fixPosterInput}
                          onChange={(e) => setFixPosterInput(e.target.value)}
                          placeholder="https://..."
                          className="w-full px-2.5 py-1.5 rounded-[10px] bg-[#0D0D0D] border border-white/[0.14] text-xs text-white"
                        />
                      </label>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <button
                          type="submit"
                          className="px-3.5 py-1.5 rounded-[10px] bg-white hover:bg-white/90 text-[#0D0D0D] text-xs font-semibold cursor-pointer"
                        >
                          Guardar corrección
                        </button>
                        {existingManualOverrides.map((ov) => (
                          <button
                            key={ov.id}
                            type="button"
                            onClick={() => {
                              removeManualMatchOverride(ov.id);
                              setFixSavedNotice('Corrección manual deshecha.');
                            }}
                            className="px-2.5 py-1.5 rounded-[10px] bg-[#242424] hover:bg-rose-500/20 text-xs text-rose-200 cursor-pointer"
                          >
                            Deshacer ({ov.action})
                          </button>
                        ))}
                      </div>
                      {fixSavedNotice && (
                        <span className="text-[11px] text-white">{fixSavedNotice}</span>
                      )}
                    </div>
                  </form>
                )}

                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setCollectionMenuOpen((v) => !v)}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-[12px] bg-[#1A1A1A]/90 hover:bg-[#303030] border border-white/[0.1] text-[#B3B3B3] hover:text-white text-sm font-medium transition-colors cursor-pointer"
                  >
                    <FolderPlus className="w-4 h-4" />
                    <span>Colecciones</span>
                  </button>

                  {collectionMenuOpen && (
                    <div className="absolute left-0 sm:right-0 sm:left-auto mt-2 w-64 rounded-[16px] bg-[#161616] border border-white/[0.14] shadow-2xl p-3 z-30">
                      <div className="text-xs font-medium text-[#808080] mb-2">Añadir a colección</div>
                      <div className="space-y-1 max-h-40 overflow-y-auto mb-2.5">
                        {activeProfile.collections.map((col) => {
                          const has = col.mediaIds.includes(detailItem.id);
                          return (
                            <button
                              key={col.id}
                              type="button"
                              onClick={() => toggleMediaInCollection(col.id, detailItem.id)}
                              className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-[10px] text-xs text-[#E6E6E6] hover:bg-[#303030] transition-colors"
                            >
                              <span className="truncate">{col.name}</span>
                              {has && <Check className="w-3.5 h-3.5 text-white shrink-0" />}
                            </button>
                          );
                        })}
                        {activeProfile.collections.length === 0 && (
                          <div className="text-xs text-[#808080] py-1">Aún no tienes colecciones.</div>
                        )}
                      </div>
                      <form onSubmit={handleCreateAndAssignCollection} className="flex gap-1.5">
                        <input
                          type="text"
                          value={newCollectionName}
                          onChange={(e) => setNewCollectionName(e.target.value)}
                          placeholder="Nueva colección..."
                          className="flex-1 min-w-0 bg-[#0D0D0D] border border-white/[0.12] rounded-[10px] px-2.5 py-1.5 text-xs text-white placeholder:text-[#808080]"
                        />
                        <button
                          type="submit"
                          className="px-2.5 py-1.5 rounded-[10px] bg-white text-[#0D0D0D] text-xs font-semibold hover:bg-white/90"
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
          <div className="p-5 sm:p-10 grid grid-cols-1 lg:grid-cols-3 gap-8">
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
                  <div className="space-y-1.5">
                    <p
                      className={`text-sm sm:text-base text-[#F7F9FC]/90 md:text-slate-200 leading-relaxed ${
                        !synopsisExpanded && (detailItem.synopsis?.length || 0) > 220
                          ? 'line-clamp-3'
                          : ''
                      }`}
                    >
                      {detailItem.synopsis || 'Sin sinopsis disponible todavía.'}
                    </p>
                    {(detailItem.synopsis?.length || 0) > 220 && (
                      <button
                        type="button"
                        onClick={() => setSynopsisExpanded((v) => !v)}
                        className="text-xs font-semibold text-[#8CCAFF] hover:underline cursor-pointer"
                      >
                        {synopsisExpanded ? 'Ver menos' : 'Leer sinopsis completa'}
                      </button>
                    )}
                  </div>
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
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedPerson((prev) => (prev === detailItem.director ? null : detailItem.director || null))
                      }
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                        selectedPerson === detailItem.director
                          ? 'bg-sky-500/20 border-sky-400/50 text-sky-200'
                          : 'bg-white/[0.05] border-white/10 text-slate-200 hover:bg-white/10'
                      }`}
                    >
                      <Users className="w-3 h-3" />
                      <span>{detailItem.director}</span>
                    </button>
                  </div>
                )}
                {detailItem.cast.length > 0 && (
                  <div className="sm:col-span-2">
                    <div className="text-xs text-slate-400 mb-1.5">Reparto principal (pulsa un nombre para ver más títulos)</div>
                    <div className="flex flex-wrap gap-1.5">
                      {detailItem.cast.slice(0, 12).map((actor) => (
                        <button
                          key={actor}
                          type="button"
                          onClick={() => setSelectedPerson((prev) => (prev === actor ? null : actor))}
                          className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                            selectedPerson === actor
                              ? 'bg-sky-500/20 border-sky-400/50 text-sky-200'
                              : 'bg-white/[0.05] border-white/10 text-slate-200 hover:bg-white/10'
                          }`}
                        >
                          {actor}
                        </button>
                      ))}
                    </div>

                    {selectedPerson && (
                      <div className="mt-3 p-3.5 rounded-xl bg-[#121620] border border-sky-400/25">
                        <div className="flex items-center justify-between gap-2 mb-2.5">
                          <span className="text-xs font-semibold text-sky-200">
                            Otros títulos en tu catálogo con {selectedPerson} ({relatedBySelectedPerson.length})
                          </span>
                          <button
                            type="button"
                            onClick={() => setSelectedPerson(null)}
                            className="text-[11px] text-slate-400 hover:text-white cursor-pointer"
                          >
                            Cerrar
                          </button>
                        </div>
                        {relatedBySelectedPerson.length === 0 ? (
                          <div className="text-xs text-slate-400">
                            No hay otros títulos con {selectedPerson} cargados actualmente en tu catálogo.
                          </div>
                        ) : (
                          <div className="flex gap-2.5 overflow-x-auto no-scrollbar pb-1">
                            {relatedBySelectedPerson.map((rel) => (
                              <button
                                key={rel.id}
                                type="button"
                                onClick={() => {
                                  setDetailItem(rel);
                                  setSelectedPerson(null);
                                }}
                                className="w-[106px] shrink-0 text-left group cursor-pointer"
                              >
                                <div className="aspect-[2/3] rounded-lg overflow-hidden bg-black/50 border border-white/10 group-hover:border-white/40">
                                  <MediaArtwork
                                    src={rel.poster}
                                    alt={rel.title}
                                    title={rel.title}
                                    palette={rel.artworkPalette}
                                    variant="poster"
                                  />
                                </div>
                                <div className="text-[11px] text-slate-200 group-hover:text-white font-medium truncate mt-1">
                                  {rel.title}
                                </div>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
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

              {/* Episodes list for Series (including lazy Plex & Xtream IPTV series loading) */}
              {detailItem.kind === 'series' && (seasonTabs.length > 0 || xtreamEpisodesLoading || xtreamEpisodesError || plexEpisodesLoading) && (
                <div className="pt-4 border-t border-white/[0.08]">
                  <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-display text-base font-bold text-white">
                        Episodios ({seasonEpisodes.length})
                      </h3>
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
                      {allSeriesEpisodeIds.length > 0 && (
                        <button
                          type="button"
                          onClick={() => markSeriesWatched(detailItem.id, allSeriesEpisodeIds, !isWatched)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-white/10 bg-white/[0.05] hover:bg-white/10 text-xs font-medium text-slate-300 hover:text-white cursor-pointer"
                        >
                          <span>{isWatched ? 'Desmarcar serie' : 'Marcar serie vista'}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => updateSettings({ hideEpisodeSpoilers: !hideSpoilers })}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                          hideSpoilers
                            ? 'bg-amber-400/15 border-amber-400/40 text-amber-200'
                            : 'bg-white/[0.05] border-white/10 text-slate-300 hover:text-white'
                        }`}
                      >
                        {hideSpoilers ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        <span>{hideSpoilers ? 'Spoilers ocultos' : 'Ocultar spoilers'}</span>
                      </button>
                    </div>
                    {seasonTabs.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {seasonTabs.slice(0, 20).map((s) => (
                          <button
                            key={s.seasonNumber}
                            type="button"
                            onClick={() => setSelectedSeason(s.seasonNumber)}
                            className={`px-3.5 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer border ${
                              selectedSeason === s.seasonNumber
                                ? 'bg-white text-[#0D0D0D] border-white font-semibold'
                                : 'bg-[#1A1A1A] text-[#B3B3B3] border-white/[0.08] hover:text-white hover:bg-[#303030]'
                            }`}
                          >
                            {s.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {missingEpisodeCount > 0 && (
                    <div className="mb-3 px-3 py-2 rounded-[12px] bg-[#1A1A1A] border border-amber-400/25 text-xs text-amber-200 flex items-center gap-2">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        Faltan {missingEpisodeCount} episodio(s) numerado(s) en la Temporada {selectedSeason} en tus fuentes actuales.
                      </span>
                    </div>
                  )}

                  {(seasonLoading || xtreamEpisodesLoading || plexEpisodesLoading) && seasonEpisodes.length === 0 ? (
                    <div className="space-y-3">
                      {(xtreamEpisodesLoading || plexEpisodesLoading) && (
                        <div className="text-xs text-[#BCC5D2] flex items-center gap-2">
                          <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#8CCAFF]" />
                          <span>
                            {plexEpisodesLoading
                              ? 'Cargando temporadas y episodios desde Plex...'
                              : 'Cargando temporadas y episodios desde IPTV...'}
                          </span>
                        </div>
                      )}
                      <div className="space-y-3">
                        {[1, 2, 3].map((k) => (
                          <div key={k} className="h-24 rounded-[14px] nuvio-shimmer border border-white/[0.06]" />
                        ))}
                      </div>
                    </div>
                  ) : xtreamEpisodesError && seasonEpisodes.length === 0 ? (
                    <div className="p-4 rounded-[14px] bg-[#1A1A1A] border border-white/[0.08] text-xs text-[#B3B3B3]">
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
                            className="flex flex-col sm:flex-row gap-3.5 p-3 rounded-[14px] bg-[#1A1A1A] border-2 border-transparent hover:border-white/35 transition-colors"
                          >
                            <div className="relative w-full sm:w-44 aspect-video rounded-[10px] overflow-hidden shrink-0 bg-[#242424]">
                              <div className={hideSpoilers && !epWatched ? 'blur-md scale-105 transition-all' : ''}>
                                <MediaArtwork
                                  src={ep.thumbnail || detailItem.backdrop}
                                  alt={ep.title}
                                  title={`E${ep.episodeNumber}`}
                                  palette={ep.artworkPalette || detailItem.artworkPalette}
                                  variant="thumb"
                                  showTitleOnFallback={false}
                                />
                              </div>
                              {playableEpSource && (
                                <button
                                  type="button"
                                  onClick={() => onPlay(detailItem, playableEpSource, ep)}
                                  aria-label={`Reproducir episodio ${ep.episodeNumber}`}
                                  className="absolute inset-0 bg-black/35 hover:bg-black/15 flex items-center justify-center transition-colors cursor-pointer"
                                >
                                  <span className="w-9 h-9 rounded-full bg-white text-[#0D0D0D] flex items-center justify-center shadow-lg">
                                    <Play className="w-4 h-4 fill-current ml-0.5" />
                                  </span>
                                </button>
                              )}
                              {epPct > 0 && (
                                <div className="absolute bottom-0 inset-x-0 h-[3px] bg-white/25">
                                  <div className="h-full bg-white" style={{ width: `${epPct}%` }} />
                                </div>
                              )}
                            </div>

                            <div className="flex-1 min-w-0 flex flex-col justify-between">
                              <div>
                                <div className="flex items-start justify-between gap-2">
                                  <div className="text-[14px] font-semibold text-white">
                                    {ep.episodeNumber}. {ep.title}
                                  </div>
                                  <span className="text-xs text-[#808080] shrink-0 tabular-nums">
                                    {ep.durationMinutes} min
                                  </span>
                                </div>
                                <p className="text-xs text-[#B3B3B3] mt-1 line-clamp-2 leading-relaxed">
                                  {hideSpoilers && !epWatched
                                    ? 'Sinopsis oculta para evitar spoilers (episodio pendiente).'
                                    : ep.synopsis || '(Sin sinopsis en castellano)'}
                                </p>
                              </div>

                              <div className="flex items-center justify-between gap-2 mt-2.5">
                                <span className="text-[11px] text-[#808080]">
                                  {playableEpSource
                                    ? `${playableEpSource.serverName} (${playableEpSource.quality})`
                                    : epDateEs || 'Sin fuente vinculada'}
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    toggleWatchedEpisode(detailItem.id, ep.id, allSeriesEpisodeIds)
                                  }
                                  className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full transition-colors cursor-pointer ${
                                    epWatched
                                      ? 'bg-white/15 text-white'
                                      : 'text-[#808080] hover:text-white hover:bg-[#303030]'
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

            {/* Right col: All Evaluated Sources (Plex -> IPTV -> Stremio strict priority) */}
            <div id="detail-sources-panel" className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                  <Layers className="w-4 h-4 text-white" />
                  <span>
                    {playbackDecision.evaluatedSources.length > 0
                      ? `Fuentes (${playbackDecision.evaluatedSources.length}) · Plex → IPTV → Stremio`
                      : 'Disponibilidad en tus proveedores'}
                  </span>
                </h3>
                <button
                  type="button"
                  onClick={() => void handleRescan()}
                  disabled={scanningSources}
                  title="Reescanear fuentes"
                  className="p-1.5 rounded-full bg-[#1A1A1A] hover:bg-[#303030] text-[#B3B3B3] hover:text-white transition-colors cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${scanningSources ? 'animate-spin' : ''}`} />
                </button>
              </div>

              {detailItem.editions && detailItem.editions.length > 1 && (
                <div className="p-2.5 rounded-[12px] bg-[#1A1A1A] border border-white/[0.08] text-xs text-[#B3B3B3]">
                  <span className="font-semibold text-white">Ediciones detectadas: </span>
                  {detailItem.editions.map((ed) => ed.label).join(' · ')}
                </div>
              )}

              {scanningSources && rankedSources.length === 0 ? (
                <DetailPanelSkeleton />
              ) : rankedSources.length > 0 ? (
                <div className="space-y-2.5">
                  {playbackDecision.evaluatedSources
                    .filter((ev) => !ev.source.isP2p)
                    .map((ev) => {
                      const src = ev.source;
                      const meta = SOURCE_TYPE_META[src.sourceType];
                      const lowQ = isLowQualityStream(src);
                      const isWinner = ev.isRecommended;

                      return (
                        <div
                          key={src.id}
                          className={`p-3.5 rounded-[14px] border transition-colors ${
                            isWinner
                              ? 'bg-[#242424] border-white/45'
                              : 'bg-[#1A1A1A] border-white/[0.08] hover:border-white/25'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2 mb-2.5">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span
                                  className="font-mono text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#0D0D0D] border border-white/[0.12]"
                                  style={{ color: meta.color }}
                                >
                                  {getProviderDisplayName(src.sourceType)}
                                </span>
                                <span
                                  className={`text-[10px] font-medium px-2 py-0.5 rounded-full ${
                                    ev.castilian.isConfirmedCastilian
                                      ? 'bg-white/12 text-white'
                                      : 'bg-amber-500/15 text-amber-200'
                                  }`}
                                >
                                  {ev.castilian.label}
                                </span>
                                {isWinner && (
                                  <span className="text-[10px] font-semibold text-white">
                                    ★ Recomendada
                                  </span>
                                )}
                                {!ev.isAvailable && (
                                  <span className="text-[10px] font-semibold text-rose-300">
                                    Proveedor desconectado
                                  </span>
                                )}
                                {src.editionLabel && src.edition && src.edition !== 'theatrical' && (
                                  <span className="text-[10px] font-medium text-[#B3B3B3]">
                                    {src.editionLabel}
                                  </span>
                                )}
                                {lowQ && (
                                  <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-300 bg-amber-500/15 px-1.5 py-0.5 rounded-full">
                                    <AlertTriangle className="w-3 h-3" />
                                    Baja calidad
                                  </span>
                                )}
                              </div>

                              <div className="text-sm font-semibold text-white truncate mt-1.5">
                                {src.serverName}
                              </div>
                              {src.streamTitle && (
                                <div className="text-[11px] text-[#B3B3B3] truncate mt-0.5">{src.streamTitle}</div>
                              )}
                              <div className="text-xs text-[#808080] mt-0.5 flex flex-wrap items-center gap-1.5">
                                <span>{src.format.toUpperCase()}</span>
                                {src.codec && (
                                  <>
                                    <span>·</span>
                                    <span className="font-mono text-[#B3B3B3]">{src.codec}</span>
                                  </>
                                )}
                                {src.fileSize && (
                                  <>
                                    <span>·</span>
                                    <span className="font-mono text-[#B3B3B3]">{src.fileSize}</span>
                                  </>
                                )}
                                {src.bitrateMbps ? ` · ${src.bitrateMbps} Mbps` : ''}
                              </div>
                            </div>

                            <span
                              className={`font-mono text-xs font-bold shrink-0 px-2 py-0.5 rounded-full ${
                                lowQ
                                  ? 'bg-amber-500/15 text-amber-300'
                                  : 'bg-white/10 text-white'
                              }`}
                            >
                              {getCompactQualityLabel(src.quality)}
                            </span>
                          </div>

                          <button
                            type="button"
                            disabled={!ev.isAvailable}
                            onClick={() =>
                              onPlay(detailItem, src, detailItem.kind === 'series' ? nextEpisode : undefined)
                            }
                            className={`w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-[10px] text-xs font-semibold transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                              isWinner
                                ? 'bg-white text-[#0D0D0D] hover:bg-white/90'
                                : 'bg-[#303030] text-white hover:bg-white hover:text-[#0D0D0D]'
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
