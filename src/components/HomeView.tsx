import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  FolderOpen,
  Layers,
  Play,
  RefreshCw,
  Server,
  Tv,
  WifiOff,
  X,
} from 'lucide-react';
import { DEFAULT_HOME_ROW_ORDER, useMediaStore } from '../context/MediaStore';
import { usePlatform } from '../context/PlatformContext';
import { buildLocalRecommendations } from '../services/localRecommendations';
import type { Episode, LiveChannel, MediaItem, NavTab, StreamSource } from '../types/media';
import type { ResolvedChannel } from '../utils/mediaParsers';
import { HeroSkeleton, RowSkeleton } from './CatalogSkeletons';
import { HeroBanner } from './HeroBanner';
import { ChannelLogo } from './MediaArtwork';
import { MediaRow } from './MediaRow';

type HomeContentFilter = 'all' | 'movie' | 'series' | 'genres';
type HomeProviderFilter = 'all' | 'plex' | 'iptv' | 'stremio';

// Restore filters across navigation back to Home
let persistedHomeContentFilter: HomeContentFilter = 'all';
let persistedHomeGenreFilter = '';
let persistedHomeProviderFilter: HomeProviderFilter = 'all';

interface HomeViewProps {
  onSelectMedia: (item: MediaItem) => void;
  onPlayMedia: (item: MediaItem, source?: StreamSource, episode?: Episode) => void;
  onPlayChannel: (channel: LiveChannel) => void;
  onOpenLiveTv: () => void;
  onOpenUpcoming?: () => void;
  onSelectTab?: (tab: NavTab) => void;
  onOpenPlexFullLibrary?: (kind?: 'movie' | 'series', sectionKey?: string) => void;
  onOpenTmdbSettings: () => void;
  onAmbientChange: (color: string) => void;
}

