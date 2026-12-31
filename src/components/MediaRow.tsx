import React, { useEffect, useRef } from 'react';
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
  rowId?: string;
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

// Preserve horizontal scroll offsets per row across tab navigation (Nuvio Modern focus restoration)
const savedRowScrollLeft = new Map<string, number>();

export const MediaRow: React.FC<MediaRowProps> = ({
  title,
  subtitle,
  items,
  variant = 'poster',
  rowId,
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
  const storageKey = rowId || title;

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const saved = savedRowScrollLeft.get(storageKey);
    if (saved && saved > 0) {
      el.scrollLeft = saved;
    }
    const onScroll = () => {
      savedRowScrollLeft.set(storageKey, el.scrollLeft);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [storageKey]);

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
    <section className="relative group/row py-3.5 sm:py-4">
      {/* Row Header — exact NuvioTV SpacingTokens: headerBottom 14px, Title 18-20px SemiBold */}
      <div className="max-w-[1680px] mx-auto px-4 sm:px-10 md:pl-[104px] md:pr-12 flex items-baseline justify-between gap-4 mb-3.5">
        <div>
          <h2 className="text-[17px] sm:text-[20px] font-semibold text-white tracking-[-0.01em] leading-snug">
            {title}
          </h2>
          {subtitle && <p className="text-[12px] text-[#808080] mt-0.5">{subtitle}</p>}
        </div>

        <div className="flex items-center gap-3">
          {actionLabel && onActionClick && (
            <button
              type="button"
              onClick={onActionClick}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B3B3B3] hover:text-white transition-colors cursor-pointer"
            >
              <span>{actionLabel}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}

          <div className="hidden sm:flex items-center gap-1.5 opacity-0 group-hover/row:opacity-100 focus-within:opacity-100 transition-opacity duration-150">
            <button
              type="button"
              onClick={() => scrollByAmount(-1)}
              aria-label={`Desplazar ${title} a la izquierda`}
              className="w-8 h-8 rounded-full bg-[#1A1A1A] border border-white/[0.1] hover:bg-[#303030] flex items-center justify-center text-white transition-colors cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => scrollByAmount(1)}
              aria-label={`Desplazar ${title} a la derecha`}
              className="w-8 h-8 rounded-full bg-[#1A1A1A] border border-white/[0.1] hover:bg-[#303030] flex items-center justify-center text-white transition-colors cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Horizontal Carousel Rail — exact NuvioSpacing.rail.itemGap = 12px */}
      <div className="relative max-w-[1680px] mx-auto">
        <div
          ref={scrollRef}
          data-focus-row={title}
          className="flex overflow-x-auto no-scrollbar scroll-smooth px-4 sm:px-10 md:pl-[104px] md:pr-12 py-1.5 gap-3 sm:gap-3.5"
        >
          {items.map((item) => {
            const progress = getUnifiedProgress(item);
            const pct =
              progress && progress.durationSec > 0
                ? Math.min(
                    100,
                    Math.max(4, Math.round((progress.currentTimeSec / progress.durationSec) * 100))
                  )
                : 0;
            const isWatched = activeProfile.watchedMediaIds.includes(item.id);
            const remainingSec = progress
              ? Math.max(0, progress.durationSec - progress.currentTimeSec)
              : 0;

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
                  className={`group/card relative w-[256px] sm:w-[292px] lg:w-[310px] shrink-0 rounded-[16px] bg-[#1A1A1A] border-2 border-transparent hover:border-white focus-within:border-white overflow-hidden ${
                    lowPower
                      ? ''
                      : 'transition-all duration-[220ms] ease-[cubic-bezier(0.2,0,0,1)] hover:scale-[1.03]'
                  }`}
                >
                  <button
                    type="button"
                    data-focusable="true"
                    onFocus={handleHoverOrFocus}
                    onClick={() => (onQuickPlay ? onQuickPlay(item) : onSelect(item))}
                    className="w-full text-left block cursor-pointer outline-none"
                  >
                    <div className="relative aspect-video overflow-hidden bg-[#242424]">
                      <MediaArtwork
                        src={ep?.thumbnail || item.backdrop || item.poster}
                        alt={item.title}
                        title={item.title}
                        palette={item.artworkPalette}
                        variant="backdrop"
                        showTitleOnFallback={false}
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-[#0D0D0D]/85 via-black/15 to-transparent" />
                      <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover/card:opacity-100 group-focus-within/card:opacity-100 transition-opacity duration-150">
                        <span className="w-11 h-11 rounded-full bg-white text-[#0D0D0D] flex items-center justify-center shadow-2xl">
                          <Play className="w-5 h-5 fill-current ml-0.5" />
                        </span>
                      </div>
                      <div className="absolute bottom-0 inset-x-0 h-[3px] bg-white/20">
                        <div className="h-full bg-white" style={{ width: `${pct}%` }} />
                      </div>
                    </div>

                    <div className="p-3 bg-[#1A1A1A]">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-[14px] font-semibold text-white truncate">
                          {item.title}
                        </h3>
                        {remainingSec > 0 && (
                          <span className="text-[11px] text-[#808080] shrink-0 tabular-nums">
                            -{formatVideoSeconds(remainingSec)}
                          </span>
                        )}
                      </div>
                      <div className="text-[12px] text-[#B3B3B3] mt-0.5 truncate">
                        {ep
                          ? `T${ep.seasonNumber} · E${ep.episodeNumber} · ${ep.title}`
                          : `${item.year > 1900 ? item.year : ''}`}
                      </div>
                    </div>
                  </button>

                  {/* Discreet Continue Watching quick actions on hover/focus */}
                  {(onRestart || onMarkFinished || onRemoveContinue) && (
                    <div className="absolute top-2.5 right-2.5 flex items-center gap-1 opacity-0 group-hover/card:opacity-100 focus-within:opacity-100 transition-opacity">
                      {onRestart && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRestart(item);
                          }}
                          title="Reiniciar desde el principio"
                          aria-label={`Reiniciar ${item.title}`}
                          className="w-7 h-7 rounded-full bg-[#0D0D0D]/85 hover:bg-white text-white hover:text-[#0D0D0D] border border-white/15 flex items-center justify-center cursor-pointer"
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
                          className="w-7 h-7 rounded-full bg-[#0D0D0D]/85 hover:bg-white text-white hover:text-[#0D0D0D] border border-white/15 flex items-center justify-center cursor-pointer"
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
                          className="w-7 h-7 rounded-full bg-[#0D0D0D]/85 hover:bg-rose-500 text-white border border-white/15 flex items-center justify-center cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            }

            // Exact Nuvio 2:3 vertical poster card: rounded-[12px], #242424 card fill,
            // crisp 2px pure white focus border, zero badge clutter, calibrated widths per resolution
            return (
              <button
                key={item.id}
                type="button"
                data-focusable="true"
                data-testid="nuvio-poster-card"
                onClick={() => onSelect(item)}
                onMouseEnter={handleHoverOrFocus}
                onFocus={handleHoverOrFocus}
                className={`group/card relative shrink-0 text-left rounded-[12px] cursor-pointer w-[132px] sm:w-[154px] lg:w-[172px] 2xl:w-[196px] outline-none ${
                  lowPower
                    ? ''
                    : 'transition-transform duration-[220ms] ease-[cubic-bezier(0.2,0,0,1)] hover:scale-[1.04] focus-visible:scale-[1.04]'
                }`}
              >
                <div className="relative aspect-[2/3] rounded-[12px] overflow-hidden bg-[#242424] border-2 border-transparent group-hover/card:border-white group-focus-visible/card:border-white transition-colors duration-[200ms] shadow-[0_8px_24px_rgba(0,0,0,0.45)]">
                  <MediaArtwork
                    src={item.poster}
                    alt={item.title}
                    title={item.title}
                    subtitle={item.year > 1900 ? String(item.year) : undefined}
                    palette={item.artworkPalette}
                    variant="poster"
                  />

                  {/* Subtle Nuvio watched indicator ONLY */}
                  {isWatched && (
                    <span
                      title="Visto"
                      className="absolute top-2 right-2 w-6 h-6 rounded-full bg-[#0D0D0D]/80 border border-white/25 text-white flex items-center justify-center backdrop-blur-md"
                    >
                      <Check className="w-3.5 h-3.5 stroke-[2.75]" />
                    </span>
                  )}

                  {pct > 0 && !progress?.completed && (
                    <div className="absolute bottom-0 inset-x-0 h-[3px] bg-white/20">
                      <div className="h-full bg-white" style={{ width: `${pct}%` }} />
                    </div>
                  )}
                </div>

                <div className="mt-2 px-0.5">
                  <h3 className="text-[13px] font-medium text-[#E6E6E6] group-hover/card:text-white group-focus-visible/card:text-white truncate leading-snug">
                    {item.title}
                  </h3>
                  <div className="flex items-center gap-1.5 text-[11px] text-[#808080] mt-0.5">
                    {item.year > 1900 && <span className="tabular-nums">{item.year}</span>}
                    {item.rating > 0 && (
                      <>
                        {item.year > 1900 && <span aria-hidden="true">·</span>}
                        <span className="text-[#FFD700] font-medium tabular-nums">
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
