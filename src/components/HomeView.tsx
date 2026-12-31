import React, { useMemo, useState } from 'react';
import { ArrowRight, Play, RefreshCw } from 'lucide-react';
import { DEFAULT_HOME_ROW_ORDER, useMediaStore } from '../context/MediaStore';
import { buildLocalRecommendations } from '../services/localRecommendations';
import type { Episode, LiveChannel, MediaItem, NavTab, StreamSource } from '../types/media';
import type { ResolvedChannel } from '../utils/mediaParsers';
import { HeroSkeleton, RowSkeleton } from './CatalogSkeletons';
import { HeroBanner } from './HeroBanner';
import { ChannelLogo } from './MediaArtwork';
import { MediaRow } from './MediaRow';

interface HomeViewProps {
  onSelectMedia: (item: MediaItem) => void;
  onPlayMedia: (item: MediaItem, source?: StreamSource, episode?: Episode) => void;
  onPlayChannel: (channel: LiveChannel) => void;
  onOpenLiveTv: () => void;
  onOpenUpcoming?: () => void;
  onSelectTab?: (tab: NavTab) => void;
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
    discoverLoading,
    discoverError,
    refreshDiscoverCatalog,
    decidePlaybackForMedia,
    getUnifiedProgress,
    clearProgress,
    markItemWatched,
  } = useMediaStore();

  const [focusedHeroItem, setFocusedHeroItem] = useState<MediaItem | null>(null);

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

  const filterHomeList = useMemo(
    () => (list: MediaItem[], limit = 20) => {
      const filtered = list.filter((m) => {
        if (hideWatched && watchedSet.has(m.id)) return false;
        if (onlyAvailable && m.sources.length === 0 && !m.xtreamSeriesMeta) return false;
        return true;
      });
      return dedupeItems(filtered, limit);
    },
    [hideWatched, watchedSet, onlyAvailable]
  );

  const heroItems = useMemo(() => {
    const withSources = allMedia.filter((m) => m.sources.length > 0 && (m.backdrop || m.poster));
    const pool = [...withSources.slice(0, 3), ...trendingMovies.slice(0, 3), ...trendingSeries.slice(0, 2)];
    const unique = dedupeItems(pool, 5);
    return unique.length ? unique : allMedia.slice(0, 5);
  }, [allMedia, trendingMovies, trendingSeries]);

  // 1. Continuar viendo
  const continueWatching = useMemo(() => {
    return dedupeItems(
      Object.values(activeProfile.progress)
        .filter((p) => !p.completed && p.currentTimeSec > 10)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map((p) => allMedia.find((m) => m.id === p.mediaId || (p.canonicalKey && m.imdbId === p.canonicalKey)))
        .filter((m): m is MediaItem => Boolean(m)),
      20
    );
  }, [activeProfile.progress, allMedia]);

  // 2. Próximos episodios
  const upNextSeries = useMemo(() => {
    const watchedEpSet = new Set(activeProfile.watchedEpisodeIds);
    return dedupeItems(
      series.filter((s) => {
        if (!s.episodes || s.episodes.length === 0) return false;
        const someWatched = s.episodes.some((ep) => watchedEpSet.has(ep.id));
        const hasRemaining = s.episodes.some((ep) => !watchedEpSet.has(ep.id));
        return someWatched && hasRemaining;
      }),
      18
    );
  }, [series, activeProfile.watchedEpisodeIds]);

  // 3 & 4. Canales vistos recientemente & Canales favoritos (from store)

  // 5. Películas añadidas recientemente
  const recentMovies = useMemo(
    () =>
      filterHomeList(
        [...movies]
          .filter((m) => m.sources.length > 0)
          .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))
      ),
    [movies, filterHomeList]
  );

  // 6. Series añadidas recientemente
  const recentSeries = useMemo(
    () =>
      filterHomeList(
        [...series]
          .filter((s) => s.sources.length > 0 || Boolean(s.xtreamSeriesMeta))
          .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))
      ),
    [series, filterHomeList]
  );

  // 7. Novedades en Plex
  const plexNew = useMemo(
    () =>
      filterHomeList(
        allMedia
          .filter((m) => m.sources.some((s) => s.sourceType === 'plex'))
          .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))
      ),
    [allMedia, filterHomeList]
  );

  // 8. Novedades en IPTV
  const iptvNew = useMemo(
    () =>
      filterHomeList(
        allMedia
          .filter((m) => m.sources.some((s) => s.sourceType === 'iptv') || Boolean(m.xtreamSeriesMeta))
          .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))
      ),
    [allMedia, filterHomeList]
  );

  // 9. Películas populares
  const popularMovies = useMemo(() => filterHomeList(trendingMovies), [trendingMovies, filterHomeList]);

  // 10. Series populares
  const popularSeries = useMemo(() => filterHomeList(trendingSeries), [trendingSeries, filterHomeList]);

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
        (topRatedMedia.length ? topRatedMedia : [...allMedia].sort((a, b) => b.rating - a.rating)).filter(
          (m) => m.rating >= 7
        )
      ),
    [topRatedMedia, allMedia, filterHomeList]
  );

  // 13. Colecciones / Sagas del usuario o franquicias detectadas
  const collectionItems = useMemo(() => {
    const fromUserCols = activeProfile.collections
      .flatMap((c) => c.mediaIds)
      .map((id) => allMedia.find((m) => m.id === id))
      .filter((m): m is MediaItem => Boolean(m));
    if (fromUserCols.length >= 3) return filterHomeList(fromUserCols);
    // Fallback: franchise/saga grouping (movies sharing a colon/dash prefix)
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
  const becauseYouWatched = useMemo(
    () => buildLocalRecommendations(allMedia, activeProfile, undefined, 18),
    [allMedia, activeProfile]
  );

  // 15. Mi lista
  const myListItems = useMemo(() => {
    const idSet = new Set(activeProfile.watchlistIds);
    return dedupeItems(allMedia.filter((m) => idSet.has(m.id)), 20);
  }, [allMedia, activeProfile.watchlistIds]);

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
    const now = Date.now();
    return (
      <section key={rowKey} className="relative py-3.5 sm:py-4">
        <div className="max-w-[1680px] mx-auto px-4 sm:px-10 md:pl-[104px] md:pr-12 flex items-baseline justify-between gap-4 mb-3.5">
          <h2 className="text-[17px] sm:text-[20px] font-semibold text-white tracking-[-0.01em]">
            {title}
          </h2>
          <button
            type="button"
            onClick={onOpenLiveTv}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B3B3B3] hover:text-white transition-colors cursor-pointer"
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
                  className="group/ch w-[216px] sm:w-[240px] shrink-0 rounded-[14px] bg-[#1A1A1A] border-2 border-transparent hover:border-[#E5A00D] focus-visible:border-[#E5A00D] p-3 text-left transition-all duration-[200ms] cursor-pointer"
                >
                  <div className="flex items-center gap-2.5">
                    <ChannelLogo name={ch.effectiveName} logo={ch.logo} color={ch.logoColor} size="sm" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-[11px] text-[#E5A00D] font-semibold">
                          {ch.effectiveNumber}
                        </span>
                        <span className="text-[13px] font-semibold text-white truncate">
                          {ch.effectiveName}
                        </span>
                      </div>
                      <div className="text-[11px] text-[#B3B3B3] truncate mt-0.5">
                        {liveProg ? liveProg.title : ch.effectiveGroup}
                      </div>
                    </div>
                    <Play className="w-3.5 h-3.5 text-[#808080] group-hover/ch:text-white shrink-0" />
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
      <div className="pb-20 bg-[#0D0D0D]">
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
  // Ensure newly added row keys always appear even for users with older persisted homeRowOrder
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
          items={plexNew}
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
          onSelect={onSelectMedia}
          onHoverAmbient={onAmbientChange}
          onFocusItem={setFocusedHeroItem}
        />
      ) : null,
  };

  return (
    <div className="pb-24 bg-[#0D0D0D]">
      <HeroBanner
        items={heroItems}
        focusedItem={focusedHeroItem}
        onPlay={(item, src) => onPlayMedia(item, src)}
        onOpenDetail={onSelectMedia}
        onAmbientChange={onAmbientChange}
      />

      <div className="-mt-4 relative z-20 space-y-1">
        {discoverError && (
          <div className="max-w-[1680px] mx-auto px-4 sm:px-10 md:pl-[104px] md:pr-12 pt-2">
            <div className="p-3.5 rounded-[14px] bg-[#1A1A1A] border border-white/[0.12] flex items-center justify-between gap-3 text-xs text-[#B3B3B3]">
              <span>{discoverError}</span>
              <button
                type="button"
                onClick={() => void refreshDiscoverCatalog(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white text-[#0D0D0D] hover:bg-white/90 font-semibold shrink-0 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Reintentar</span>
              </button>
            </div>
          </div>
        )}

        {rowOrder
          .filter((rowId) => !hiddenRows.has(rowId))
          .map((rowId) => rowDefinitions[rowId])}
      </div>
    </div>
  );
};
