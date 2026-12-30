import React, { useEffect, useRef, useState } from 'react';
import {
  CalendarClock,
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
import {
  getCompactQualityBadge,
  getReleaseState,
  getSourceOriginShortName,
} from '../utils/qualityRanker';
import { MediaArtwork, SOURCE_TYPE_META } from './MediaArtwork';

interface HeroBannerProps {
  items: MediaItem[];
  onPlay: (item: MediaItem, source?: StreamSource) => void;
  onOpenDetail: (item: MediaItem) => void;
  onAmbientChange?: (color: string) => void;
}

export const HeroBanner: React.FC<HeroBannerProps> = ({
  items,
  onPlay,
  onOpenDetail,
  onAmbientChange,
}) => {
  const { activeProfile, toggleWatchlist } = useMediaStore();
  const [index, setIndex] = useState(0);
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);

  const slideCount = Math.min(items.length, 5);
  const safeIndex = slideCount ? index % slideCount : 0;
  const activeItem = items[safeIndex];

  useEffect(() => {
    if (activeItem && onAmbientChange) {
      onAmbientChange(activeItem.ambientColor);
    }
  }, [activeItem, onAmbientChange]);

  useEffect(() => {
    setSourceMenuOpen(false);
  }, [safeIndex]);

  // Netflix/Disney+ style smooth 8s hero showcase rotation (pauses on hover or open menu)
  useEffect(() => {
    if (slideCount <= 1 || hovered || sourceMenuOpen) return;
    const timer = window.setInterval(() => {
      setIndex((i) => (i + 1) % slideCount);
    }, 8000);
    return () => window.clearInterval(timer);
  }, [slideCount, hovered, sourceMenuOpen]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setSourceMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  if (!activeItem) {
    return (
      <section className="relative pt-28 pb-12 px-4 sm:px-8 max-w-[1440px] mx-auto">
        <div className="rounded-2xl bg-[#121620] border border-white/[0.08] p-10 text-center">
          <h1 className="font-display text-2xl font-bold text-white mb-2">Sin títulos visibles</h1>
          <p className="text-sm text-slate-400">
            Revisa tu conexión o actualiza el catálogo en Fuentes y Ajustes para cargar el catálogo real.
          </p>
        </div>
      </section>
    );
  }

  const inWatchlist = activeProfile.watchlistIds.includes(activeItem.id);
  const isWatched = activeProfile.watchedMediaIds.includes(activeItem.id);
  const winningSource = activeItem.sources[0];
  const hasPlayableSource = Boolean(winningSource);
  const releaseState = getReleaseState(activeItem.releaseDate);
  const progress = activeProfile.progress[activeItem.id];
  const hasProgress = Boolean(progress && !progress.completed && progress.currentTimeSec > 10);
  const uniqueSources = Array.from(new Set(activeItem.sources.map((s) => SOURCE_TYPE_META[s.sourceType].label)));

  return (
    <section
      aria-label="Contenido destacado"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="relative w-full min-h-[540px] lg:min-h-[630px] flex items-end overflow-hidden"
    >
      {/* Full-bleed Backdrop */}
      <div className="absolute inset-0">
        <MediaArtwork
          src={activeItem.backdrop || activeItem.poster}
          alt={activeItem.title}
          title={activeItem.title}
          palette={activeItem.artworkPalette}
          variant="backdrop"
          showTitleOnFallback={false}
          className="transition-opacity duration-500"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#090B10] via-[#090B10]/65 to-[#090B10]/25" />
        <div className="absolute inset-0 bg-gradient-to-r from-[#090B10]/95 via-[#090B10]/55 to-transparent" />
      </div>

      {/* Content */}
      <div className="relative z-10 w-full max-w-[1440px] mx-auto px-4 sm:px-8 pt-28 pb-10 lg:pb-14">
        <div className="max-w-3xl">
          {releaseState.isUpcoming && (
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-lg bg-amber-400/15 border border-amber-400/35 text-amber-200 text-xs font-semibold mb-3">
              <CalendarClock className="w-3.5 h-3.5 text-amber-300" />
              <span>{releaseState.countdownBanner}</span>
            </div>
          )}

          {/* Unboxed clean metadata line */}
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs sm:text-sm font-medium text-slate-300 mb-3">
            <span className="text-white font-semibold">
              {activeItem.kind === 'series' ? 'Serie destacada' : 'Película destacada'}
            </span>
            <span aria-hidden="true" className="text-slate-500">·</span>
            <span className="font-mono tabular-nums">{activeItem.year}</span>
            {activeItem.durationMinutes > 0 && (
              <>
                <span aria-hidden="true" className="text-slate-500">·</span>
                <span className="font-mono tabular-nums">
                  {formatDurationMinutes(activeItem.durationMinutes)}
                </span>
              </>
            )}
            {activeItem.rating > 0 && (
              <>
                <span aria-hidden="true" className="text-slate-500">·</span>
                <span className="text-amber-400 font-mono tabular-nums">
                  ★ {activeItem.rating.toFixed(1)}
                </span>
              </>
            )}
            {winningSource && (
              <>
                <span aria-hidden="true" className="text-slate-500">·</span>
                <span className="text-sky-300 font-semibold">{winningSource.quality}</span>
              </>
            )}
            <span aria-hidden="true" className="text-slate-500">·</span>
            <span>{activeItem.ageRating}</span>
            {isWatched && (
              <>
                <span aria-hidden="true" className="text-slate-500">·</span>
                <span className="inline-flex items-center gap-1 text-emerald-300 font-semibold">
                  <Check className="w-3.5 h-3.5 stroke-[3]" />
                  <span>Visto</span>
                </span>
              </>
            )}
          </div>

          <h1
            className="font-display font-extrabold text-white tracking-tight leading-[1.08] mb-3.5 max-w-2xl"
            style={{ fontSize: 'clamp(2.25rem, 4.4vw, 3.75rem)', textWrap: 'balance' }}
          >
            {activeItem.title}
          </h1>

          {activeItem.synopsis && (
            <p className="text-sm sm:text-base text-slate-300 leading-relaxed line-clamp-3 mb-4 max-w-xl">
              {activeItem.synopsis}
            </p>
          )}

          {/* Clean unboxed source / genre line */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400 mb-6">
            {uniqueSources.length > 0 ? (
              <>
                <span className="text-emerald-300 font-medium">Disponible en tus fuentes:</span>
                {uniqueSources.map((label, idx) => (
                  <React.Fragment key={label}>
                    {idx > 0 && <span aria-hidden="true">/</span>}
                    <span className="text-slate-200 font-medium">{label}</span>
                  </React.Fragment>
                ))}
                <span aria-hidden="true">·</span>
              </>
            ) : null}
            <span>{activeItem.genres.slice(0, 3).join(', ')}</span>
          </div>

          {/* Primary Actions */}
          <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
            {hasPlayableSource && !releaseState.isUpcoming && winningSource ? (
              <>
                <button
                  type="button"
                  onClick={() => onPlay(activeItem, winningSource)}
                  className="inline-flex items-center gap-2 px-5 py-2.5 sm:py-3 rounded-xl bg-white text-[#090B10] font-semibold text-sm hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Play className="w-4 h-4 fill-current" />
                  <span>
                    {hasProgress
                      ? 'Continuar reproducción'
                      : `Ver en ${getSourceOriginShortName(winningSource.sourceType)} · ${getCompactQualityBadge(winningSource.quality)}`}
                  </span>
                </button>

                <div className="relative" ref={popoverRef}>
                  <button
                    type="button"
                    onClick={() => setSourceMenuOpen((v) => !v)}
                    aria-expanded={sourceMenuOpen}
                    className="inline-flex items-center gap-2 px-4 py-2.5 sm:py-3 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] text-slate-200 hover:text-white backdrop-blur-xl border border-white/[0.1] font-medium text-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Layers className="w-4 h-4" />
                    <span>Elegir fuente ({activeItem.sources.length})</span>
                  </button>

                  {sourceMenuOpen && (
                    <div className="absolute left-0 mt-2 w-72 sm:w-80 rounded-xl bg-[#121620]/95 backdrop-blur-xl border border-white/15 shadow-2xl p-2 z-30">
                      <div className="px-2.5 py-1.5 text-xs font-medium text-slate-400">
                        Ordenado por mayor calidad disponible
                      </div>
                      <div className="space-y-1">
                        {activeItem.sources.map((src) => {
                          const meta = SOURCE_TYPE_META[src.sourceType];
                          return (
                            <button
                              key={src.id}
                              type="button"
                              onClick={() => {
                                setSourceMenuOpen(false);
                                onPlay(activeItem, src);
                              }}
                              className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg hover:bg-white/10 text-left transition-colors cursor-pointer"
                            >
                              <div className="min-w-0">
                                <div className="text-sm font-medium text-white truncate">{src.serverName}</div>
                                <div className="text-xs text-slate-400">
                                  {meta.label} · {src.format.toUpperCase()}
                                  {src.language ? ` · ${src.language}` : ''}
                                </div>
                              </div>
                              <span className="font-mono text-xs font-semibold text-sky-300 shrink-0">
                                {src.quality}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <button
                type="button"
                onClick={() => onOpenDetail(activeItem)}
                className="inline-flex items-center gap-2 px-5 py-2.5 sm:py-3 rounded-xl bg-white text-[#090B10] font-semibold text-sm hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Info className="w-4 h-4" />
                <span>
                  {releaseState.isUpcoming
                    ? 'Ver ficha del estreno'
                    : 'Ver disponibilidad y fuentes'}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => toggleWatchlist(activeItem.id)}
              className={`inline-flex items-center gap-2 px-4 py-2.5 sm:py-3 rounded-xl backdrop-blur-xl border font-medium text-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                inWatchlist
                  ? 'bg-sky-500/20 border-sky-400/40 text-sky-100 hover:bg-sky-500/30'
                  : 'bg-white/[0.08] border-white/[0.12] text-white hover:bg-white/[0.14]'
              }`}
            >
              {inWatchlist ? <Check className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
              <span>{inWatchlist ? 'En Mi Lista' : 'Mi Lista'}</span>
            </button>

            {hasPlayableSource && !releaseState.isUpcoming && (
              <button
                type="button"
                onClick={() => onOpenDetail(activeItem)}
                aria-label={`Ver detalles de ${activeItem.title}`}
                className="inline-flex items-center gap-2 px-4 py-2.5 sm:py-3 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 hover:text-white border border-white/[0.08] font-medium text-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Info className="w-4 h-4" />
                <span>Detalles</span>
              </button>
            )}
          </div>
        </div>

        {/* Slide switcher */}
        {items.length > 1 && (
          <div className="mt-8 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              {items.slice(0, 5).map((item, idx) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setIndex(idx)}
                  aria-label={`Destacar ${item.title}`}
                  className={`h-1.5 rounded-full transition-all cursor-pointer ${
                    idx === safeIndex ? 'w-10 bg-white' : 'w-4 bg-white/25 hover:bg-white/50'
                  }`}
                />
              ))}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setIndex((i) => (i - 1 + Math.min(items.length, 5)) % Math.min(items.length, 5))}
                aria-label="Destacado anterior"
                className="w-9 h-9 rounded-lg bg-white/[0.08] hover:bg-white/[0.16] border border-white/10 flex items-center justify-center text-white transition-colors cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setIndex((i) => (i + 1) % Math.min(items.length, 5))}
                aria-label="Siguiente destacado"
                className="w-9 h-9 rounded-lg bg-white/[0.08] hover:bg-white/[0.16] border border-white/10 flex items-center justify-center text-white transition-colors cursor-pointer"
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
