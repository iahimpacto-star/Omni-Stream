import React, { useMemo, useState } from 'react';
import { CalendarClock, Check, Plus, RefreshCw } from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import type { MediaItem } from '../types/media';
import { formatSourceCornerBadge, getReleaseState } from '../utils/qualityRanker';
import { GridSkeleton } from './CatalogSkeletons';
import { KeylessSpanishBanner } from './KeylessSpanishBanner';
import { MediaArtwork } from './MediaArtwork';

interface UpcomingViewProps {
  onSelectMedia: (item: MediaItem) => void;
  onOpenSettings: () => void;
  onAmbientChange: (color: string) => void;
}

export const UpcomingView: React.FC<UpcomingViewProps> = ({
  onSelectMedia,
  onOpenSettings,
  onAmbientChange,
}) => {
  const {
    upcomingMedia,
    discoverLoading,
    hasTmdbKey,
    state,
    activeProfile,
    toggleWatchlist,
    refreshDiscoverCatalog,
  } = useMediaStore();

  const [kindFilter, setKindFilter] = useState<'all' | 'movie' | 'series'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const filteredUpcoming = useMemo(() => {
    const nowMs = Date.now();
    const q = searchQuery.trim().toLowerCase();
    return upcomingMedia
      .filter((item) => {
        if (kindFilter !== 'all' && item.kind !== kindFilter) return false;
        if (q && !item.title.toLowerCase().includes(q) && !item.genres.some((g) => g.toLowerCase().includes(q))) {
          return false;
        }
        return getReleaseState(item.releaseDate, nowMs).isUpcoming;
      })
      .sort((a, b) => (a.releaseDate || '9999-12-31').localeCompare(b.releaseDate || '9999-12-31'));
  }, [upcomingMedia, kindFilter, searchQuery]);

  const movieCount = useMemo(() => upcomingMedia.filter((m) => m.kind === 'movie').length, [upcomingMedia]);
  const seriesCount = useMemo(() => upcomingMedia.filter((m) => m.kind === 'series').length, [upcomingMedia]);

  return (
    <div className="pt-24 pb-20 max-w-[1440px] mx-auto px-4 sm:px-8">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-6">
        <div>
          <div className="inline-flex items-center gap-2 text-xs font-semibold text-amber-300 mb-1.5">
            <CalendarClock className="w-4 h-4" />
            <span>Calendario de estrenos · Región {state.settings.region || 'ES'}</span>
          </div>
          <h1 className="font-display text-2xl sm:text-4xl font-extrabold text-white tracking-tight">
            Próximos estrenos
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Ordenados del estreno más cercano al más lejano con cuenta atrás en tiempo real.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center bg-[#121620] border border-white/[0.08] rounded-xl p-1">
            {[
              { id: 'all' as const, label: `Todos (${upcomingMedia.length})` },
              { id: 'movie' as const, label: `Películas (${movieCount})` },
              { id: 'series' as const, label: `Series (${seriesCount})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setKindFilter(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  kindFilter === tab.id ? 'bg-white text-[#090B10]' : 'text-slate-300 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filtrar estrenos..."
            className="bg-[#121620] border border-white/[0.08] rounded-xl px-3.5 py-2 text-xs text-white placeholder:text-slate-500 w-44 sm:w-52"
          />

          <button
            type="button"
            onClick={() => void refreshDiscoverCatalog(true)}
            disabled={discoverLoading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/[0.07] hover:bg-white/[0.12] border border-white/[0.08] text-xs font-medium text-slate-200 transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${discoverLoading ? 'animate-spin' : ''}`} />
            <span>Actualizar</span>
          </button>
        </div>
      </div>

      {/* Compact dismissible TMDB Spanish banner when keyless */}
      <KeylessSpanishBanner onOpenTmdbSettings={onOpenSettings} className="mb-6" />

      {/* Grid or Skeleton */}
      {discoverLoading && upcomingMedia.length === 0 ? (
        <GridSkeleton count={12} />
      ) : filteredUpcoming.length === 0 ? (
        <div className="rounded-2xl bg-[#121620] border border-white/[0.08] p-12 text-center">
          <CalendarClock className="w-8 h-8 text-slate-500 mx-auto mb-3" />
          <h2 className="font-display text-lg font-bold text-white mb-1">
            No hay próximos estrenos para este filtro
          </h2>
          <p className="text-sm text-slate-400 mb-4 max-w-md mx-auto">
            {kindFilter === 'movie' && !hasTmdbKey
              ? 'Los estrenos futuros de cine por país requieren conectar una clave gratuita de TMDB en Ajustes.'
              : 'Prueba a cambiar el filtro o actualizar el calendario.'}
          </p>
          {!hasTmdbKey && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="px-4 py-2 rounded-xl bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 transition-colors cursor-pointer"
            >
              Configurar clave TMDB gratis
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4 sm:gap-5">
          {filteredUpcoming.map((item) => {
            const releaseState = getReleaseState(item.releaseDate);
            const inWatchlist = activeProfile.watchlistIds.includes(item.id);
            const bestSource = item.sources[0];

            return (
              <div
                key={item.id}
                onMouseEnter={() => onAmbientChange(item.ambientColor)}
                className="group/card relative flex flex-col"
              >
                <button
                  type="button"
                  data-focusable="true"
                  onClick={() => onSelectMedia(item)}
                  className="text-left w-full cursor-pointer"
                >
                  <div className="relative aspect-[2/3] rounded-xl overflow-hidden bg-[#121620] border border-white/[0.08] group-hover/card:border-white/30 transition-all group-hover/card:scale-[1.02]">
                    <MediaArtwork
                      src={item.poster}
                      alt={item.title}
                      title={item.title}
                      subtitle={releaseState.shortDateEs || String(item.year)}
                      palette={item.artworkPalette}
                      variant="poster"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-[#090B10]/90 via-transparent to-black/30" />

                    {/* Countdown badge */}
                    <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-md bg-amber-400 text-[#090B10] font-mono text-[10px] font-bold shadow-md">
                      {releaseState.countdownPill}
                    </span>

                    {/* Optional local source badge if exceptionally matched */}
                    {bestSource && (
                      <span className="absolute bottom-2.5 left-2.5 px-1.5 py-0.5 rounded bg-black/75 backdrop-blur-md border border-white/15 font-mono text-[10px] font-semibold text-sky-300">
                        {formatSourceCornerBadge(bestSource)}
                      </span>
                    )}

                    {/* Type indicator */}
                    <span className="absolute bottom-2.5 right-2.5 px-1.5 py-0.5 rounded bg-black/65 backdrop-blur-md text-[10px] font-medium text-slate-200">
                      {item.kind === 'series' ? 'Serie' : 'Cine'}
                    </span>
                  </div>

                  <div className="mt-2.5 px-0.5">
                    <h3 className="font-display text-sm font-semibold text-slate-100 group-hover/card:text-white truncate">
                      {item.title}
                    </h3>
                    <div className="text-xs text-amber-300/90 mt-0.5 truncate">
                      {releaseState.formattedDateEs || item.releaseDate}
                    </div>
                  </div>
                </button>

                {/* Quick watchlist bookmark */}
                <button
                  type="button"
                  onClick={() => toggleWatchlist(item.id)}
                  aria-label={inWatchlist ? 'Quitar de Mi Lista' : 'Seguir estreno en Mi Lista'}
                  title={inWatchlist ? 'En Mi Lista' : 'Guardar en Mi Lista'}
                  className={`absolute top-2.5 right-2.5 w-7 h-7 rounded-full backdrop-blur-md border flex items-center justify-center transition-colors cursor-pointer ${
                    inWatchlist
                      ? 'bg-sky-500 text-[#090B10] border-sky-300'
                      : 'bg-black/60 text-white border-white/20 hover:bg-white hover:text-[#090B10]'
                  }`}
                >
                  {inWatchlist ? <Check className="w-3.5 h-3.5 stroke-[2.5]" /> : <Plus className="w-3.5 h-3.5" />}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
