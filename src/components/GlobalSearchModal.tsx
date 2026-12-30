import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Film, Loader2, Radio, Search, Tv, X } from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import { searchRealCatalog } from '../services/catalogService';
import type { LiveChannel, MediaItem } from '../types/media';
import { formatSourceCornerBadge, getReleaseState } from '../utils/qualityRanker';
import { SearchSectionSkeleton } from './CatalogSkeletons';
import { ChannelLogo, MediaArtwork } from './MediaArtwork';

interface GlobalSearchModalProps {
  onClose: () => void;
  onSelectMedia: (item: MediaItem) => void;
  onSelectChannel: (channel: LiveChannel) => void;
}

export const GlobalSearchModal: React.FC<GlobalSearchModalProps> = ({
  onClose,
  onSelectMedia,
  onSelectChannel,
}) => {
  const {
    state,
    activeProfile,
    movies,
    series,
    liveChannels,
    epgPrograms,
    matchItemSources,
    registerCatalogItem,
  } = useMediaStore();

  const [query, setQuery] = useState('');
  const [remoteMovies, setRemoteMovies] = useState<MediaItem[]>([]);
  const [remoteSeries, setRemoteSeries] = useState<MediaItem[]>([]);
  const [searchingRemote, setSearchingRemote] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const trimmed = query.trim();
  const trimmedLower = trimmed.toLowerCase();

  // Debounced live real catalog search against TMDB / Cinemeta
  useEffect(() => {
    if (trimmed.length < 2) {
      setRemoteMovies([]);
      setRemoteSeries([]);
      setSearchingRemote(false);
      return;
    }

    let cancelled = false;
    setSearchingRemote(true);

    const timer = window.setTimeout(async () => {
      try {
        const res = await searchRealCatalog(trimmed, {
          tmdbApiKey: state.settings.tmdbApiKey,
          region: state.settings.region,
          language: state.settings.language,
        });
        if (cancelled) return;

        const attach = (items: MediaItem[]) =>
          items
            .filter((item) => (!activeProfile.isKids ? true : item.isKidsFriendly))
            .map((item) => ({
              ...item,
              sources: matchItemSources(item),
            }));

        setRemoteMovies(attach(res.movies));
        setRemoteSeries(attach(res.series));
      } catch {
        if (!cancelled) {
          setRemoteMovies([]);
          setRemoteSeries([]);
        }
      } finally {
        if (!cancelled) setSearchingRemote(false);
      }
    }, 260);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    trimmed,
    state.settings.tmdbApiKey,
    state.settings.region,
    state.settings.language,
    activeProfile.isKids,
    matchItemSources,
  ]);

  const mergeUnique = (local: MediaItem[], remote: MediaItem[], limit = 8): MediaItem[] => {
    const map = new Map<string, MediaItem>();
    for (const item of [...local, ...remote]) {
      const key = item.imdbId || (item.tmdbId ? `tmdb-${item.tmdbId}` : item.id);
      if (!map.has(key)) {
        map.set(key, item);
      }
    }
    return Array.from(map.values()).slice(0, limit);
  };

  const matchedMovies = useMemo(() => {
    if (!trimmedLower) return movies.slice(0, 4);
    const local = movies.filter((m) =>
      `${m.title} ${m.originalTitle || ''} ${m.genres.join(' ')} ${m.cast.join(' ')}`
        .toLowerCase()
        .includes(trimmedLower)
    );
    return mergeUnique(local, remoteMovies, 8);
  }, [movies, remoteMovies, trimmedLower]);

  const matchedSeries = useMemo(() => {
    if (!trimmedLower) return series.slice(0, 4);
    const local = series.filter((m) =>
      `${m.title} ${m.originalTitle || ''} ${m.genres.join(' ')} ${m.cast.join(' ')}`
        .toLowerCase()
        .includes(trimmedLower)
    );
    return mergeUnique(local, remoteSeries, 8);
  }, [series, remoteSeries, trimmedLower]);

  const matchedChannels = useMemo(() => {
    const now = Date.now();
    if (!trimmedLower) return liveChannels.slice(0, 4);
    return liveChannels
      .filter((ch) => {
        const currentProg = epgPrograms.find(
          (p) => (p.channelId === ch.id || p.channelId === ch.epgId) && p.startTime <= now && p.endTime > now
        );
        return `${ch.effectiveName} ${ch.effectiveGroup} ${ch.effectiveNumber} ${currentProg?.title || ''}`
          .toLowerCase()
          .includes(trimmedLower);
      })
      .slice(0, 6);
  }, [liveChannels, epgPrograms, trimmedLower]);

  const renderMediaRowItem = (item: MediaItem) => {
    const bestSrc = item.sources[0];
    const rel = getReleaseState(item.releaseDate);
    return (
      <button
        key={`${item.kind}-${item.id}`}
        type="button"
        onClick={() => {
          registerCatalogItem(item);
          onClose();
          onSelectMedia(item);
        }}
        className="flex items-center gap-3 p-2 rounded-xl hover:bg-white/[0.07] text-left transition-colors cursor-pointer"
      >
        <div className="w-11 aspect-[2/3] rounded-md overflow-hidden shrink-0 bg-[#090B10]">
          <MediaArtwork
            src={item.poster}
            alt={item.title}
            title={item.title}
            palette={item.artworkPalette}
            variant="thumb"
            showTitleOnFallback={false}
          />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-white truncate">{item.title}</div>
          <div className="text-xs text-slate-400 flex flex-wrap items-center gap-1.5 mt-0.5">
            <span className="font-mono tabular-nums">{item.year}</span>
            {item.rating > 0 && (
              <>
                <span>·</span>
                <span className="text-amber-400 font-mono tabular-nums">★ {item.rating.toFixed(1)}</span>
              </>
            )}
            {rel.isUpcoming && rel.countdownPill && (
              <span className="px-1.5 py-0.5 rounded bg-amber-400/20 text-amber-300 font-mono text-[10px] font-semibold">
                {rel.countdownPill}
              </span>
            )}
            {bestSrc && (
              <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 font-mono text-[10px] font-semibold">
                {formatSourceCornerBadge(bestSrc)}
              </span>
            )}
          </div>
        </div>
      </button>
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Buscador global"
      className="fixed inset-0 z-50 flex items-start justify-center pt-14 sm:pt-20 px-4 bg-black/80 backdrop-blur-md"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-3xl rounded-2xl bg-[#121620] border border-white/15 shadow-2xl overflow-hidden">
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-white/[0.08]">
          {searchingRemote ? (
            <Loader2 className="w-5 h-5 text-sky-400 animate-spin shrink-0" />
          ) : (
            <Search className="w-5 h-5 text-slate-400 shrink-0" />
          )}
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar películas, series reales, canales TV o programas EPG..."
            aria-label="Buscar en todo el catálogo"
            className="flex-1 bg-transparent text-sm sm:text-base text-white placeholder:text-slate-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar buscador"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[70vh] overflow-y-auto p-4 space-y-5">
          {/* Section 1: Películas */}
          <div>
            <div className="text-xs font-semibold text-slate-400 mb-2.5 flex items-center gap-1.5">
              <Film className="w-3.5 h-3.5 text-sky-400" />
              <span>{trimmed ? `Películas (${matchedMovies.length})` : 'Películas destacadas'}</span>
            </div>
            {searchingRemote && matchedMovies.length === 0 ? (
              <SearchSectionSkeleton />
            ) : matchedMovies.length === 0 ? (
              <div className="text-xs text-slate-500 py-1.5">No se encontraron películas.</div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {matchedMovies.map(renderMediaRowItem)}
              </div>
            )}
          </div>

          {/* Section 2: Series */}
          <div className="pt-3 border-t border-white/[0.08]">
            <div className="text-xs font-semibold text-slate-400 mb-2.5 flex items-center gap-1.5">
              <Tv className="w-3.5 h-3.5 text-amber-400" />
              <span>{trimmed ? `Series (${matchedSeries.length})` : 'Series destacadas'}</span>
            </div>
            {searchingRemote && matchedSeries.length === 0 ? (
              <SearchSectionSkeleton />
            ) : matchedSeries.length === 0 ? (
              <div className="text-xs text-slate-500 py-1.5">No se encontraron series.</div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {matchedSeries.map(renderMediaRowItem)}
              </div>
            )}
          </div>

          {/* Section 3: Canales TV */}
          <div className="pt-3 border-t border-white/[0.08]">
            <div className="text-xs font-semibold text-slate-400 mb-2.5 flex items-center gap-1.5">
              <Radio className="w-3.5 h-3.5 text-emerald-400" />
              <span>{trimmed ? `Canales TV (${matchedChannels.length})` : 'Canales TV en directo'}</span>
            </div>
            {matchedChannels.length === 0 ? (
              <div className="text-xs text-slate-500 py-1.5">No se encontraron canales en directo.</div>
            ) : (
              <div className="space-y-1.5">
                {matchedChannels.map((ch) => (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => {
                      onClose();
                      onSelectChannel(ch);
                    }}
                    className="w-full flex items-center justify-between gap-3 p-2.5 rounded-xl hover:bg-white/[0.07] text-left transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <ChannelLogo name={ch.effectiveName} logo={ch.logo} color={ch.logoColor} size="sm" />
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-white truncate">
                          <span className="font-mono text-xs text-slate-400 mr-1.5">{ch.effectiveNumber}</span>
                          {ch.effectiveName}
                        </div>
                        <div className="text-xs text-slate-400">{ch.effectiveGroup}</div>
                      </div>
                    </div>
                    <span className="font-mono text-xs text-sky-300 shrink-0">{ch.quality}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
