import React, { useRef } from 'react';
import { ArrowRight, Check, ChevronLeft, ChevronRight, Play } from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import type { MediaItem } from '../types/media';
import { formatVideoSeconds } from '../utils/mediaParsers';
import {
  formatSourceCornerBadge,
  getCompactQualityBadge,
  getReleaseState,
  isLowQualityStream,
} from '../utils/qualityRanker';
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
  onHoverAmbient?: (color: string) => void;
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
  onHoverAmbient,
}) => {
  const { activeProfile } = useMediaStore();
  const scrollRef = useRef<HTMLDivElement>(null);

  if (items.length === 0) return null;

  const scrollByAmount = (direction: -1 | 1) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollBy({ left: direction * Math.max(el.clientWidth * 0.78, 320), behavior: 'smooth' });
  };

  return (
    <section className="relative group/row py-5">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 flex items-baseline justify-between gap-4 mb-3.5">
        <div>
          <h2 className="font-display text-lg sm:text-xl font-bold text-white tracking-tight">
            {title}
          </h2>
          {subtitle && <p className="text-xs text-slate-400 mt-0.5">{subtitle}</p>}
        </div>

        <div className="flex items-center gap-3">
          {actionLabel && onActionClick && (
            <button
              type="button"
              onClick={onActionClick}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-300 hover:text-white transition-colors cursor-pointer"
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
              className="w-8 h-8 rounded-lg bg-[#121620] border border-white/10 hover:bg-white/15 flex items-center justify-center text-slate-200 transition-colors cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => scrollByAmount(1)}
              aria-label={`Desplazar ${title} a la derecha`}
              className="w-8 h-8 rounded-lg bg-[#121620] border border-white/10 hover:bg-white/15 flex items-center justify-center text-slate-200 transition-colors cursor-pointer"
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
          className={`flex overflow-x-auto no-scrollbar scroll-smooth px-4 sm:px-8 py-2 ${
            variant === 'top10' ? 'gap-6' : 'gap-4'
          }`}
        >
          {items.map((item, idx) => {
            const progress = activeProfile.progress[item.id];
            const pct =
              progress && progress.durationSec > 0
                ? Math.min(100, Math.max(4, Math.round((progress.currentTimeSec / progress.durationSec) * 100)))
                : 0;
            const isWatched = activeProfile.watchedMediaIds.includes(item.id);
            const watchedEpCount =
              item.kind === 'series' && item.episodes?.length
                ? item.episodes.filter((ep) => activeProfile.watchedEpisodeIds.includes(ep.id)).length
                : 0;
            const bestSource = item.sources[0];
            const releaseState = getReleaseState(item.releaseDate);
            const remainingSec = progress ? Math.max(0, progress.durationSec - progress.currentTimeSec) : 0;

            if (variant === 'continue') {
              const ep = progress?.episodeId
                ? item.episodes?.find((e) => e.id === progress.episodeId)
                : undefined;

              return (
                <div
                  key={item.id}
                  onMouseEnter={() => onHoverAmbient?.(item.ambientColor)}
                  className="group/card relative w-[290px] sm:w-[330px] shrink-0 rounded-xl bg-[#121620] border border-white/[0.08] hover:border-white/25 overflow-hidden transition-transform duration-200 hover:scale-[1.02]"
                >
                  <button
                    type="button"
                    data-focusable="true"
                    onClick={() => (onQuickPlay && bestSource ? onQuickPlay(item) : onSelect(item))}
                    className="w-full text-left block cursor-pointer"
                  >
                    <div className="relative aspect-video overflow-hidden bg-[#090B10]">
                      <MediaArtwork
                        src={ep?.thumbnail || item.backdrop || item.poster}
                        alt={item.title}
                        title={item.title}
                        palette={item.artworkPalette}
                        variant="backdrop"
                        showTitleOnFallback={false}
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-[#090B10]/90 via-black/20 to-transparent" />
                      <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover/card:opacity-100 transition-opacity">
                        <span className="w-12 h-12 rounded-full bg-white text-[#090B10] flex items-center justify-center shadow-lg">
                          <Play className="w-5 h-5 fill-current ml-0.5" />
                        </span>
                      </div>
                      <div className="absolute bottom-0 inset-x-0 h-1 bg-white/20">
                        <div className="h-full bg-sky-400" style={{ width: `${pct}%` }} />
                      </div>
                    </div>

                    <div className="p-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="font-display text-sm font-semibold text-white truncate">
                          {item.title}
                        </h3>
                        <span className="font-mono text-[11px] text-slate-400 shrink-0 tabular-nums">
                          -{formatVideoSeconds(remainingSec)}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 text-xs text-slate-400 mt-1 truncate">
                        {ep ? (
                          <span>
                            T{ep.seasonNumber} E{ep.episodeNumber} · {ep.title}
                          </span>
                        ) : (
                          <span>
                            {item.year}
                            {bestSource ? ` · ${getCompactQualityBadge(bestSource.quality)}` : ''}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                </div>
              );
            }

            const isTop10 = variant === 'top10';
            const distinctSourceTypes = Array.from(new Set(item.sources.map((s) => s.sourceType)));

            return (
              <button
                key={item.id}
                type="button"
                data-focusable="true"
                onClick={() => onSelect(item)}
                onMouseEnter={() => onHoverAmbient?.(item.ambientColor)}
                className={`group/card relative shrink-0 text-left rounded-xl transition-transform duration-200 hover:scale-[1.03] cursor-pointer focus-visible:scale-[1.03] ${
                  isTop10 ? 'flex items-end pl-9 sm:pl-12 w-[198px] sm:w-[238px]' : 'w-[162px] sm:w-[192px]'
                }`}
              >
                {isTop10 && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none select-none absolute left-0 bottom-10 font-display font-black leading-none tracking-tighter text-[5.4rem] sm:text-[6.8rem] text-[#0C101A] z-0"
                    style={{
                      WebkitTextStroke: '2px rgba(255,255,255,0.42)',
                      textShadow: '0 8px 24px rgba(0,0,0,0.85)',
                    }}
                  >
                    {idx + 1}
                  </span>
                )}

                <div className="relative z-10 w-full">
                  <div className="relative aspect-[2/3] rounded-xl overflow-hidden bg-[#121620] border border-white/[0.08] group-hover/card:border-white/30 transition-colors">
                    <MediaArtwork
                      src={item.poster}
                      alt={item.title}
                      title={item.title}
                      subtitle={`${item.year} · ${item.genres[0] || ''}`}
                      palette={item.artworkPalette}
                      variant="poster"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-[#090B10]/85 via-transparent to-transparent opacity-80" />

                    {/* Upcoming countdown badge */}
                    {(variant === 'upcoming' || releaseState.isUpcoming) && releaseState.countdownPill && (
                      <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-md bg-amber-400 text-[#090B10] font-mono text-[10px] font-bold shadow">
                        {releaseState.countdownPill}
                      </span>
                    )}

                    {/* Unmistakable Visto / Episodes progress badge */}
                    {isWatched ? (
                      <span
                        title="Visto"
                        className="absolute top-2 right-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/95 text-[#06110B] font-semibold text-[10px] shadow-md"
                      >
                        <Check className="w-3 h-3 stroke-[3]" />
                        <span>Visto</span>
                      </span>
                    ) : watchedEpCount > 0 && item.episodes?.length ? (
                      <span
                        title={`${watchedEpCount} de ${item.episodes.length} episodios vistos`}
                        className="absolute top-2 right-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#090B10]/85 border border-emerald-400/45 text-emerald-300 font-mono text-[10px] font-semibold backdrop-blur-md"
                      >
                        <Check className="w-2.5 h-2.5 stroke-[3]" />
                        <span>
                          {watchedEpCount}/{item.episodes.length}
                        </span>
                      </span>
                    ) : null}

                    {/* Clean single corner availability badge when matched in user's local sources */}
                    {bestSource && (
                      <div className="absolute bottom-2.5 left-2.5 right-2.5 flex items-center justify-between gap-1.5">
                        <span
                          className={`font-mono text-[10px] font-semibold backdrop-blur-md px-2 py-0.5 rounded border truncate ${
                            isLowQualityStream(bestSource)
                              ? 'bg-amber-950/85 border-amber-400/35 text-amber-200'
                              : 'bg-black/75 border-white/15 text-sky-200'
                          }`}
                        >
                          {formatSourceCornerBadge(bestSource)}
                          {distinctSourceTypes.length > 1 ? ` +${distinctSourceTypes.length - 1}` : ''}
                        </span>
                      </div>
                    )}

                    {pct > 0 && !progress?.completed && (
                      <div className="absolute bottom-0 inset-x-0 h-1 bg-white/20">
                        <div className="h-full bg-sky-400" style={{ width: `${pct}%` }} />
                      </div>
                    )}
                  </div>

                  <div className="mt-2.5 px-0.5">
                    <h3 className="font-display text-sm font-semibold text-slate-100 group-hover/card:text-white truncate">
                      {item.title}
                    </h3>
                    {variant === 'upcoming' || releaseState.isUpcoming ? (
                      <div className="text-xs text-amber-300/90 mt-0.5 truncate">
                        {releaseState.formattedDateEs || item.releaseDate || item.year}
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5 text-xs text-slate-400 mt-0.5">
                        <span className="font-mono tabular-nums">{item.year}</span>
                        {item.rating > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-amber-400 font-mono tabular-nums">★ {item.rating.toFixed(1)}</span>
                          </>
                        )}
                        {item.sources.length > 1 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-slate-300">{item.sources.length} fuentes</span>
                          </>
                        )}
                      </div>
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
