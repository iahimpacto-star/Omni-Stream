import React, { useRef } from 'react';
import { ArrowRight, Check, ChevronLeft, ChevronRight, Play, RotateCcw, X } from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import type { MediaItem } from '../types/media';
import { formatVideoSeconds } from '../utils/mediaParsers';
import { MediaArtwork } from './MediaArtwork';

interface MediaRowProps {
  title: string;
  subtitle?: string;
  items: MediaItem[];
  variant?: 'poster' | 'continue' | 'upcoming' | 'top10';
  actionLabel?: string;
  onActionClick?: () => void;
  onSelect: (item: MediaItem) => void;
  onQuickPlay?: (item: MediaItem) => void;
  onRestart?: (item: MediaItem) => void;
  onRemoveContinue?: (item: MediaItem) => void;
  onMarkFinished?: (item: MediaItem) => void;
  onHoverAmbient?: (color: string) => void;
  onFocusItem?: (item: MediaItem) => void;
}

export const MediaRow: React.FC<MediaRowProps> = ({
  title,
  subtitle,
  items,
  variant = 'poster',
  actionLabel,
  onActionClick,
  onSelect,
  onQuickPlay,
  onRestart,
  onRemoveContinue,
  onMarkFinished,
  onHoverAmbient,
  onFocusItem,
}) => {
  const { state, activeProfile, getUnifiedProgress } = useMediaStore();
  const scrollRef = useRef<HTMLDivElement>(null);
  const lowPower = state.settings.performanceMode === 'performance';

  if (items.length === 0) return null;

  const scrollByAmount = (direction: -1 | 1) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollBy({
      left: direction * Math.max(el.clientWidth * 0.78, 320),
      behavior: lowPower ? 'auto' : 'smooth',
    });
  };

  return (
    <section className="relative group/row py-4">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 flex items-baseline justify-between gap-4 mb-3">
        <div>
          <h2 className="font-display text-base sm:text-lg font-bold text-white tracking-tight">
            {title}
          </h2>
          {subtitle && <p className="text-xs text-slate-400 mt-0.5">{subtitle}</p>}
        </div>

        <div className="flex items-center gap-3">
          {actionLabel && onActionClick && (
            <button
              type="button"
              onClick={onActionClick}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-300 hover:text-white transition-colors cursor-pointer"
            >
              <span>{actionLabel}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}

          <div className="hidden sm:flex items-center gap-1.5 opacity-0 group-hover/row:opacity-100 focus-within:opacity-100 transition-opacity">
            <button
              type="button"
              onClick={() => scrollByAmount(-1)}
              aria-label={`Desplazar ${title} a la izquierda`}
              className="w-8 h-8 rounded-lg bg-[#12141C] border border-white/10 hover:bg-white/15 flex items-center justify-center text-slate-200 transition-colors cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => scrollByAmount(1)}
              aria-label={`Desplazar ${title} a la derecha`}
              className="w-8 h-8 rounded-lg bg-[#12141C] border border-white/10 hover:bg-white/15 flex items-center justify-center text-slate-200 transition-colors cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      <div className="relative max-w-[1440px] mx-auto">
        <div
          ref={scrollRef}
          data-focus-row={title}
          className="flex overflow-x-auto no-scrollbar scroll-smooth px-4 sm:px-8 py-1.5 gap-3.5 sm:gap-4"
        >
          {items.map((item) => {
            const progress = getUnifiedProgress(item);
            const pct =
              progress && progress.durationSec > 0
                ? Math.min(100, Math.max(4, Math.round((progress.currentTimeSec / progress.durationSec) * 100)))
                : 0;
            const isWatched = activeProfile.watchedMediaIds.includes(item.id);
            const remainingSec = progress ? Math.max(0, progress.durationSec - progress.currentTimeSec) : 0;

            const handleHoverOrFocus = () => {
              onHoverAmbient?.(item.ambientColor);
              onFocusItem?.(item);
            };

            if (variant === 'continue') {
              const ep = progress?.episodeId
                ? item.episodes?.find((e) => e.id === progress.episodeId)
                : undefined;

              return (
                <div
                  key={item.id}
                  onMouseEnter={handleHoverOrFocus}
                  className={`group/card relative w-[275px] sm:w-[310px] shrink-0 rounded-xl bg-[#11131A] border border-white/[0.07] hover:border-white/30 overflow-hidden ${
                    lowPower ? '' : 'transition-transform duration-200 hover:scale-[1.02]'
                  }`}
                >
                  <button
                    type="button"
                    data-focusable="true"
                    onFocus={handleHoverOrFocus}
                    onClick={() => (onQuickPlay ? onQuickPlay(item) : onSelect(item))}
                    className="w-full text-left block cursor-pointer"
                  >
                    <div className="relative aspect-video overflow-hidden bg-[#07080B]">
                      <MediaArtwork
                        src={ep?.thumbnail || item.backdrop || item.poster}
                        alt={item.title}
                        title={item.title}
                        palette={item.artworkPalette}
                        variant="backdrop"
                        showTitleOnFallback={false}
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-[#07080B]/90 via-black/15 to-transparent" />
                      <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover/card:opacity-100 transition-opacity">
                        <span className="w-11 h-11 rounded-full bg-white text-[#07080B] flex items-center justify-center shadow-xl">
                          <Play className="w-5 h-5 fill-current ml-0.5" />
                        </span>
                      </div>
                      <div className="absolute bottom-0 inset-x-0 h-1 bg-white/20">
                        <div className="h-full bg-white" style={{ width: `${pct}%` }} />
                      </div>
                    </div>

                    <div className="p-3">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="font-display text-sm font-semibold text-white truncate">
                          {item.title}
                        </h3>
                        {remainingSec > 0 && (
                          <span className="font-mono text-[11px] text-slate-400 shrink-0 tabular-nums">
                            -{formatVideoSeconds(remainingSec)}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5 truncate">
                        {ep
                          ? `T${ep.seasonNumber} E${ep.episodeNumber} · ${ep.title}`
                          : `${item.year > 1900 ? item.year : ''}`}
                      </div>
                    </div>
                  </button>

                  {/* Quick Continue Watching controls on hover/focus */}
                  {(onRestart || onMarkFinished || onRemoveContinue) && (
                    <div className="absolute top-2 right-2 flex items-center gap-1 opacity-0 group-hover/card:opacity-100 focus-within:opacity-100 transition-opacity">
                      {onRestart && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRestart(item);
                          }}
                          title="Reiniciar desde el principio"
                          aria-label={`Reiniciar ${item.title}`}
                          className="w-7 h-7 rounded-lg bg-black/75 hover:bg-white text-slate-200 hover:text-[#07080B] border border-white/15 flex items-center justify-center cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {onMarkFinished && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onMarkFinished(item);
                          }}
                          title="Marcar como visto"
                          aria-label={`Marcar ${item.title} como visto`}
                          className="w-7 h-7 rounded-lg bg-black/75 hover:bg-emerald-400 text-slate-200 hover:text-[#07080B] border border-white/15 flex items-center justify-center cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {onRemoveContinue && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveContinue(item);
                          }}
                          title="Quitar de Continuar viendo"
                          aria-label={`Quitar ${item.title} de Continuar viendo`}
                          className="w-7 h-7 rounded-lg bg-black/75 hover:bg-rose-500 text-slate-200 hover:text-white border border-white/15 flex items-center justify-center cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            }

            // Nuvio-faithful clean vertical poster: ZERO provider badge clutter on Home!
            return (
              <button
                key={item.id}
                type="button"
                data-focusable="true"
                onClick={() => onSelect(item)}
                onMouseEnter={handleHoverOrFocus}
                onFocus={handleHoverOrFocus}
                className={`group/card relative shrink-0 text-left rounded-xl cursor-pointer w-[144px] sm:w-[172px] outline-none ${
                  lowPower ? '' : 'transition-transform duration-200 hover:scale-[1.035] focus-visible:scale-[1.04]'
                }`}
              >
                <div className="relative aspect-[2/3] rounded-xl overflow-hidden bg-[#11131A] border border-white/[0.08] group-hover/card:border-white/45 group-focus-visible/card:border-white transition-colors shadow-lg">
                  <MediaArtwork
                    src={item.poster}
                    alt={item.title}
                    title={item.title}
                    subtitle={item.year > 1900 ? String(item.year) : undefined}
                    palette={item.artworkPalette}
                    variant="poster"
                  />

                  {/* Subtle watched check ONLY (no provider badges on Home!) */}
                  {isWatched && (
                    <span
                      title="Visto"
                      className="absolute top-2 right-2 w-6 h-6 rounded-full bg-black/75 border border-emerald-400/50 text-emerald-300 flex items-center justify-center backdrop-blur-md"
                    >
                      <Check className="w-3.5 h-3.5 stroke-[3]" />
                    </span>
                  )}

                  {pct > 0 && !progress?.completed && (
                    <div className="absolute bottom-0 inset-x-0 h-1 bg-white/20">
                      <div className="h-full bg-white" style={{ width: `${pct}%` }} />
                    </div>
                  )}
                </div>

                <div className="mt-2 px-0.5">
                  <h3 className="font-display text-[13px] font-semibold text-slate-200 group-hover/card:text-white truncate">
                    {item.title}
                  </h3>
                  <div className="flex items-center gap-1.5 text-[11px] text-slate-400 mt-0.5">
                    {item.year > 1900 && <span className="font-mono tabular-nums">{item.year}</span>}
                    {item.rating > 0 && (
                      <>
                        {item.year > 1900 && <span aria-hidden="true">·</span>}
                        <span className="text-amber-400/90 font-mono tabular-nums">
                          ★ {item.rating.toFixed(1)}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
};