function dedupeItems(items: MediaItem[], limit = 20): MediaItem[] {
  const seen = new Set<string>();
  const out: MediaItem[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}

export const HomeView: React.FC<HomeViewProps> = ({
  onSelectMedia,
  onPlayMedia,
  onPlayChannel,
  onOpenLiveTv,
  onSelectTab,
  onOpenPlexFullLibrary,
  onAmbientChange,
}) => {
  const {
    state,
    activeProfile,
    allMedia,
    movies,
    series,
    trendingMovies,
    trendingSeries,
    topRatedMedia,
    recentlyWatchedChannels,
    favoriteChannels,
    epgByChannel,
    plexAuditRows,
    discoverLoading,
    discoverError,
    refreshDiscoverCatalog,
    decidePlaybackForMedia,
    getUnifiedProgress,
    clearProgress,
    markItemWatched,
  } = useMediaStore();
  const { isMobile } = usePlatform();

  const [focusedHeroItem, setFocusedHeroItem] = useState<MediaItem | null>(null);
  const [contentFilter, setContentFilter] = useState<HomeContentFilter>(persistedHomeContentFilter);
  const [selectedGenre, setSelectedGenre] = useState<string>(persistedHomeGenreFilter);
  const [providerFilter, setProviderFilter] = useState<HomeProviderFilter>(
    persistedHomeProviderFilter
  );

  const handleSetContentFilter = (next: HomeContentFilter) => {
    persistedHomeContentFilter = next;
    setContentFilter(next);
    if (next !== 'genres') {
      persistedHomeGenreFilter = '';
      setSelectedGenre('');
    }
  };

  const handleSetGenre = (genre: string) => {
    const next = selectedGenre === genre ? '' : genre;
    persistedHomeGenreFilter = next;
    setSelectedGenre(next);
  };

  const handleSetProviderFilter = (next: HomeProviderFilter) => {
    persistedHomeProviderFilter = next;
    setProviderFilter(next);
  };

  const watchedSet = useMemo(
    () => new Set(activeProfile.watchedMediaIds),
    [activeProfile.watchedMediaIds]
  );

  const hasAnyPlayableMedia = useMemo(
    () => allMedia.some((m) => m.sources.length > 0 || Boolean(m.xtreamSeriesMeta)),
    [allMedia]
  );

  const hideWatched = Boolean(state.settings.hideWatchedInHome);
  const onlyAvailable = Boolean(state.settings.onlyAvailableContent) && hasAnyPlayableMedia;

  const availableGenres = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of allMedia) {
      for (const g of item.genres) {
        if (!g) continue;
        counts.set(g, (counts.get(g) || 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 14)
      .map(([g]) => g);
  }, [allMedia]);

  // Provider status helpers — explicitly distinguish "Sin conexión" vs "Sin títulos"
  const providerMeta = useMemo(() => {
    const plexSources = state.sources.filter((s) => s.type === 'plex' && s.enabled);
    const iptvSources = state.sources.filter((s) => s.type === 'iptv' && s.enabled);
    const stremioSources = state.sources.filter((s) => s.type === 'stremio' && s.enabled);

    const plexCount = allMedia.filter((m) =>
      m.sources.some((s) => s.sourceType === 'plex')
    ).length;
    const iptvCount = allMedia.filter(
      (m) => m.sources.some((s) => s.sourceType === 'iptv') || Boolean(m.xtreamSeriesMeta)
    ).length;
    const stremioCount = allMedia.filter((m) =>
      m.sources.some((s) => s.sourceType === 'stremio')
    ).length;

    const plexOffline =
      plexSources.length > 0 &&
      plexSources.every((s) => s.status === 'error') &&
      plexCount === 0;
    const iptvOffline =
      iptvSources.length > 0 &&
      iptvSources.every((s) => s.status === 'error') &&
      iptvCount === 0;
    const stremioOffline =
      stremioSources.length > 0 &&
      stremioSources.every((s) => s.status === 'error') &&
      stremioCount === 0;

    return {
      plex: { count: plexCount, configured: plexSources.length > 0 || Boolean(state.plexAccount?.authToken), offline: plexOffline },
      iptv: { count: iptvCount, configured: iptvSources.length > 0, offline: iptvOffline },
      stremio: { count: stremioCount, configured: stremioSources.length > 0, offline: stremioOffline },
    };
  }, [state.sources, state.plexAccount, allMedia]);

  const matchesActiveFilters = useMemo(
    () => (m: MediaItem) => {
      if (contentFilter === 'movie' && m.kind !== 'movie') return false;
      if (contentFilter === 'series' && m.kind !== 'series') return false;
      if (contentFilter === 'genres' && selectedGenre) {
        if (!m.genres.some((g) => g.toLowerCase() === selectedGenre.toLowerCase())) return false;
      }
      if (providerFilter === 'plex') {
        if (!m.sources.some((s) => s.sourceType === 'plex')) return false;
      } else if (providerFilter === 'iptv') {
        if (!m.sources.some((s) => s.sourceType === 'iptv') && !m.xtreamSeriesMeta) return false;
      } else if (providerFilter === 'stremio') {
        if (!m.sources.some((s) => s.sourceType === 'stremio')) return false;
      }
      return true;
    },
    [contentFilter, selectedGenre, providerFilter]
  );

  const filterHomeList = useMemo(
    () => (list: MediaItem[], limit = 20) => {
      const filtered = list.filter((m) => {
        if (!matchesActiveFilters(m)) return false;
        if (hideWatched && watchedSet.has(m.id)) return false;
        if (onlyAvailable && m.sources.length === 0 && !m.xtreamSeriesMeta) return false;
        return true;
      });
      return dedupeItems(filtered, limit);
    },
    [matchesActiveFilters, hideWatched, watchedSet, onlyAvailable]
  );

  const heroItems = useMemo(() => {
    const filteredAll = allMedia.filter(matchesActiveFilters);
    const withSources = filteredAll.filter(
      (m) => m.sources.length > 0 && (m.backdrop || m.poster)
    );
    const pool = [
      ...withSources.slice(0, 3),
      ...trendingMovies.filter(matchesActiveFilters).slice(0, 3),
      ...trendingSeries.filter(matchesActiveFilters).slice(0, 2),
    ];
    const unique = dedupeItems(pool, 5);
    if (unique.length) return unique;
    if (filteredAll.length) return filteredAll.slice(0, 5);
    return allMedia.slice(0, 5);
  }, [allMedia, trendingMovies, trendingSeries, matchesActiveFilters]);

  // 1. Continuar viendo
  const continueWatching = useMemo(() => {
    return dedupeItems(
      Object.values(activeProfile.progress)
        .filter((p) => !p.completed && p.currentTimeSec > 10)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map((p) =>
          allMedia.find(
            (m) => m.id === p.mediaId || (p.canonicalKey && m.imdbId === p.canonicalKey)
          )
        )
        .filter((m): m is MediaItem => m !== undefined && matchesActiveFilters(m)),
      20
    );
  }, [activeProfile.progress, allMedia, matchesActiveFilters]);

  // 2. Próximos episodios
  const upNextSeries = useMemo(() => {
    const watchedEpSet = new Set(activeProfile.watchedEpisodeIds);
    return dedupeItems(
      series.filter((s) => {
        if (!matchesActiveFilters(s)) return false;
        if (!s.episodes || s.episodes.length === 0) return false;
        const someWatched = s.episodes.some((ep) => watchedEpSet.has(ep.id));
        const hasRemaining = s.episodes.some((ep) => !watchedEpSet.has(ep.id));
        return someWatched && hasRemaining;
      }),
      18
    );
  }, [series, activeProfile.watchedEpisodeIds, matchesActiveFilters]);

  // 5. Películas añadidas recientemente (sin tope artificial de 20 para tu catálogo)
  const recentMovies = useMemo(
    () =>
      filterHomeList(
        [...movies]
          .filter((m) => m.sources.length > 0)
          .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0)),
        120
      ),
    [movies, filterHomeList]
  );

  // 6. Series añadidas recientemente
  const recentSeries = useMemo(
    () =>
      filterHomeList(
        [...series]
          .filter((s) => s.sources.length > 0 || Boolean(s.xtreamSeriesMeta))
          .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0)),
        120
      ),
    [series, filterHomeList]
  );

  // 7. Novedades en Plex (muestra hasta 150 en carrusel y acceso directo a la biblioteca completa sin límites)
  const plexAllFiltered = useMemo(
    () =>
      allMedia
        .filter((m) => m.sources.some((s) => s.sourceType === 'plex') && matchesActiveFilters(m))
        .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0)),
    [allMedia, matchesActiveFilters]
  );
  const plexNew = useMemo(
    () => filterHomeList(plexAllFiltered, 150),
    [plexAllFiltered, filterHomeList]
  );

  // 8. Novedades en IPTV
  const iptvNew = useMemo(
    () =>
      filterHomeList(
        allMedia
          .filter(
            (m) => m.sources.some((s) => s.sourceType === 'iptv') || Boolean(m.xtreamSeriesMeta)
          )
          .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0)),
        120
      ),
    [allMedia, filterHomeList]
  );

  // 9. Películas populares
  const popularMovies = useMemo(
    () => filterHomeList(trendingMovies),
    [trendingMovies, filterHomeList]
  );

  // 10. Series populares
  const popularSeries = useMemo(
    () => filterHomeList(trendingSeries),
    [trendingSeries, filterHomeList]
  );

  // 11. Documentales
  const documentaries = useMemo(
    () =>
      filterHomeList(
        allMedia.filter((m) => m.genres.some((g) => /documental|documentary/i.test(g)))
      ),
    [allMedia, filterHomeList]
  );

  // 12. Mejor valoradas
  const topRated = useMemo(
    () =>
      filterHomeList(
        (topRatedMedia.length
          ? topRatedMedia
          : [...allMedia].sort((a, b) => b.rating - a.rating)
        ).filter((m) => m.rating >= 7)
      ),
    [topRatedMedia, allMedia, filterHomeList]
  );

  // 13. Colecciones / Sagas
  const collectionItems = useMemo(() => {
    const fromUserCols = activeProfile.collections
      .flatMap((c) => c.mediaIds)
      .map((id) => allMedia.find((m) => m.id === id))
      .filter((m): m is MediaItem => Boolean(m));
    if (fromUserCols.length >= 3) return filterHomeList(fromUserCols);
    const buckets = new Map<string, MediaItem[]>();
    for (const m of movies) {
      const prefix = m.title.split(/[:\-–]/)[0]?.trim().toLowerCase();
      if (!prefix || prefix.length < 4) continue;
      const arr = buckets.get(prefix) || [];
      arr.push(m);
      buckets.set(prefix, arr);
    }
    const sagaItems: MediaItem[] = [];
    for (const group of buckets.values()) {
      if (group.length >= 2) sagaItems.push(...group);
    }
    return filterHomeList(sagaItems);
  }, [activeProfile.collections, allMedia, movies, filterHomeList]);

  // 14. Porque has visto... (100% local deterministic engine, ZERO AI)
  const becauseYouWatched = useMemo(() => {
    const rec = buildLocalRecommendations(allMedia, activeProfile, undefined, 18);
    if (!rec) return null;
    const filtered = rec.items.filter(matchesActiveFilters);
    return filtered.length ? { ...rec, items: filtered } : null;
  }, [allMedia, activeProfile, matchesActiveFilters]);

  // 15. Mi lista
  const myListItems = useMemo(() => {
    const idSet = new Set(activeProfile.watchlistIds);
    return dedupeItems(
      allMedia.filter((m) => idSet.has(m.id) && matchesActiveFilters(m)),
      20
    );
  }, [allMedia, activeProfile.watchlistIds, matchesActiveFilters]);

  const handleQuickContinue = (item: MediaItem) => {
    const prog = getUnifiedProgress(item);
    const ep = prog?.episodeId ? item.episodes?.find((e) => e.id === prog.episodeId) : undefined;
    const candidateSources = ep?.sources?.length ? ep.sources : item.sources;
    const decision = decidePlaybackForMedia(item, candidateSources);
    if (decision.recommended) {
      onPlayMedia(item, decision.recommended.source, ep);
    } else {
      onSelectMedia(item);
    }
  };

  const handleRestartContinue = (item: MediaItem) => {
    const prog = getUnifiedProgress(item);
    const ep = prog?.episodeId ? item.episodes?.find((e) => e.id === prog.episodeId) : undefined;
    clearProgress(item.id);
    const candidateSources = ep?.sources?.length ? ep.sources : item.sources;
    const decision = decidePlaybackForMedia(item, candidateSources);
    if (decision.recommended) {
      onPlayMedia(item, decision.recommended.source, ep);
    } else {
      onSelectMedia(item);
    }
  };

  const handleMarkContinueFinished = (item: MediaItem) => {
    const prog = getUnifiedProgress(item);
    const allEpIds = item.episodes?.map((e) => e.id);
    markItemWatched(item.id, prog?.episodeId, allEpIds);
  };

  const renderChannelRow = (rowKey: string, title: string, channels: ResolvedChannel[]) => {
    if (channels.length === 0) return null;
    if (providerFilter === 'plex' || providerFilter === 'stremio') return null;
    if (contentFilter === 'movie' || contentFilter === 'series') return null;
    const now = Date.now();
    return (
      <section key={rowKey} className="relative py-3 sm:py-4">
        <div className="max-w-[1680px] mx-auto px-4 sm:px-10 md:pl-[104px] md:pr-12 flex items-center justify-between gap-4 mb-2.5 sm:mb-3.5">
          <h2 className="text-[19px] sm:text-[20px] font-semibold text-[#F7F9FC] md:text-white tracking-[-0.01em]">
            {title}
          </h2>
          <button
            type="button"
            onClick={onOpenLiveTv}
            className="min-h-[40px] inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#FFBE45] md:text-[#B3B3B3] hover:text-white transition-colors cursor-pointer"
          >
            <span>Abrir guía TV</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="max-w-[1680px] mx-auto">
          <div className="flex overflow-x-auto no-scrollbar scroll-smooth px-4 sm:px-10 md:pl-[104px] md:pr-12 py-1 gap-3">
            {channels.map((ch) => {
              const progs = epgByChannel.get(ch.epgId || '') || epgByChannel.get(ch.id) || [];
              const liveProg = progs.find((p) => p.startTime <= now && p.endTime > now);
              return (
                <button
                  key={ch.id}
                  type="button"
                  data-focusable="true"
                  onClick={() => onPlayChannel(ch)}
                  className="group/ch w-[216px] sm:w-[240px] shrink-0 rounded-[14px] bg-[#141821] md:bg-[#1A1A1A] border border-[#303846] md:border-2 md:border-transparent hover:border-[#FFBE45] focus-visible:border-[#FFBE45] p-3 text-left transition-all duration-[200ms] cursor-pointer"
                >
                  <div className="flex items-center gap-2.5">
                    <ChannelLogo
                      name={ch.effectiveName}
                      logo={ch.logo}
                      color={ch.logoColor}
                      size="sm"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-[11px] text-[#FFBE45] font-semibold">
                          {ch.effectiveNumber}
                        </span>
                        <span className="text-[13px] font-semibold text-[#F7F9FC] truncate">
                          {ch.effectiveName}
                        </span>
                      </div>
                      <div className="text-[11px] text-[#BCC5D2] md:text-[#B3B3B3] truncate mt-0.5">
                        {liveProg ? liveProg.title : ch.effectiveGroup}
                      </div>
                    </div>
                    <Play className="w-3.5 h-3.5 text-[#BCC5D2] group-hover/ch:text-white shrink-0" />
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </section>
    );
  };

  if (discoverLoading && allMedia.length === 0) {
    return (
      <div className="pb-20 bg-[#090B10] md:bg-[#0D0D0D]">
        <HeroSkeleton />
        <div className="-mt-4 relative z-20 space-y-2">
          <RowSkeleton titleWidth="w-44" />
          <RowSkeleton titleWidth="w-56" />
          <RowSkeleton titleWidth="w-52" />
        </div>
      </div>
    );
  }

  const hiddenRows = new Set(state.settings.hiddenHomeRows || []);
  const configuredOrder = state.settings.homeRowOrder || DEFAULT_HOME_ROW_ORDER;
  const rowOrder = [
    ...configuredOrder,
    ...DEFAULT_HOME_ROW_ORDER.filter((id) => !configuredOrder.includes(id)),
  ];

  const rowDefinitions: Record<string, React.ReactNode> = {
    continue_watching:
      continueWatching.length > 0 ? (
        <MediaRow
          key="continue_watching"
          title="Continuar viendo"
          items={continueWatching}
          variant="continue"
          onSelect={onSelectMedia}
          onQuickPlay={handleQuickContinue}
          onRestart={handleRestartContinue}
          onRemoveContinue={(item) => clearProgress(item.id)}
          onMarkFinished={handleMarkContinueFinished}
          onHoverAmbient={onAmbientChange}
          onFocusItem={setFocusedHeroItem}
        />
      ) : null,
    up_next:
      upNextSeries.length > 0 ? (
        <MediaRow
          key="up_next"
          title="Próximos episodios"
          items={upNextSeries}
          actionLabel={onSelectTab ? 'Ver todo' : undefined}
          onActionClick={onSelectTab ? () => onSelectTab('series') : undefined}
          onSelect={onSelectMedia}
          onHoverAmbient={onAmbientChange}
          onFocusItem={setFocusedHeroItem}
        />
      ) : null,
    recent_channels: renderChannelRow(
      'recent_channels',
      'Canales vistos recientemente',
      recentlyWatchedChannels
    ),
    favorite_channels: renderChannelRow(
      'favorite_channels',
      'Canales favoritos',
      favoriteChannels
    ),
    recent_movies:
      recentMovies.length > 0 ? (
        <MediaRow
          key="recent_movies"
          title="Películas añadidas recientemente"
          items={recentMovies}
          actionLabel={onSelectTab ? 'Ver todo' : undefined}
          onActionClick={onSelectTab ? () => onSelectTab('movies') : undefined}
          onSelect={onSelectMedia}
          onHoverAmbient={onAmbientChange}
          onFocusItem={setFocusedHeroItem}
        />
      ) : null,
    recent_series:
      recentSeries.length > 0 ? (
        <MediaRow
          key="recent_series"
          title="Series añadidas recientemente"
          items={recentSeries}
          actionLabel={onSelectTab ? 'Ver todo' : undefined}
          onActionClick={onSelectTab ? () => onSelectTab('series') : undefined}
          onSelect={onSelectMedia}
          onHoverAmbient={onAmbientChange}
          onFocusItem={setFocusedHeroItem}
        />
      ) : null,
    plex_new:
      plexNew.length > 0 ? (
        <MediaRow
          key="plex_new"
          title="Novedades en Plex"
          subtitle={`${plexAllFiltered.length.toLocaleString('es-ES')} títulos en tu catálogo Plex`}
          items={plexNew}
          actionLabel={
            onOpenPlexFullLibrary
              ? `Ver todos (${plexAllFiltered.length.toLocaleString('es-ES')})`
              : undefined
          }
          onActionClick={
            onOpenPlexFullLibrary
              ? () => onOpenPlexFullLibrary(contentFilter === 'series' ? 'series' : 'movie')
              : undefined
          }
          onSelect={onSelectMedia}
          onHoverAmbient={onAmbientChange}
          onFocusItem={setFocusedHeroItem}
        />
      ) : null,
    iptv_new:
      iptvNew.length > 0 ? (
        <MediaRow
          key="iptv_new"
          title="Novedades en IPTV"
          items={iptvNew}
          actionLabel={onSelectTab ? 'Ver todo' : undefined}
          onActionClick={
            onSelectTab
              ? () => onSelectTab(contentFilter === 'series' ? 'series' : 'movies')
              : undefined
          }
          onSelect={onSelectMedia}
          onHoverAmbient={onAmbientChange}
          onFocusItem={setFocusedHeroItem}
        />
      ) : null,
    popular_movies:
      popularMovies.length > 0 ? (
        <MediaRow
          key="popular_movies"
          title="Películas populares"
          items={popularMovies}
          actionLabel={onSelectTab ? 'Ver todo' : undefined}
          onActionClick={onSelectTab ? () => onSelectTab('movies') : undefined}
          onSelect={onSelectMedia}
          onHoverAmbient={onAmbientChange}
          onFocusItem={setFocusedHeroItem}
        />
      ) : null,
    popular_series:
      popularSeries.length > 0 ? (
        <MediaRow
          key="popular_series"
          title="Series populares"
          items={popularSeries}
          actionLabel={onSelectTab ? 'Ver todo' : undefined}
          onActionClick={onSelectTab ? () => onSelectTab('series') : undefined}
          onSelect={onSelectMedia}
          onHoverAmbient={onAmbientChange}
          onFocusItem={setFocusedHeroItem}
        />
      ) : null,
    documentaries:
      documentaries.length > 0 ? (
        <MediaRow
          key="documentaries"
          title="Documentales"
          items={documentaries}
          actionLabel={onSelectTab ? 'Ver todo' : undefined}
          onActionClick={onSelectTab ? () => onSelectTab('movies') : undefined}
          onSelect={onSelectMedia}
          onHoverAmbient={onAmbientChange}
          onFocusItem={setFocusedHeroItem}
        />
      ) : null,
    top_rated:
      topRated.length > 0 ? (
        <MediaRow
          key="top_rated"
          title="Mejor valoradas"
          items={topRated}
          actionLabel={onSelectTab ? 'Ver todo' : undefined}
          onActionClick={onSelectTab ? () => onSelectTab('movies') : undefined}
          onSelect={onSelectMedia}
          onHoverAmbient={onAmbientChange}
          onFocusItem={setFocusedHeroItem}
        />
      ) : null,
    collections:
      collectionItems.length > 0 ? (
        <MediaRow
          key="collections"
          title="Colecciones y sagas"
          items={collectionItems}
          onSelect={onSelectMedia}
          onHoverAmbient={onAmbientChange}
          onFocusItem={setFocusedHeroItem}
        />
      ) : null,
    because_you_watched:
      becauseYouWatched && becauseYouWatched.items.length > 0 ? (
        <MediaRow
          key="because_you_watched"
          title={`Porque has visto ${becauseYouWatched.anchorTitle}`}
          subtitle="Recomendaciones locales basadas en tus géneros y reparto"
          items={becauseYouWatched.items}
          onSelect={onSelectMedia}
          onHoverAmbient={onAmbientChange}
          onFocusItem={setFocusedHeroItem}
        />
      ) : null,
    mylist:
      myListItems.length > 0 ? (
        <MediaRow
          key="mylist"
          title="Mi lista"
          items={myListItems}
          actionLabel={onSelectTab ? 'Ver todo' : undefined}
          onActionClick={onSelectTab ? () => onSelectTab('mylist') : undefined}
          onSelect={onSelectMedia}
          onHoverAmbient={onAmbientChange}
          onFocusItem={setFocusedHeroItem}
        />
      ) : null,
  };

  const renderedRows = rowOrder
    .filter((rowId) => !hiddenRows.has(rowId))
    .map((rowId) => rowDefinitions[rowId])
    .filter(Boolean);

  const hasActiveFilter =
    contentFilter !== 'all' || providerFilter !== 'all' || Boolean(selectedGenre);

  const selectedPlexSections = plexAuditRows.filter((r) => r.selected);

  return (
    <div className="pb-28 md:pb-24 bg-[#090B10] md:bg-[#0D0D0D]">
      {/* Mobile Top Quick Filter Strip (Netflix mobile pattern: Todo · Películas · Series · Géneros) */}
      {isMobile && (
        <div
          data-testid="mobile-home-filters"
          className="pt-16 pb-2 px-4 bg-[#090B10] sticky top-0 z-20 border-b border-[#303846]/60"
        >
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
            {(
              [
                { id: 'all', label: 'Todo' },
                { id: 'movie', label: 'Películas' },
                { id: 'series', label: 'Series' },
                { id: 'genres', label: 'Géneros' },
              ] as const
            ).map((chip) => {
              const active = contentFilter === chip.id;
              return (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => handleSetContentFilter(chip.id)}
                  className={`min-h-[40px] px-4 rounded-[12px] text-[13px] font-semibold transition-colors whitespace-nowrap shrink-0 border cursor-pointer ${
                    active
                      ? 'bg-[#F7F9FC] text-[#10141C] border-[#F7F9FC]'
                      : 'bg-[#141821] text-[#BCC5D2] border-[#303846] hover:text-white'
                  }`}
                >
                  {chip.label}
                </button>
              );
            })}
            {onSelectTab && (
              <button
                type="button"
                onClick={() =>
                  onSelectTab(contentFilter === 'series' ? 'series' : 'movies')
                }
                className="min-h-[40px] px-3 rounded-[12px] text-[12px] font-semibold text-[#8CCAFF] bg-[#141821] border border-[#303846] whitespace-nowrap shrink-0 inline-flex items-center gap-1 cursor-pointer"
              >
                <span>Catálogo</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {contentFilter === 'genres' && availableGenres.length > 0 && (
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-2">
              {availableGenres.map((genre) => {
                const active = selectedGenre === genre;
                return (
                  <button
                    key={genre}
                    type="button"
                    onClick={() => handleSetGenre(genre)}
                    className={`min-h-[36px] px-3 rounded-[10px] text-[12px] font-medium whitespace-nowrap shrink-0 border cursor-pointer ${
                      active
                        ? 'bg-[#8CCAFF] text-[#10141C] border-[#8CCAFF]'
                        : 'bg-[#202632] text-[#BCC5D2] border-[#303846]'
                    }`}
                  >
                    {genre}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      <HeroBanner
        items={heroItems}
        focusedItem={focusedHeroItem}
        onPlay={(item, src) => onPlayMedia(item, src)}
        onOpenDetail={onSelectMedia}
        onAmbientChange={onAmbientChange}
      />

      {/* Disney+-inspired Compact Provider Bar: Todos · Plex · IPTV · Stremio */}
      <div className="relative z-20 max-w-[1680px] mx-auto px-4 sm:px-10 md:pl-[104px] md:pr-12 pt-2 pb-1">
        <div
          data-testid="provider-filter-bar"
          className="flex items-center gap-2 overflow-x-auto no-scrollbar py-1"
        >
          {(
            [
              { id: 'all', label: 'Todos', count: allMedia.length, offline: false },
              {
                id: 'plex',
                label: 'Plex',
                count: providerMeta.plex.count,
                offline: providerMeta.plex.offline,
              },
              {
                id: 'iptv',
                label: 'IPTV',
                count: providerMeta.iptv.count,
                offline: providerMeta.iptv.offline,
              },
              {
                id: 'stremio',
                label: 'Stremio',
                count: providerMeta.stremio.count,
                offline: providerMeta.stremio.offline,
              },
            ] as const
          ).map((prov) => {
            const active = providerFilter === prov.id;
            const statusText =
              prov.id === 'all'
                ? `${prov.count}`
                : prov.offline
                  ? 'Sin conexión'
                  : prov.count === 0
                    ? 'Sin títulos'
                    : `${prov.count}`;
            return (
              <button
                key={prov.id}
                type="button"
                data-focusable="true"
                onClick={() => handleSetProviderFilter(prov.id)}
                className={`min-h-[48px] px-4 py-2 rounded-[12px] border text-left flex items-center gap-2.5 shrink-0 transition-all duration-[180ms] cursor-pointer ${
                  active
                    ? 'bg-[#202632] border-[#8CCAFF] text-[#F7F9FC]'
                    : 'bg-[#141821] md:bg-[#1A1A1A] border-[#303846] md:border-white/[0.1] text-[#BCC5D2] hover:text-white hover:border-white/25'
                }`}
              >
                {prov.id === 'plex' ? (
                  <Server
                    className={`w-4 h-4 shrink-0 ${active ? 'text-[#8CCAFF]' : 'text-[#BCC5D2]'}`}
                  />
                ) : prov.id === 'iptv' ? (
                  <Tv
                    className={`w-4 h-4 shrink-0 ${active ? 'text-[#8CCAFF]' : 'text-[#BCC5D2]'}`}
                  />
                ) : (
                  <Layers
                    className={`w-4 h-4 shrink-0 ${active ? 'text-[#8CCAFF]' : 'text-[#BCC5D2]'}`}
                  />
                )}
                <div className="leading-tight">
                  <div className="text-[13px] font-semibold text-[#F7F9FC]">{prov.label}</div>
                  <div
                    className={`text-[11px] flex items-center gap-1 ${
                      prov.offline ? 'text-[#FFD080]' : 'text-[#BCC5D2]'
                    }`}
                  >
                    {prov.offline && <WifiOff className="w-3 h-3 shrink-0" />}
                    <span className="tabular-nums">{statusText}</span>
                  </div>
                </div>
              </button>
            );
          })}

          {hasActiveFilter && (
            <button
              type="button"
              onClick={() => {
                handleSetProviderFilter('all');
                handleSetContentFilter('all');
              }}
              className="min-h-[48px] px-3.5 rounded-[12px] bg-[#141821] border border-[#303846] text-[12px] font-semibold text-[#8CCAFF] hover:text-white inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              <span>Limpiar</span>
            </button>
          )}
        </div>

        {/* Plex Selected Libraries & Direct Shortcut to "Plex · Biblioteca completa" */}
        {providerFilter === 'plex' && (
          <div className="mt-2 p-3 rounded-[16px] bg-[#141821] border border-[#303846] flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="text-[12px] font-semibold text-[#BCC5D2] inline-flex items-center gap-1.5">
                <FolderOpen className="w-4 h-4 text-[#8CCAFF]" />
                <span>Bibliotecas Plex:</span>
              </span>
              {selectedPlexSections.length > 0 ? (
                selectedPlexSections.map((sec) => (
                  <button
                    key={`${sec.machineIdentifier}:${sec.sectionKey}`}
                    type="button"
                    onClick={() =>
                      onOpenPlexFullLibrary?.(
                        sec.unit === 'series' ? 'series' : 'movie',
                        sec.sectionKey
                      )
                    }
                    className="min-h-[36px] px-3 py-1 rounded-[10px] bg-[#202632] border border-[#303846] hover:border-[#8CCAFF] text-[12px] text-[#F7F9FC] inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <span className="font-medium">{sec.sectionTitle}</span>
                    <span className="text-[#8CCAFF] tabular-nums">{sec.savedCount}</span>
                  </button>
                ))
              ) : (
                <span className="text-[12px] text-[#BCC5D2]">
                  {providerMeta.plex.offline
                    ? 'Sin conexión con el servidor Plex'
                    : 'Sin bibliotecas sincronizadas'}
                </span>
              )}
            </div>

            {onOpenPlexFullLibrary && (
              <button
                type="button"
                onClick={() =>
                  onOpenPlexFullLibrary(contentFilter === 'series' ? 'series' : 'movie')
                }
                className="min-h-[40px] px-3.5 py-1.5 rounded-[12px] bg-[#F7F9FC] text-[#10141C] text-[12px] font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
              >
                <span>Plex · Biblioteca completa</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}
      </div>

      <div className="relative z-20 space-y-1">
        {discoverError && (
          <div className="max-w-[1680px] mx-auto px-4 sm:px-10 md:pl-[104px] md:pr-12 pt-2">
            <div className="p-3.5 rounded-[16px] bg-[#141821] md:bg-[#1A1A1A] border border-[#303846] md:border-white/[0.12] flex items-center justify-between gap-3 text-xs text-[#BCC5D2]">
              <span>{discoverError}</span>
              <button
                type="button"
                onClick={() => void refreshDiscoverCatalog(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-[12px] bg-[#F7F9FC] text-[#10141C] hover:bg-white/90 font-semibold shrink-0 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Reintentar</span>
              </button>
            </div>
          </div>
        )}

        {renderedRows.length > 0 ? (
          renderedRows
        ) : (
          <div className="max-w-[1680px] mx-auto px-4 sm:px-10 md:pl-[104px] md:pr-12 py-10">
            <div className="rounded-[16px] bg-[#141821] border border-[#303846] p-6 text-center space-y-3">
              <p className="text-[15px] font-semibold text-[#F7F9FC]">
                {providerFilter === 'plex' && providerMeta.plex.offline
                  ? 'Plex sin conexión'
                  : providerFilter === 'iptv' && providerMeta.iptv.offline
                    ? 'IPTV sin conexión'
                    : providerFilter === 'stremio' && providerMeta.stremio.offline
                      ? 'Stremio sin conexión'
                      : 'Sin títulos con el filtro actual'}
              </p>
              <p className="text-[13px] text-[#BCC5D2]">
                {providerFilter !== 'all'
                  ? `Filtro activo: ${providerFilter.toUpperCase()}${selectedGenre ? ` · ${selectedGenre}` : ''}. Cambiar el filtro solo afecta a la vista y mantiene el orden Plex > IPTV > Stremio.`
                  : 'Prueba a quitar los filtros activos para ver todo el catálogo.'}
              </p>
              {hasActiveFilter && (
                <button
                  type="button"
                  onClick={() => {
                    handleSetProviderFilter('all');
                    handleSetContentFilter('all');
                  }}
                  className="min-h-[44px] px-5 py-2 rounded-[12px] bg-[#F7F9FC] text-[#10141C] font-semibold text-[13px] cursor-pointer"
                >
                  Quitar filtros
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
