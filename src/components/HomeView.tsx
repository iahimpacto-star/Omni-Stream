import React, { useMemo } from 'react';
import {
  ArrowRight,
  Bookmark,
  CalendarClock,
  Clapperboard,
  Film,
  Play,
  Radio,
  RefreshCw,
  Tv,
} from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import type { Episode, LiveChannel, MediaItem, NavTab, StreamSource } from '../types/media';
import { formatClockTime } from '../utils/mediaParsers';
import { HeroSkeleton, RowSkeleton } from './CatalogSkeletons';
import { HeroBanner } from './HeroBanner';
import { KeylessSpanishBanner } from './KeylessSpanishBanner';
import { ChannelLogo } from './MediaArtwork';
import { MediaRow } from './MediaRow';

interface HomeViewProps {
  onSelectMedia: (item: MediaItem) => void;
  onPlayMedia: (item: MediaItem, source?: StreamSource, episode?: Episode) => void;
  onPlayChannel: (channel: LiveChannel) => void;
  onOpenLiveTv: () => void;
  onOpenUpcoming: () => void;
  onSelectTab?: (tab: NavTab) => void;
  onOpenTmdbSettings: () => void;
  onAmbientChange: (color: string) => void;
}

export const HomeView: React.FC<HomeViewProps> = ({
  onSelectMedia,
  onPlayMedia,
  onPlayChannel,
  onOpenLiveTv,
  onOpenUpcoming,
  onSelectTab,
  onOpenTmdbSettings,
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
    nowPlayingMovies,
    topRatedMedia,
    upcomingMedia,
    discoverLoading,
    discoverError,
    discoverNotice,
    discoverEngine,
    refreshDiscoverCatalog,
    liveChannels,
    epgPrograms,
  } = useMediaStore();

  const watchedSet = useMemo(
    () => new Set(activeProfile.watchedMediaIds),
    [activeProfile.watchedMediaIds]
  );

  const hideWatched = Boolean(state.settings.hideWatchedInHome);

  const filterWatched = useMemo(
    () => (list: MediaItem[]) => (hideWatched ? list.filter((m) => !watchedSet.has(m.id)) : list),
    [hideWatched, watchedSet]
  );

  const heroItems = useMemo(() => {
    const pool = [...trendingMovies.slice(0, 4), ...trendingSeries.slice(0, 3)];
    const curated = pool.filter((m) => m.backdrop || m.poster).slice(0, 5);
    return curated.length ? curated : allMedia.slice(0, 5);
  }, [trendingMovies, trendingSeries, allMedia]);

  const continueWatching = useMemo(() => {
    return Object.values(activeProfile.progress)
      .filter((p) => !p.completed && p.currentTimeSec > 10)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((p) => allMedia.find((m) => m.id === p.mediaId))
      .filter((m): m is MediaItem => Boolean(m));
  }, [activeProfile.progress, allMedia]);

  const availableInMySources = useMemo(
    () => filterWatched(allMedia.filter((m) => m.sources.length > 0)).slice(0, 20),
    [allMedia, filterWatched]
  );

  // Netflix-style Top 10 ranking combining trending movies & series
  const top10Today = useMemo(() => {
    const seen = new Set<string>();
    const combined: MediaItem[] = [];
    for (const item of [...trendingMovies, ...trendingSeries, ...topRatedMedia]) {
      if (seen.has(item.id)) continue;
      if (hideWatched && watchedSet.has(item.id)) continue;
      seen.add(item.id);
      combined.push(item);
      if (combined.length >= 10) break;
    }
    return combined;
  }, [trendingMovies, trendingSeries, topRatedMedia, hideWatched, watchedSet]);

  const visibleTrendingMovies = useMemo(
    () => filterWatched(trendingMovies),
    [trendingMovies, filterWatched]
  );
  const visibleNowPlaying = useMemo(
    () => filterWatched(nowPlayingMovies),
    [nowPlayingMovies, filterWatched]
  );
  const visibleTrendingSeries = useMemo(
    () => filterWatched(trendingSeries),
    [trendingSeries, filterWatched]
  );
  const visibleTopRated = useMemo(
    () => filterWatched(topRatedMedia),
    [topRatedMedia, filterWatched]
  );

  const liveNowPreview = useMemo(() => {
    const now = Date.now();
    return liveChannels.slice(0, 6).map((ch) => {
      const current = epgPrograms.find(
        (p) => (p.channelId === ch.id || p.channelId === ch.epgId) && p.startTime <= now && p.endTime > now
      );
      return { channel: ch, program: current };
    });
  }, [liveChannels, epgPrograms]);

  const handleQuickContinue = (item: MediaItem) => {
    const prog = activeProfile.progress[item.id];
    const ep = prog?.episodeId ? item.episodes?.find((e) => e.id === prog.episodeId) : undefined;
    const src =
      ep?.sources.find((s) => s.id === prog?.sourceId) ||
      item.sources.find((s) => s.id === prog?.sourceId) ||
      ep?.sources[0] ||
      item.sources[0];
    if (src) {
      onPlayMedia(item, src, ep);
    } else {
      onSelectMedia(item);
    }
  };

  if (discoverLoading && allMedia.length === 0) {
    return (
      <div className="pb-20">
        <HeroSkeleton />
        <div className="-mt-4 relative z-20 space-y-2">
          <RowSkeleton titleWidth="w-44" />
          <RowSkeleton titleWidth="w-56" />
          <RowSkeleton titleWidth="w-52" />
        </div>
      </div>
    );
  }

  const hubTiles: Array<{
    id: NavTab;
    label: string;
    countLabel: string;
    icon: React.ComponentType<{ className?: string }>;
    accentFrom: string;
    accentText: string;
    onClick: () => void;
  }> = [
    {
      id: 'movies',
      label: 'Películas',
      countLabel: `${movies.length.toLocaleString('es-ES')} títulos`,
      icon: Film,
      accentFrom: 'from-amber-500/20 to-[#111726]',
      accentText: 'text-amber-300',
      onClick: () => onSelectTab?.('movies'),
    },
    {
      id: 'series',
      label: 'Series',
      countLabel: `${series.length.toLocaleString('es-ES')} series`,
      icon: Clapperboard,
      accentFrom: 'from-violet-500/20 to-[#111726]',
      accentText: 'text-violet-300',
      onClick: () => onSelectTab?.('series'),
    },
    {
      id: 'live',
      label: 'TV en Directo',
      countLabel: `${liveChannels.length.toLocaleString('es-ES')} canales`,
      icon: Tv,
      accentFrom: 'from-sky-500/20 to-[#111726]',
      accentText: 'text-sky-300',
      onClick: onOpenLiveTv,
    },
    {
      id: 'mylist',
      label: 'Mi Lista',
      countLabel: `${activeProfile.watchlistIds.length} guardados`,
      icon: Bookmark,
      accentFrom: 'from-emerald-500/20 to-[#111726]',
      accentText: 'text-emerald-300',
      onClick: () => onSelectTab?.('mylist'),
    },
    {
      id: 'upcoming',
      label: 'Próximos',
      countLabel: `${upcomingMedia.length} estrenos`,
      icon: CalendarClock,
      accentFrom: 'from-rose-500/20 to-[#111726]',
      accentText: 'text-rose-300',
      onClick: onOpenUpcoming,
    },
  ];

  return (
    <div className="pb-20">
      <HeroBanner
        items={heroItems}
        onPlay={(item, src) => onPlayMedia(item, src)}
        onOpenDetail={onSelectMedia}
        onAmbientChange={onAmbientChange}
      />

      <div className="-mt-4 relative z-20 space-y-2">
        {/* Disney+ Style Quick Hubs Row */}
        <section aria-label="Accesos rápidos" className="max-w-[1440px] mx-auto px-4 sm:px-8 pt-2 pb-1">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            {hubTiles.map((tile) => {
              const Icon = tile.icon;
              return (
                <button
                  key={tile.id}
                  type="button"
                  data-focusable="true"
                  onClick={tile.onClick}
                  className={`group relative overflow-hidden rounded-2xl bg-gradient-to-br ${tile.accentFrom} border border-white/[0.1] hover:border-white/30 px-4 py-3.5 text-left transition-all duration-200 hover:scale-[1.02] hover:shadow-xl cursor-pointer flex items-center gap-3.5`}
                >
                  <div className="w-10 h-10 rounded-xl bg-black/35 border border-white/10 flex items-center justify-center shrink-0">
                    <Icon className={`w-5 h-5 ${tile.accentText}`} />
                  </div>
                  <div className="min-w-0">
                    <div className="font-display text-sm font-extrabold text-white tracking-tight truncate">
                      {tile.label}
                    </div>
                    <div className="font-mono text-[11px] text-slate-300/80 tabular-nums truncate">
                      {tile.countLabel}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        <div className="max-w-[1440px] mx-auto px-4 sm:px-8 pt-1 space-y-2">
          <KeylessSpanishBanner onOpenTmdbSettings={onOpenTmdbSettings} />

          {(discoverError || discoverNotice) && (
            <div className="p-3.5 rounded-xl bg-[#121620] border border-amber-400/25 flex items-center justify-between gap-3 text-xs text-amber-200">
              <span>{discoverError || discoverNotice}</span>
              <button
                type="button"
                onClick={() => void refreshDiscoverCatalog(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white font-medium shrink-0 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Reintentar</span>
              </button>
            </div>
          )}
        </div>

        {continueWatching.length > 0 && (
          <MediaRow
            title="Continuar viendo"
            subtitle="Retoma exactamente donde lo dejaste"
            items={continueWatching}
            variant="continue"
            onSelect={onSelectMedia}
            onQuickPlay={handleQuickContinue}
            onHoverAmbient={onAmbientChange}
          />
        )}

        {availableInMySources.length > 0 && (
          <MediaRow
            title="Disponibles en tus fuentes"
            subtitle="Plex, Stremio e IPTV unificados por mayor calidad disponible"
            items={availableInMySources}
            onSelect={onSelectMedia}
            onHoverAmbient={onAmbientChange}
          />
        )}

        {top10Today.length >= 3 && (
          <MediaRow
            title="Top 10 hoy"
            subtitle="Lo más popular ahora mismo en películas y series"
            items={top10Today}
            variant="top10"
            onSelect={onSelectMedia}
            onHoverAmbient={onAmbientChange}
          />
        )}

        {upcomingMedia.length > 0 && (
          <MediaRow
            title="Próximos estrenos"
            subtitle="Cuenta atrás ordenada del estreno más cercano al más lejano"
            items={upcomingMedia.slice(0, 18)}
            variant="upcoming"
            actionLabel="Ver calendario completo"
            onActionClick={onOpenUpcoming}
            onSelect={onSelectMedia}
            onHoverAmbient={onAmbientChange}
          />
        )}

        <MediaRow
          title={discoverEngine === 'tmdb' ? 'Tendencias en Películas' : 'Películas populares'}
          subtitle="Catálogo real actualizado automáticamente"
          items={visibleTrendingMovies}
          onSelect={onSelectMedia}
          onHoverAmbient={onAmbientChange}
        />

        {discoverEngine === 'tmdb' && visibleNowPlaying.length > 0 && (
          <MediaRow
            title="En cartelera"
            subtitle="Estrenos actuales en salas"
            items={visibleNowPlaying}
            onSelect={onSelectMedia}
            onHoverAmbient={onAmbientChange}
          />
        )}

        <MediaRow
          title={discoverEngine === 'tmdb' ? 'Tendencias en Series' : 'Series populares'}
          subtitle="Fichas completas, temporadas y comprobación unificada de fuentes"
          items={visibleTrendingSeries}
          onSelect={onSelectMedia}
          onHoverAmbient={onAmbientChange}
        />

        {/* Live TV Now Playing Strip */}
        {liveNowPreview.length > 0 && (
          <section className="py-5">
            <div className="max-w-[1440px] mx-auto px-4 sm:px-8">
              <div className="flex items-center justify-between gap-4 mb-4">
                <div>
                  <h2 className="font-display text-lg sm:text-xl font-bold text-white tracking-tight flex items-center gap-2">
                    <Radio className="w-5 h-5 text-sky-400" />
                    <span>TV en Directo ahora</span>
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Emisión en vivo con logos oficiales y guía EPG actualizada
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onOpenLiveTv}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-300 hover:text-white transition-colors cursor-pointer"
                >
                  <span>Abrir guía EPG completa</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {liveNowPreview.map(({ channel, program }) => {
                  const now = Date.now();
                  const pct = program
                    ? Math.min(100, Math.max(2, Math.round(((now - program.startTime) / (program.endTime - program.startTime)) * 100)))
                    : 35;

                  return (
                    <button
                      key={channel.id}
                      type="button"
                      onClick={() => onPlayChannel(channel)}
                      className="group text-left p-4 rounded-xl bg-[#121620] border border-white/[0.08] hover:border-white/25 transition-all flex items-center gap-3.5 cursor-pointer"
                    >
                      <ChannelLogo
                        name={channel.effectiveName}
                        logo={channel.logo}
                        color={channel.logoColor}
                        size="md"
                      />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-display text-sm font-semibold text-white truncate">
                            <span className="font-mono text-xs text-slate-400 mr-1.5 tabular-nums">
                              {channel.effectiveNumber}
                            </span>
                            {channel.effectiveName}
                          </span>
                          <span className="font-mono text-[10px] text-sky-300 shrink-0">
                            {channel.quality}
                          </span>
                        </div>
                        <div className="text-xs text-slate-300 truncate mt-0.5">
                          {program ? program.title : `Emisión en directo · ${channel.effectiveGroup}`}
                        </div>
                        <div className="mt-2 flex items-center gap-2">
                          <div className="flex-1 h-1 rounded-full bg-white/10 overflow-hidden">
                            <div className="h-full bg-sky-400" style={{ width: `${pct}%` }} />
                          </div>
                          {program && (
                            <span className="font-mono text-[10px] text-slate-400 shrink-0 tabular-nums">
                              {formatClockTime(program.startTime)}–{formatClockTime(program.endTime)}
                            </span>
                          )}
                        </div>
                      </div>
                      <span className="w-8 h-8 rounded-full bg-white/10 group-hover:bg-white text-white group-hover:text-[#090B10] flex items-center justify-center shrink-0 transition-colors">
                        <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </section>
        )}

        <MediaRow
          title="Mejor valoradas"
          subtitle="Selección de cine y series con mayor puntuación"
          items={visibleTopRated}
          onSelect={onSelectMedia}
          onHoverAmbient={onAmbientChange}
        />
      </div>
    </div>
  );
};
