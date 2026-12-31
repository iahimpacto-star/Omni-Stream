import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronLeft,
  ChevronRight,
  Info,
  Layers,
  Play,
  Plus,
} from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import type { MediaItem, StreamSource } from '../types/media';
import { formatDurationMinutes } from '../utils/mediaParsers';
import { MediaArtwork } from './MediaArtwork';

interface HeroBannerProps {
  items: MediaItem[];
  focusedItem?: MediaItem | null;
  onPlay: (item: MediaItem, source?: StreamSource) => void;
  onOpenDetail: (item: MediaItem) => void;
  onAmbientChange?: (color: string) => void;
}

export const HeroBanner: React.FC<HeroBannerProps> = ({
  items,
  focusedItem,
  onPlay,
  onOpenDetail,
  onAmbientChange,
}) => {
  const { state, activeProfile, toggleWatchlist, decidePlaybackForMedia, getUnifiedProgress } = useMediaStore();
  const [index, setIndex] = useState(0);
  const [hovered, setHovered] = useState(false);

  const slideCount = Math.min(items.length, 5);
  const safeIndex = slideCount ? index % slideCount : 0;
  const activeItem = focusedItem || items[safeIndex];
  const lowPower = state.settings.performanceMode === 'performance';

  // 220ms debounce before swapping high-res backdrop image during rapid carousel focus movement
  const [debouncedBackdropItem, setDebouncedBackdropItem] = useState<MediaItem | undefined>(activeItem);
  useEffect(() => {
    if (!activeItem) return;
    if (!focusedItem) {
      setDebouncedBackdropItem(activeItem);
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedBackdropItem(activeItem);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [activeItem, focusedItem]);

  useEffect(() => {
    if (debouncedBackdropItem && onAmbientChange) {
      onAmbientChange(debouncedBackdropItem.ambientColor);
    }
  }, [debouncedBackdropItem, onAmbientChange]);

  // Subtle rotation ONLY when user isn't hovering a carousel item (never auto-plays video!)
  useEffect(() => {
    if (focusedItem || slideCount <= 1 || hovered || lowPower) return;
    const timer = window.setInterval(() => {
      setIndex((i) => (i + 1) % slideCount);
    }, 9000);
    return () => window.clearInterval(timer);
  }, [focusedItem, slideCount, hovered, lowPower]);

  if (!activeItem) {
    return (
      <section className="relative pt-28 pb-12 px-4 sm:px-8 max-w-[1440px] mx-auto">
        <div className="rounded-2xl bg-[#101218] border border-white/[0.07] p-10 text-center">
          <h1 className="font-display text-2xl font-bold text-white mb-2">
            Conecta Plex, Stremio o IPTV
          </h1>
          <p className="text-sm text-slate-400">
            Añade tus proveedores en Ajustes para unificar películas, series y televisión en directo en un solo catálogo.
          </p>
        </div>
      </section>
    );
  }

  const backdropTarget = debouncedBackdropItem || activeItem;
  const decision = decidePlaybackForMedia(activeItem);
  const recommended = decision.recommended?.source;
  const inWatchlist = activeProfile.watchlistIds.includes(activeItem.id);
  const isWatched = activeProfile.watchedMediaIds.includes(activeItem.id);
  const progress = getUnifiedProgress(activeItem);
  const hasProgress = Boolean(progress && !progress.completed && progress.currentTimeSec > 10);

  return (
    <section
      aria-label="Contenido destacado"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="relative w-full min-h-[480px] lg:min-h-[580px] flex items-end overflow-hidden bg-[#07080B]"
    >
      {/* Full-bleed panoramic artwork — Nuvio Modern Layout style (static debounced image, zero auto-video!) */}
      <div className="absolute inset-0">
        <MediaArtwork
          src={backdropTarget.backdrop || backdropTarget.poster}
          alt={backdropTarget.title}
          title={backdropTarget.title}
          palette={backdropTarget.artworkPalette}
          variant="backdrop"
          showTitleOnFallback={false}
          className={lowPower ? '' : 'transition-opacity duration-500'}
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#07080B] via-[#07080B]/60 to-[#07080B]/20" />
        <div className="absolute inset-0 bg-gradient-to-r from-[#07080B]/95 via-[#07080B]/55 to-transparent" />
      </div>

      {/* Hero Content */}
      <div className="relative z-10 w-full max-w-[1440px] mx-auto px-4 sm:px-8 pt-24 pb-8 lg:pb-12">
        <div className="max-w-2xl">
          {/* Clean metadata line */}
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs sm:text-sm font-medium text-slate-300 mb-3">
            <span className="text-white/90 font-semibold">
              {activeItem.kind === 'series' ? 'Serie' : 'Película'}
            </span>
            {activeItem.year > 1900 && (
              <>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span className="font-mono tabular-nums">{activeItem.year}</span>
              </>
            )}
            {activeItem.durationMinutes > 0 && (
              <>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span className="font-mono tabular-nums">
                  {formatDurationMinutes(activeItem.durationMinutes)}
                </span>
              </>
            )}
            {activeItem.rating > 0 && (
              <>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span className="text-amber-400 font-mono tabular-nums">
                  ★ {activeItem.rating.toFixed(1)}
                </span>
              </>
            )}
            {activeItem.genres.length > 0 && (
              <>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span className="text-slate-300">{activeItem.genres.slice(0, 3).join(' · ')}</span>
              </>
            )}
            {isWatched && (
              <>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span className="inline-flex items-center gap-1 text-emerald-300 font-semibold">
                  <Check className="w-3.5 h-3.5 stroke-[3]" />
                  <span>Vista</span>
                </span>
              </>
            )}
          </div>

          {/* Content Logo or Cinematic Display Title */}
          {activeItem.logoUrl ? (
            <img
              src={activeItem.logoUrl}
              alt={activeItem.title}
              className="max-h-20 sm:max-h-24 w-auto object-contain mb-4 drop-shadow-2xl"
            />
          ) : (
            <h1
              className="font-display font-extrabold text-white tracking-tight leading-[1.06] mb-3.5"
              style={{ fontSize: 'clamp(2.1rem, 4.2vw, 3.6rem)', textWrap: 'balance' }}
            >
              {activeItem.title}
            </h1>
          )}

          {activeItem.synopsis && (
            <p className="text-sm sm:text-base text-slate-300/90 leading-relaxed line-clamp-3 mb-5 max-w-xl">
              {activeItem.synopsis}
            </p>
          )}

          {/* Primary Actions: Single Play/Continue + Ver fuentes + Mi lista + Detalles */}
          <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
            {recommended ? (
              <button
                type="button"
                data-focusable="true"
                onClick={() => onPlay(activeItem, recommended)}
                className="min-h-[44px] inline-flex items-center gap-2.5 px-6 py-2.5 rounded-xl bg-white text-[#07080B] font-bold text-sm hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Play className="w-4 h-4 fill-current" />
                <span>{hasProgress ? 'Continuar' : 'Reproducir'}</span>
              </button>
            ) : (
              <button
                type="button"
                data-focusable="true"
                onClick={() => onOpenDetail(activeItem)}
                className="min-h-[44px] inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-white text-[#07080B] font-bold text-sm hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Layers className="w-4 h-4" />
                <span>Ver fuentes</span>
              </button>
            )}

            <button
              type="button"
              data-focusable="true"
              onClick={() => toggleWatchlist(activeItem.id)}
              className={`min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-xl backdrop-blur-xl border font-medium text-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                inWatchlist
                  ? 'bg-white/15 border-white/30 text-white'
                  : 'bg-white/[0.07] border-white/[0.12] text-slate-100 hover:bg-white/[0.14]'
              }`}
            >
              {inWatchlist ? <Check className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
              <span>{inWatchlist ? 'En Mi lista' : 'Mi lista'}</span>
            </button>

            <button
              type="button"
              data-focusable="true"
              onClick={() => onOpenDetail(activeItem)}
              className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.13] text-slate-200 hover:text-white border border-white/[0.08] font-medium text-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Info className="w-4 h-4" />
              <span>Detalles</span>
            </button>
          </div>

          {/* Discreet recommendation caption */}
          <div className="mt-3 text-xs flex items-center gap-1.5">
            {decision.status === 'ready' ? (
              <span className="text-slate-300 font-medium">{decision.recommendationText}</span>
            ) : decision.status === 'no_confirmed_castilian' ? (
              <span className="inline-flex items-center gap-1.5 text-amber-300">
                <AlertCircle className="w-3.5 h-3.5" />
                <span>{decision.recommendationText}</span>
              </span>
            ) : null}
          </div>
        </div>

        {/* Slide indicator when not inspecting a focused carousel item */}
        {!focusedItem && items.length > 1 && (
          <div className="mt-6 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              {items.slice(0, 5).map((item, idx) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setIndex(idx)}
                  aria-label={`Destacar ${item.title}`}
                  className={`h-1 rounded-full transition-all cursor-pointer ${
                    idx === safeIndex ? 'w-9 bg-white' : 'w-3.5 bg-white/25 hover:bg-white/50'
                  }`}
                />
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setIndex((i) => (i - 1 + slideCount) % slideCount)}
                aria-label="Destacado anterior"
                className="w-8 h-8 rounded-lg bg-white/[0.07] hover:bg-white/[0.16] border border-white/10 flex items-center justify-center text-white transition-colors cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setIndex((i) => (i + 1) % slideCount)}
                aria-label="Siguiente destacado"
                className="w-8 h-8 rounded-lg bg-white/[0.07] hover:bg-white/[0.16] border border-white/10 flex items-center justify-center text-white transition-colors cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
