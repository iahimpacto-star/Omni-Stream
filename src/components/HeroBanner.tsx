import React, { useEffect, useMemo, useState } from 'react';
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
import { usePlatform } from '../context/PlatformContext';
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

/**
 * Exact NuvioTV Modern Layout Hero & NuvioMobile Editorial Hero:
 * - TV/Desktop: 540px+ full-bleed panoramic backdrop with Nuvio dual dark scrims (#0D0D0D),
 *   left-aligned logo (max 100px) / Inter Bold title, single-line metadata with #FFD700 star,
 *   220ms debounced dynamic update on poster focus, pure white primary CTA, and discreet
 *   OmniStream server availability (Plex · IPTV · Stremio).
 * - Mobile: Full-bleed vertical/cinematic hero fading into #0D0D0D with rounded-full white CTA.
 */
export const HeroBanner: React.FC<HeroBannerProps> = ({
  items,
  focusedItem,
  onPlay,
  onOpenDetail,
  onAmbientChange,
}) => {
  const { state, activeProfile, toggleWatchlist, decidePlaybackForMedia, getUnifiedProgress } =
    useMediaStore();
  const { isMobile } = usePlatform();
  const [index, setIndex] = useState(0);
  const [hovered, setHovered] = useState(false);

  const slideCount = Math.min(items.length, 5);
  const safeIndex = slideCount ? index % slideCount : 0;
  const activeItem = focusedItem || items[safeIndex];
  const lowPower = state.settings.performanceMode === 'performance';

  // Exact Nuvio 220ms debounce before swapping high-res backdrop during rapid carousel focus
  const [debouncedBackdropItem, setDebouncedBackdropItem] = useState<MediaItem | undefined>(
    activeItem
  );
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

  // Subtle rotation ONLY when user isn't hovering/focusing a carousel item (never auto-plays video!)
  useEffect(() => {
    if (focusedItem || slideCount <= 1 || hovered || lowPower) return;
    const timer = window.setInterval(() => {
      setIndex((i) => (i + 1) % slideCount);
    }, 9000);
    return () => window.clearInterval(timer);
  }, [focusedItem, slideCount, hovered, lowPower]);

  const availableProvidersLabel = useMemo(() => {
    if (!activeItem) return '';
    const order: Array<{ key: 'plex' | 'iptv' | 'stremio'; label: string }> = [
      { key: 'plex', label: 'Plex' },
      { key: 'iptv', label: 'IPTV' },
      { key: 'stremio', label: 'Stremio' },
    ];
    const present = order
      .filter(
        ({ key }) =>
          activeItem.sources.some((s) => s.sourceType === key) ||
          (key === 'iptv' && Boolean(activeItem.xtreamSeriesMeta))
      )
      .map((x) => x.label);
    return present.join(' · ');
  }, [activeItem]);

  if (!activeItem) {
    return (
      <section className="relative pt-24 md:pt-14 pb-12 px-4 sm:px-12 md:pl-[104px] max-w-[1680px] mx-auto">
        <div className="rounded-[20px] bg-[#1A1A1A] border border-white/[0.08] p-10 text-center">
          <h1 className="text-2xl font-bold text-white mb-2 tracking-tight">
            Conecta Plex, Stremio o IPTV
          </h1>
          <p className="text-sm text-[#B3B3B3]">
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
      data-testid="nuvio-modern-hero"
      aria-label="Contenido destacado"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="relative w-full min-h-[460px] sm:min-h-[520px] lg:min-h-[540px] 2xl:min-h-[600px] flex items-end overflow-hidden bg-[#0D0D0D]"
    >
      {/* Full-bleed panoramic artwork — NuvioTV Modern backdrop bleed behind floating sidebar */}
      <div className="absolute inset-0">
        <MediaArtwork
          src={
            isMobile
              ? backdropTarget.backdrop || backdropTarget.poster
              : backdropTarget.backdrop || backdropTarget.poster
          }
          alt={backdropTarget.title}
          title={backdropTarget.title}
          palette={backdropTarget.artworkPalette}
          variant="backdrop"
          showTitleOnFallback={false}
          className={
            lowPower ? '' : 'transition-opacity duration-[350ms] ease-[cubic-bezier(0.2,0,0,1)]'
          }
        />
        {/* Exact NuvioTV Modern multi-stop scrims blending into #0D0D0D */}
        <div className="absolute inset-0 bg-gradient-to-t from-[#0D0D0D] via-[#0D0D0D]/55 to-[#0D0D0D]/15" />
        <div className="absolute inset-0 bg-gradient-to-r from-[#0D0D0D] via-[#0D0D0D]/68 to-transparent" />
      </div>

      {/* Hero Content — exact NuvioTV 48px horizontal padding + floating sidebar clearance */}
      <div className="relative z-10 w-full max-w-[1680px] mx-auto px-4 sm:px-10 md:pl-[104px] md:pr-12 pt-24 md:pt-16 pb-8 lg:pb-10">
        <div className="max-w-2xl">
          {/* Content Logo (exact NuvioTV 100px max-height, 40% max-width) or Inter Bold Display Title */}
          {activeItem.logoUrl ? (
            <img
              src={activeItem.logoUrl}
              alt={activeItem.title}
              className="max-h-[80px] sm:max-h-[100px] max-w-[72%] sm:max-w-[420px] w-auto object-contain mb-4 drop-shadow-[0_6px_24px_rgba(0,0,0,0.8)]"
            />
          ) : (
            <h1
              className="font-bold text-white tracking-[-0.02em] leading-[1.12] mb-3"
              style={{ fontSize: 'clamp(1.95rem, 3.6vw, 3rem)', textWrap: 'balance' }}
            >
              {activeItem.title}
            </h1>
          )}

          {/* Exact Nuvio Clean Metadata Strip */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] sm:text-[14px] font-medium text-[#B3B3B3] mb-3">
            <span className="text-white font-semibold">
              {activeItem.kind === 'series' ? 'Serie' : 'Película'}
            </span>
            {activeItem.year > 1900 && (
              <>
                <span aria-hidden="true" className="text-[#808080]">·</span>
                <span className="tabular-nums">{activeItem.year}</span>
              </>
            )}
            {activeItem.durationMinutes > 0 && (
              <>
                <span aria-hidden="true" className="text-[#808080]">·</span>
                <span className="tabular-nums">
                  {formatDurationMinutes(activeItem.durationMinutes)}
                </span>
              </>
            )}
            {activeItem.rating > 0 && (
              <>
                <span aria-hidden="true" className="text-[#808080]">·</span>
                <span className="text-[#FFD700] font-semibold tabular-nums">
                  ★ {activeItem.rating.toFixed(1)}
                </span>
              </>
            )}
            {activeItem.genres.length > 0 && (
              <>
                <span aria-hidden="true" className="text-[#808080]">·</span>
                <span className="text-[#B3B3B3]">{activeItem.genres.slice(0, 3).join(' · ')}</span>
              </>
            )}
            {isWatched && (
              <>
                <span aria-hidden="true" className="text-[#808080]">·</span>
                <span className="inline-flex items-center gap-1 text-white font-semibold">
                  <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                  <span>Vista</span>
                </span>
              </>
            )}
          </div>

          {activeItem.synopsis && (
            <p className="text-[14px] sm:text-[15px] text-[#B3B3B3] leading-[1.45] line-clamp-3 mb-5 max-w-xl">
              {activeItem.synopsis}
            </p>
          )}

          {/* Nuvio Action Row: Solid Pure White Primary CTA + Translucent Monochrome Secondary Buttons */}
          <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
            {recommended ? (
              <button
                type="button"
                data-focusable="true"
                onClick={() => onPlay(activeItem, recommended)}
                className={`min-h-[44px] inline-flex items-center justify-center gap-2.5 px-6 py-2.5 bg-white text-[#0D0D0D] font-semibold text-[14px] hover:bg-white/90 transition-all duration-[180ms] ease-[cubic-bezier(0.2,0,0,1)] whitespace-nowrap shrink-0 cursor-pointer ${
                  isMobile ? 'rounded-full flex-1 sm:flex-initial' : 'rounded-[12px]'
                }`}
              >
                <Play className="w-4 h-4 fill-current" />
                <span>{hasProgress ? 'Continuar' : 'Reproducir'}</span>
              </button>
            ) : (
              <button
                type="button"
                data-focusable="true"
                onClick={() => onOpenDetail(activeItem)}
                className={`min-h-[44px] inline-flex items-center justify-center gap-2 px-6 py-2.5 bg-white text-[#0D0D0D] font-semibold text-[14px] hover:bg-white/90 transition-all duration-[180ms] ease-[cubic-bezier(0.2,0,0,1)] whitespace-nowrap shrink-0 cursor-pointer ${
                  isMobile ? 'rounded-full flex-1 sm:flex-initial' : 'rounded-[12px]'
                }`}
              >
                <Layers className="w-4 h-4" />
                <span>Ver fuentes</span>
              </button>
            )}

            <button
              type="button"
              data-focusable="true"
              onClick={() => toggleWatchlist(activeItem.id)}
              className={`min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 backdrop-blur-xl border font-medium text-[14px] transition-all duration-[180ms] whitespace-nowrap shrink-0 cursor-pointer ${
                isMobile ? 'rounded-full' : 'rounded-[12px]'
              } ${
                inWatchlist
                  ? 'bg-[#303030] border-white/35 text-white'
                  : 'bg-[#242424]/85 border-white/[0.12] text-white hover:bg-[#303030]'
              }`}
            >
              {inWatchlist ? <Check className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
              <span>{inWatchlist ? 'En Mi lista' : 'Mi lista'}</span>
            </button>

            <button
              type="button"
              data-focusable="true"
              onClick={() => onOpenDetail(activeItem)}
              className={`min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 bg-[#1A1A1A]/85 hover:bg-[#303030] text-[#B3B3B3] hover:text-white border border-white/[0.1] font-medium text-[14px] transition-all duration-[180ms] whitespace-nowrap shrink-0 cursor-pointer ${
                isMobile ? 'rounded-full' : 'rounded-[12px]'
              }`}
            >
              <Info className="w-4 h-4" />
              <span>Detalles</span>
            </button>
          </div>

          {/* Discreet OmniStream Native Availability & Auto-Recommendation Line */}
          {(availableProvidersLabel || decision.recommendationText) && (
            <div className="mt-3.5 text-[12px] flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[#B3B3B3]">
              {availableProvidersLabel && (
                <span className="font-medium text-white/85">{availableProvidersLabel}</span>
              )}
              {availableProvidersLabel && decision.recommendationText && (
                <span aria-hidden="true" className="text-[#808080]">•</span>
              )}
              {decision.status === 'ready' ? (
                <span className="text-[#B3B3B3] font-medium">{decision.recommendationText}</span>
              ) : decision.status === 'no_confirmed_castilian' ? (
                <span className="inline-flex items-center gap-1.5 text-amber-300">
                  <AlertCircle className="w-3.5 h-3.5" />
                  <span>{decision.recommendationText}</span>
                </span>
              ) : null}
            </div>
          )}
        </div>

        {/* Minimal Nuvio Slide Indicators (hidden while inspecting a focused carousel poster) */}
        {!focusedItem && items.length > 1 && (
          <div className="mt-6 flex items-center justify-between gap-4">
            <div className="flex items-center gap-1.5">
              {items.slice(0, 5).map((item, idx) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setIndex(idx)}
                  aria-label={`Destacar ${item.title}`}
                  className={`h-1 rounded-full transition-all duration-[220ms] cursor-pointer ${
                    idx === safeIndex ? 'w-8 bg-white' : 'w-2.5 bg-white/25 hover:bg-white/50'
                  }`}
                />
              ))}
            </div>

            <div className="hidden sm:flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setIndex((i) => (i - 1 + slideCount) % slideCount)}
                aria-label="Destacado anterior"
                className="w-8 h-8 rounded-full bg-[#1A1A1A]/85 hover:bg-[#303030] border border-white/[0.1] flex items-center justify-center text-white transition-colors cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setIndex((i) => (i + 1) % slideCount)}
                aria-label="Siguiente destacado"
                className="w-8 h-8 rounded-full bg-[#1A1A1A]/85 hover:bg-[#303030] border border-white/[0.1] flex items-center justify-center text-white transition-colors cursor-pointer"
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
