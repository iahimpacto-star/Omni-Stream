import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  MoreVertical,
  Play,
  Plus,
  RotateCcw,
  X,
} from 'lucide-react';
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
  const { state, activeProfile, getUnifiedProgress, toggleWatchlist, markItemWatched } =
    useMediaStore();
  const scrollRef = useRef<HTMLDivElement>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const [quickMenuItem, setQuickMenuItem] = useState<MediaItem | null>(null);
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

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const startLongPress = (item: MediaItem) => {
    clearLongPress();
    longPressTimerRef.current = window.setTimeout(() => {
      setQuickMenuItem(item);
      longPressTimerRef.current = null;
    }, 520);
  };

  return (
    <section className="relative group/row py-3 sm:py-4">
      {/* Row Header — Mobile 20px SemiBold, TV 20px SemiBold */}
      <div className="max-w-[1680px] mx-auto px-4 sm:px-10 md:pl-[104px] md:pr-12 flex items-center justify-between gap-4 mb-2.5 sm:mb-3.5">
        <div className="min-w-0">
          <h2 className="text-[19px] sm:text-[20px] font-semibold text-[#F7F9FC] md:text-white tracking-[-0.01em] leading-snug truncate">
            {title}
          </h2>
          {subtitle && (
            <p className="text-[12px] text-[#BCC5D2] md:text-[#808080] mt-0.5 truncate">
              {subtitle}
            </p>
          )}
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {actionLabel && onActionClick && (
            <button
              type="button"
              onClick={onActionClick}
              className="min-h-[40px] inline-flex items-center gap-1.5 px-2 text-[13px] font-semibold text-[#8CCAFF] md:text-[#B3B3B3] hover:text-white transition-colors cursor-pointer"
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

      {/* Horizontal Carousel Rail — Mobile 10px gap so 3rd/4th poster peeks at 360dp */}
      <div className="relative max-w-[1680px] mx-auto">
        <div
          ref={scrollRef}
          data-focus-row={title}
          className="flex overflow-x-auto no-scrollbar scroll-smooth px-4 sm:px-10 md:pl-[104px] md:pr-12 py-1.5 gap-2.5 sm:gap-3.5"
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
                  className={`group/card relative w-[248px] sm:w-[292px] lg:w-[310px] shrink-0 rounded-[16px] bg-[#141821] md:bg-[#1A1A1A] border border-[#303846] md:border-2 md:border-transparent hover:border-[#8CCAFF] md:hover:border-white focus-within:border-[#8CCAFF] md:focus-within:border-white overflow-hidden ${
                    lowPower
                      ? ''
                      : 'transition-all duration-[200ms] ease-[cubic-bezier(0.2,0,0,1)] md:hover:scale-[1.03]'
                  }`}
                >
                  <button
                    type="button"
                    data-focusable="true"
                    onFocus={handleHoverOrFocus}
                    onClick={() => (onQuickPlay ? onQuickPlay(item) : onSelect(item))}
                    className="w-full text-left block cursor-pointer outline-none"
                  >
                    <div className="relative aspect-video overflow-hidden bg-[#202632] md:bg-[#242424]">
                      <MediaArtwork
                        src={ep?.thumbnail || item.backdrop || item.poster}
                        alt={item.title}
                        title={item.title}
                        palette={item.artworkPalette}
                        variant="backdrop"
                        showTitleOnFallback={false}
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-[#090B10]/85 md:from-[#0D0D0D]/85 via-black/15 to-transparent" />
                      <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover/card:opacity-100 group-focus-within/card:opacity-100 transition-opacity duration-150">
                        <span className="w-11 h-11 rounded-full bg-[#F7F9FC] text-[#10141C] flex items-center justify-center shadow-2xl">
                          <Play className="w-5 h-5 fill-current ml-0.5" />
                        </span>
                      </div>
                      <div className="absolute bottom-0 inset-x-0 h-[4px] bg-white/20">
                        <div
                          className="h-full bg-[#8CCAFF] md:bg-white"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>

                    <div className="p-3 bg-[#141821] md:bg-[#1A1A1A]">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-[14px] font-semibold text-[#F7F9FC] md:text-white truncate">
                          {item.title}
                        </h3>
                        {remainingSec > 0 && (
                          <span className="text-[12px] text-[#8CCAFF] md:text-[#808080] font-medium shrink-0 tabular-nums">
                            -{formatVideoSeconds(remainingSec)}
                          </span>
                        )}
                      </div>
                      <div className="text-[12px] text-[#BCC5D2] md:text-[#B3B3B3] mt-0.5 truncate">
                        {ep
                          ? `T${ep.seasonNumber} · E${ep.episodeNumber} · ${ep.title}`
                          : `${item.year > 1900 ? item.year : ''}`}
                      </div>
                    </div>
                  </button>

                  {(onRestart || onMarkFinished || onRemoveContinue) && (
                    <div className="absolute top-2 right-2 flex items-center gap-1 opacity-100 md:opacity-0 md:group-hover/card:opacity-100 focus-within:opacity-100 transition-opacity">
                      {onRestart && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRestart(item);
                          }}
                          title="Reiniciar desde el principio"
                          aria-label={`Reiniciar ${item.title}`}
                          className="w-8 h-8 rounded-full bg-[#090B10]/85 hover:bg-white text-white hover:text-[#10141C] border border-white/15 flex items-center justify-center cursor-pointer"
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
                          className="w-8 h-8 rounded-full bg-[#090B10]/85 hover:bg-white text-white hover:text-[#10141C] border border-white/15 flex items-center justify-center cursor-pointer"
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
                          className="w-8 h-8 rounded-full bg-[#090B10]/85 hover:bg-[#FF9292] text-white hover:text-[#10141C] border border-white/15 flex items-center justify-center cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            }

            // 2:3 vertical poster card — mobile 112px (108-120dp) + 8px radius, TV/desktop 154-196px + 12px radius
            return (
              <div
                key={item.id}
                className="group/card relative shrink-0 w-[112px] sm:w-[154px] lg:w-[172px] 2xl:w-[196px]"
              >
                <button
                  type="button"
                  data-focusable="true"
                  data-testid="nuvio-poster-card"
                  onClick={() => onSelect(item)}
                  onMouseEnter={handleHoverOrFocus}
                  onFocus={handleHoverOrFocus}
                  onTouchStart={() => startLongPress(item)}
                  onTouchEnd={clearLongPress}
                  onTouchMove={clearLongPress}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setQuickMenuItem(item);
                  }}
                  className={`w-full text-left rounded-[8px] sm:rounded-[12px] cursor-pointer outline-none ${
                    lowPower
                      ? ''
                      : 'transition-transform duration-[200ms] ease-[cubic-bezier(0.2,0,0,1)] md:hover:scale-[1.04] md:focus-visible:scale-[1.04]'
                  }`}
                >
                  <div className="relative aspect-[2/3] rounded-[8px] sm:rounded-[12px] overflow-hidden bg-[#141821] md:bg-[#242424] border border-[#303846]/70 md:border-2 md:border-transparent group-hover/card:border-[#8CCAFF] md:group-hover/card:border-white group-focus-visible/card:border-[#8CCAFF] md:group-focus-visible/card:border-white transition-colors duration-[180ms]">
                    <MediaArtwork
                      src={item.poster}
                      alt={item.title}
                      title={item.title}
                      subtitle={item.year > 1900 ? String(item.year) : undefined}
                      palette={item.artworkPalette}
                      variant="poster"
                    />

                    {isWatched && (
                      <span
                        title="Visto"
                        className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-[#090B10]/85 border border-[#65D6A3]/50 md:border-white/25 text-[#65D6A3] md:text-white flex items-center justify-center backdrop-blur-md"
                      >
                        <Check className="w-3.5 h-3.5 stroke-[2.75]" />
                      </span>
                    )}

                    {pct > 0 && !progress?.completed && (
                      <div className="absolute bottom-0 inset-x-0 h-[3px] bg-white/20">
                        <div
                          className="h-full bg-[#8CCAFF] md:bg-white"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    )}
                  </div>

                  <div className="mt-1.5 sm:mt-2 px-0.5">
                    <h3 className="text-[13px] font-medium text-[#F7F9FC] md:text-[#E6E6E6] group-hover/card:text-white group-focus-visible/card:text-white truncate leading-snug">
                      {item.title}
                    </h3>
                    <div className="flex items-center gap-1.5 text-[12px] text-[#BCC5D2] md:text-[#808080] mt-0.5">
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

                {/* Accessible quick-actions menu button (mirrors long-press) */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setQuickMenuItem(item);
                  }}
                  aria-label={`Opciones de ${item.title}`}
                  className="absolute top-1.5 left-1.5 w-7 h-7 rounded-full bg-[#090B10]/80 text-[#F7F9FC] border border-white/15 flex items-center justify-center opacity-0 group-hover/card:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
                >
                  <MoreVertical className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Quick Actions Sheet (long-press or menu button) */}
      {quickMenuItem && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Acciones para ${quickMenuItem.title}`}
          onClick={() => setQuickMenuItem(null)}
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-[16px] bg-[#202632] border border-[#303846] p-4 space-y-2 shadow-2xl"
          >
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#303846]">
              <div className="min-w-0">
                <h3 className="text-[15px] font-semibold text-[#F7F9FC] truncate">
                  {quickMenuItem.title}
                </h3>
                <p className="text-[12px] text-[#BCC5D2]">
                  {quickMenuItem.kind === 'series' ? 'Serie' : 'Película'}
                  {quickMenuItem.year > 1900 ? ` · ${quickMenuItem.year}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setQuickMenuItem(null)}
                aria-label="Cerrar menú"
                className="w-10 h-10 rounded-[12px] bg-[#141821] text-[#BCC5D2] hover:text-white flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                const target = quickMenuItem;
                setQuickMenuItem(null);
                onSelect(target);
              }}
              className="w-full min-h-[48px] px-4 rounded-[12px] bg-[#F7F9FC] text-[#10141C] font-semibold text-[14px] flex items-center gap-2.5 cursor-pointer"
            >
              <Play className="w-4 h-4 fill-current" />
              <span>Abrir ficha y fuentes</span>
            </button>

            <button
              type="button"
              onClick={() => {
                toggleWatchlist(quickMenuItem.id);
                setQuickMenuItem(null);
              }}
              className="w-full min-h-[48px] px-4 rounded-[12px] bg-[#141821] border border-[#303846] text-[#F7F9FC] font-medium text-[14px] flex items-center gap-2.5 cursor-pointer"
            >
              {activeProfile.watchlistIds.includes(quickMenuItem.id) ? (
                <>
                  <Check className="w-4 h-4 text-[#8CCAFF]" />
                  <span>Quitar de Mi lista</span>
                </>
              ) : (
                <>
                  <Plus className="w-4 h-4" />
                  <span>Añadir a Mi lista</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                markItemWatched(
                  quickMenuItem.id,
                  undefined,
                  quickMenuItem.episodes?.map((e) => e.id)
                );
                setQuickMenuItem(null);
              }}
              className="w-full min-h-[48px] px-4 rounded-[12px] bg-[#141821] border border-[#303846] text-[#F7F9FC] font-medium text-[14px] flex items-center gap-2.5 cursor-pointer"
            >
              <Check className="w-4 h-4 text-[#65D6A3]" />
              <span>Marcar como vista</span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
};
