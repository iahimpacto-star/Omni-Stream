import React, { useMemo } from 'react';
import { ArrowRight, Play, Radio, RefreshCw } from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import type { Episode, LiveChannel, MediaItem, StreamSource } from '../types/media';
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
  onOpenTmdbSettings: () => void;
  onAmbientChange: (color: string) => void;
}

export const HomeView: React.FC<HomeViewProps> = ({
  onSelectMedia,
  onPlayMedia,
  onPlayChannel,
  onOpenLiveTv,
  onOpenUpcoming,
  onOpenTmdbSettings,
  onAmbientChange,
}) => {
  const {
    activeProfile,
    allMedia,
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
    () => allMedia.filter((m) => m.sources.length > 0).slice(0, 20),
    [allMedia]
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

  return (
    <div className="pb-20">
      <HeroBanner
        items={heroItems}
        onPlay={(item, src) => onPlayMedia(item, src)}
        onOpenDetail={onSelectMedia}
        onAmbientChange={onAmbientChange}
      />

      <div className="-mt-4 relative z-20 space-y-2">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-8 pt-2 space-y-2">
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
            subtitle="Listas para reproducir al instante en tu Plex, IPTV o biblioteca"
            items={availableInMySources}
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
          items={trendingMovies}
          onSelect={onSelectMedia}
          onHoverAmbient={onAmbientChange}
        />

        {discoverEngine === 'tmdb' && nowPlayingMovies.length > 0 && (
          <MediaRow
            title="En cartelera"
            subtitle="Estrenos actuales en salas"
            items={nowPlayingMovies}
            onSelect={onSelectMedia}
            onHoverAmbient={onAmbientChange}
          />
        )}

        <MediaRow
          title={discoverEngine === 'tmdb' ? 'Tendencias en Series' : 'Series populares'}
          subtitle="Fichas completas, temporadas y comprobación de fuentes"
          items={trendingSeries}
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
                    Emisión en vivo con guía EPG actualizada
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
          items={topRatedMedia}
          onSelect={onSelectMedia}
          onHoverAmbient={onAmbientChange}
        />
      </div>
    </div>
  );
};
