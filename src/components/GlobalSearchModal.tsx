import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownUp,
  Clock,
  Film,
  Loader2,
  Mic,
  MicOff,
  Radio,
  Search,
  Trash2,
  Tv,
  X,
} from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import { searchRealCatalog } from '../services/catalogService';
import { levenshteinSimilarity, normalizeMediaTitle } from '../services/mediaMatchingEngine';
import { classifyCastilianLanguage } from '../services/playbackDecisionEngine';
import type { LiveChannel, MediaItem } from '../types/media';
import { SearchSectionSkeleton } from './CatalogSkeletons';
import { ChannelLogo, MediaArtwork } from './MediaArtwork';

interface GlobalSearchModalProps {
  onClose: () => void;
  onSelectMedia: (item: MediaItem) => void;
  onSelectChannel: (channel: LiveChannel) => void;
}

type TypeFilter = 'all' | 'movies' | 'series' | 'documentary' | 'tv';
type ProviderFilter = 'all' | 'plex' | 'iptv' | 'stremio';
type QualityFilter = 'all' | '4k' | '1080p';
type WatchedFilter = 'all' | 'unwatched' | 'watched';
type SortOption = 'relevance' | 'rating' | 'year_desc' | 'recent' | 'alpha';

type SpeechRecognitionCtor = new () => {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

function scoreTextMatch(queryNorm: string, candidates: string[]): number {
  if (!queryNorm) return 1;
  let best = 0;
  for (const raw of candidates) {
    if (!raw) continue;
    const norm = normalizeMediaTitle(raw).canonicalKey;
    if (!norm) continue;
    if (norm === queryNorm) return 100;
    if (norm.startsWith(queryNorm)) {
      best = Math.max(best, 92);
      continue;
    }
    if (norm.includes(queryNorm)) {
      best = Math.max(best, 80);
      continue;
    }
    if (queryNorm.length >= 4) {
      const sim = levenshteinSimilarity(queryNorm, norm);
      if (sim >= 0.72) {
        best = Math.max(best, Math.round(sim * 75));
      } else {
        // Check word-by-word fuzzy match for typo tolerance in longer titles
        const words = norm.split(' ');
        for (const w of words) {
          if (w.length >= 4 && levenshteinSimilarity(queryNorm, w) >= 0.78) {
            best = Math.max(best, 62);
            break;
          }
        }
      }
    }
  }
  return best;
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
    decidePlaybackForMedia,
    registerCatalogItem,
    addSearchHistory,
    clearSearchHistory,
  } = useMediaStore();

  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [providerFilter, setProviderFilter] = useState<ProviderFilter>('all');
  const [genreFilter, setGenreFilter] = useState<string>('all');
  const [yearFilter, setYearFilter] = useState<string>('all');
  const [qualityFilter, setQualityFilter] = useState<QualityFilter>('all');
  const [watchedFilter, setWatchedFilter] = useState<WatchedFilter>('all');
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  const [onlyCastilian, setOnlyCastilian] = useState(false);
  const [sortBy, setSortBy] = useState<SortOption>('relevance');
  const [remoteMovies, setRemoteMovies] = useState<MediaItem[]>([]);
  const [remoteSeries, setRemoteSeries] = useState<MediaItem[]>([]);
  const [searchingRemote, setSearchingRemote] = useState(false);
  const [listeningVoice, setListeningVoice] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<InstanceType<SpeechRecognitionCtor> | null>(null);

  const voiceSupported = useMemo(() => Boolean(getSpeechRecognitionCtor()), []);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
    };
  }, [onClose]);

  const handleToggleVoice = () => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;
    if (listeningVoice) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      setListeningVoice(false);
      return;
    }
    try {
      const rec = new Ctor();
      rec.lang = 'es-ES';
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      rec.onresult = (ev) => {
        const transcript = ev.results?.[0]?.[0]?.transcript?.trim();
        if (transcript) {
          setQuery(transcript);
          addSearchHistory(transcript);
        }
      };
      rec.onerror = () => setListeningVoice(false);
      rec.onend = () => setListeningVoice(false);
      recognitionRef.current = rec;
      setListeningVoice(true);
      rec.start();
    } catch {
      setListeningVoice(false);
    }
  };

  const trimmed = query.trim();
  const queryNorm = useMemo(() => normalizeMediaTitle(trimmed).canonicalKey, [trimmed]);
  const watchedSet = useMemo(() => new Set(activeProfile.watchedMediaIds), [activeProfile.watchedMediaIds]);

  // Progressive remote search (never delays instant local results)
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
    }, 240);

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

  const matchesMediaFilters = (item: MediaItem): boolean => {
    if (typeFilter === 'tv') return false;
    if (typeFilter === 'movies' && item.kind !== 'movie') return false;
    if (typeFilter === 'series' && item.kind !== 'series') return false;
    if (typeFilter === 'documentary' && !item.genres.some((g) => /documental|documentary/i.test(g))) {
      return false;
    }
    if (providerFilter === 'plex' && !item.sources.some((s) => s.sourceType === 'plex')) return false;
    if (
      providerFilter === 'iptv' &&
      !item.sources.some((s) => s.sourceType === 'iptv') &&
      !item.xtreamSeriesMeta
    ) {
      return false;
    }
    if (providerFilter === 'stremio' && !item.sources.some((s) => s.sourceType === 'stremio')) {
      return false;
    }
    if (
      genreFilter !== 'all' &&
      !item.genres.some((g) => g.toLowerCase() === genreFilter.toLowerCase())
    ) {
      return false;
    }
    if (yearFilter !== 'all' && String(item.year) !== yearFilter) {
      return false;
    }
    if (qualityFilter === '4k' && !item.sources.some((s) => /4k/i.test(s.quality))) return false;
    if (qualityFilter === '1080p' && !item.sources.some((s) => /1080p/i.test(s.quality))) return false;
    if (onlyAvailable && item.sources.length === 0 && !item.xtreamSeriesMeta) return false;
    if (onlyCastilian) {
      const catSet = new Set(state.settings.castilianIptvCategories || []);
      const hasEs = item.sources.some((s) =>
        classifyCastilianLanguage(s, {
          itemTitle: item.title,
          iptvGroup: item.iptvGroup,
          castilianCategorySet: catSet,
        }).isConfirmedCastilian
      );
      if (!hasEs) return false;
    }
    const isWatched = watchedSet.has(item.id);
    if (watchedFilter === 'watched' && !isWatched) return false;
    if (watchedFilter === 'unwatched' && isWatched) return false;
    return true;
  };

  const sortScoredList = (list: Array<{ item: MediaItem; score: number }>): MediaItem[] => {
    const copy = [...list];
    copy.sort((a, b) => {
      if (sortBy === 'rating') return b.item.rating - a.item.rating || b.score - a.score;
      if (sortBy === 'year_desc') return b.item.year - a.item.year || b.score - a.score;
      if (sortBy === 'recent') return (b.item.addedAt || 0) - (a.item.addedAt || 0) || b.score - a.score;
      if (sortBy === 'alpha') return a.item.title.localeCompare(b.item.title, 'es');
      return b.score - a.score || b.item.rating - a.item.rating;
    });
    return copy.map((x) => x.item);
  };

  const searchAndSortMedia = (localPool: MediaItem[], remotePool: MediaItem[], limit = 12): MediaItem[] => {
    const map = new Map<string, { item: MediaItem; score: number }>();
    const combined = [...localPool, ...remotePool];
    for (const item of combined) {
      if (!matchesMediaFilters(item)) continue;
      const score = queryNorm
        ? scoreTextMatch(queryNorm, [
            item.title,
            item.originalTitle || '',
            ...(item.alternativeTitles || []),
            item.director || '',
            ...item.cast,
            ...item.genres,
          ])
        : 10 + (item.sources.length > 0 ? 5 : 0);
      if (queryNorm && score === 0) continue;
      const key = item.imdbId || (item.tmdbId ? `tmdb-${item.tmdbId}` : item.id);
      const prev = map.get(key);
      if (!prev || score > prev.score) {
        map.set(key, { item, score });
      }
    }
    return sortScoredList(Array.from(map.values())).slice(0, limit);
  };

  const availableGenres = useMemo(
    () =>
      Array.from(new Set([...movies, ...series].flatMap((m) => m.genres)))
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b, 'es'))
        .slice(0, 28),
    [movies, series]
  );

  const availableYears = useMemo(
    () =>
      Array.from(
        new Set([...movies, ...series].map((m) => m.year).filter((y) => y > 1900))
      )
        .sort((a, b) => b - a)
        .slice(0, 30),
    [movies, series]
  );

  const activeFilterDescriptions = useMemo(() => {
    const labels: string[] = [];
    if (typeFilter !== 'all') labels.push(`Tipo: ${typeFilter}`);
    if (providerFilter !== 'all') labels.push(`Proveedor: ${providerFilter.toUpperCase()}`);
    if (genreFilter !== 'all') labels.push(`Género: ${genreFilter}`);
    if (yearFilter !== 'all') labels.push(`Año: ${yearFilter}`);
    if (qualityFilter !== 'all') labels.push(`Resolución: ${qualityFilter.toUpperCase()}`);
    if (watchedFilter !== 'all')
      labels.push(`Estado: ${watchedFilter === 'watched' ? 'Vistos' : 'Pendientes'}`);
    if (onlyCastilian) labels.push('Idioma: Castellano');
    if (onlyAvailable) labels.push('Solo disponibles');
    return labels;
  }, [
    typeFilter,
    providerFilter,
    genreFilter,
    yearFilter,
    qualityFilter,
    watchedFilter,
    onlyCastilian,
    onlyAvailable,
  ]);

  const clearAllFilters = () => {
    setTypeFilter('all');
    setProviderFilter('all');
    setGenreFilter('all');
    setYearFilter('all');
    setQualityFilter('all');
    setWatchedFilter('all');
    setOnlyCastilian(false);
    setOnlyAvailable(false);
  };

  const matchedMovies = useMemo(() => {
    if (typeFilter === 'series' || typeFilter === 'tv') return [];
    return searchAndSortMedia(movies, remoteMovies, queryNorm ? 12 : 6);
  }, [
    movies,
    remoteMovies,
    queryNorm,
    typeFilter,
    providerFilter,
    genreFilter,
    yearFilter,
    qualityFilter,
    watchedFilter,
    onlyAvailable,
    onlyCastilian,
    sortBy,
  ]);

  const matchedSeries = useMemo(() => {
    if (typeFilter === 'movies' || typeFilter === 'tv') return [];
    return searchAndSortMedia(series, remoteSeries, queryNorm ? 12 : 6);
  }, [
    series,
    remoteSeries,
    queryNorm,
    typeFilter,
    providerFilter,
    genreFilter,
    yearFilter,
    qualityFilter,
    watchedFilter,
    onlyAvailable,
    onlyCastilian,
    sortBy,
  ]);

  const matchedChannels = useMemo(() => {
    if (
      typeFilter === 'movies' ||
      typeFilter === 'series' ||
      typeFilter === 'documentary' ||
      providerFilter === 'plex' ||
      providerFilter === 'stremio'
    ) {
      return [];
    }
    const now = Date.now();
    const base = liveChannels.filter((ch) => {
      if (qualityFilter === '4k' && !/4k/i.test(ch.quality)) return false;
      if (qualityFilter === '1080p' && !/1080p/i.test(ch.quality)) return false;
      return true;
    });
    if (!queryNorm) return base.slice(0, 6);
    const scored = base
      .map((ch) => {
        const progs = epgPrograms.filter(
          (p) => (p.channelId === ch.id || p.channelId === ch.epgId) && p.endTime > now
        );
        const currentProg = progs.find((p) => p.startTime <= now && p.endTime > now);
        const score = scoreTextMatch(queryNorm, [
          ch.effectiveName,
          ch.effectiveGroup,
          String(ch.effectiveNumber),
          currentProg?.title || '',
          ...progs.slice(0, 3).map((p) => p.title),
        ]);
        return { ch, score, currentProg };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score);
    return scored.slice(0, 10).map((x) => x.ch);
  }, [liveChannels, epgPrograms, queryNorm, typeFilter, providerFilter, qualityFilter]);

  const renderMediaRowItem = (item: MediaItem) => {
    const decision = decidePlaybackForMedia(item);
    return (
      <button
        key={`${item.kind}-${item.id}`}
        type="button"
        onClick={() => {
          if (trimmed.length >= 2) addSearchHistory(trimmed);
          registerCatalogItem(item);
          onClose();
          onSelectMedia(item);
        }}
        className="flex items-center gap-3 p-2 rounded-xl hover:bg-white/[0.07] text-left transition-colors cursor-pointer"
      >
        <div className="w-11 aspect-[2/3] rounded-md overflow-hidden shrink-0 bg-[#07080B]">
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
            {item.year > 1900 && <span className="font-mono tabular-nums">{item.year}</span>}
            {item.rating > 0 && (
              <>
                <span>·</span>
                <span className="text-amber-400 font-mono tabular-nums">★ {item.rating.toFixed(1)}</span>
              </>
            )}
            {decision.recommended && (
              <>
                <span>·</span>
                <span className="text-slate-200 font-medium truncate">
                  {decision.recommendationText.replace(' · Recomendada', '')}
                </span>
              </>
            )}
          </div>
        </div>
      </button>
    );
  };

  const searchHistory = state.searchHistory || [];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Buscador universal"
      className="fixed inset-0 z-50 flex items-start justify-center pt-5 sm:pt-12 px-4 bg-black/85 backdrop-blur-md"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-3xl rounded-[20px] bg-[#141414] border border-white/[0.12] shadow-[0_24px_72px_rgba(0,0,0,0.85)] overflow-hidden">
        {/* Search Input + Optional Voice Search */}
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-white/[0.08] bg-[#1A1A1A]">
          {searchingRemote ? (
            <Loader2 className="w-5 h-5 text-white animate-spin shrink-0" />
          ) : (
            <Search className="w-5 h-5 text-[#808080] shrink-0" />
          )}
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && trimmed.length >= 2) {
                addSearchHistory(trimmed);
              }
            }}
            placeholder="Buscar títulos, actores, directores, géneros, canales o EPG..."
            aria-label="Buscar en todo el catálogo"
            className="flex-1 bg-transparent text-sm sm:text-base text-white placeholder:text-[#808080] focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              aria-label="Borrar búsqueda"
              className="p-2 rounded-full text-[#BCC5D2] hover:text-white hover:bg-[#202632] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
          {voiceSupported && (
            <button
              type="button"
              onClick={handleToggleVoice}
              title={listeningVoice ? 'Detener dictado' : 'Buscar por voz (Castellano)'}
              aria-label="Buscar por voz"
              className={`p-2 rounded-full transition-colors cursor-pointer ${
                listeningVoice
                  ? 'bg-rose-500/20 text-rose-300 border border-rose-400/40'
                  : 'text-[#B3B3B3] hover:text-white hover:bg-[#303030]'
              }`}
            >
              {listeningVoice ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar buscador"
            className="p-2 rounded-full text-[#B3B3B3] hover:text-white hover:bg-[#303030] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Recent Search History */}
        {!trimmed && searchHistory.length > 0 && (
          <div className="px-4 py-2.5 border-b border-white/[0.06] flex items-center gap-2 overflow-x-auto no-scrollbar">
            <Clock className="w-3.5 h-3.5 text-[#808080] shrink-0" />
            {searchHistory.map((term) => (
              <button
                key={term}
                type="button"
                onClick={() => setQuery(term)}
                className="px-3 py-1 rounded-full bg-[#242424] hover:bg-[#303030] text-xs text-[#E6E6E6] whitespace-nowrap shrink-0 cursor-pointer"
              >
                {term}
              </button>
            ))}
            <button
              type="button"
              onClick={clearSearchHistory}
              title="Limpiar historial"
              className="ml-auto inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] text-[#808080] hover:text-rose-300 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              <span>Limpiar</span>
            </button>
          </div>
        )}

        {/* Combinable Multi-Filters & Sort */}
        <div className="px-4 py-2.5 border-b border-white/[0.06] space-y-2 bg-[#141414]">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['all', 'Todo'],
                ['movies', 'Películas'],
                ['series', 'Series'],
                ['documentary', 'Documentales'],
                ['tv', 'Televisión'],
              ] as Array<[TypeFilter, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTypeFilter(id)}
                className={`px-3 py-1 rounded-full text-xs font-semibold transition-colors cursor-pointer ${
                  typeFilter === id
                    ? 'bg-white text-[#0D0D0D]'
                    : 'bg-[#242424] text-[#B3B3B3] hover:bg-[#303030] hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}

            <span className="h-4 w-px bg-white/10 mx-1" aria-hidden="true" />

            {(
              [
                ['all', 'Todos prov.'],
                ['plex', 'Plex'],
                ['iptv', 'IPTV'],
                ['stremio', 'Stremio'],
              ] as Array<[ProviderFilter, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setProviderFilter(id)}
                className={`px-3 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                  providerFilter === id
                    ? 'bg-white/20 text-white border border-white/40'
                    : 'bg-[#1A1A1A] text-[#B3B3B3] hover:bg-[#303030] hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <select
              aria-label="Filtrar por género"
              value={genreFilter}
              onChange={(e) => setGenreFilter(e.target.value)}
              className="px-3 py-1 rounded-full bg-[#141821] md:bg-[#1A1A1A] border border-[#303846] md:border-white/[0.1] text-[#F7F9FC] text-xs focus:outline-none cursor-pointer"
            >
              <option value="all" className="bg-[#141821]">Género: Todos</option>
              {availableGenres.map((g) => (
                <option key={g} value={g} className="bg-[#141821]">
                  {g}
                </option>
              ))}
            </select>

            <select
              aria-label="Filtrar por año"
              value={yearFilter}
              onChange={(e) => setYearFilter(e.target.value)}
              className="px-3 py-1 rounded-full bg-[#141821] md:bg-[#1A1A1A] border border-[#303846] md:border-white/[0.1] text-[#F7F9FC] text-xs focus:outline-none cursor-pointer"
            >
              <option value="all" className="bg-[#141821]">Año: Todos</option>
              {availableYears.map((y) => (
                <option key={y} value={String(y)} className="bg-[#141821]">
                  {y}
                </option>
              ))}
            </select>

            <select
              aria-label="Filtrar por resolución"
              value={qualityFilter}
              onChange={(e) => setQualityFilter(e.target.value as QualityFilter)}
              className="px-3 py-1 rounded-full bg-[#141821] md:bg-[#1A1A1A] border border-[#303846] md:border-white/[0.1] text-[#F7F9FC] text-xs focus:outline-none cursor-pointer"
            >
              <option value="all" className="bg-[#141821]">Resolución: Todas</option>
              <option value="4k" className="bg-[#141821]">Solo 4K</option>
              <option value="1080p" className="bg-[#141821]">Solo 1080p</option>
            </select>

            <select
              aria-label="Filtrar por estado de visionado"
              value={watchedFilter}
              onChange={(e) => setWatchedFilter(e.target.value as WatchedFilter)}
              className="px-3 py-1 rounded-full bg-[#141821] md:bg-[#1A1A1A] border border-[#303846] md:border-white/[0.1] text-[#F7F9FC] text-xs focus:outline-none cursor-pointer"
            >
              <option value="all" className="bg-[#141821]">Estado: Todos</option>
              <option value="unwatched" className="bg-[#141821]">Pendientes</option>
              <option value="watched" className="bg-[#141821]">Vistos</option>
            </select>

            <button
              type="button"
              onClick={() => setOnlyCastilian((v) => !v)}
              className={`px-3 py-1 rounded-full text-xs font-medium cursor-pointer ${
                onlyCastilian
                  ? 'bg-white text-[#0D0D0D] font-semibold'
                  : 'bg-[#1A1A1A] text-[#B3B3B3] hover:bg-[#303030] hover:text-white'
              }`}
            >
              Castellano
            </button>

            <button
              type="button"
              onClick={() => setOnlyAvailable((v) => !v)}
              className={`px-3 py-1 rounded-full text-xs font-medium cursor-pointer ${
                onlyAvailable
                  ? 'bg-white text-[#0D0D0D] font-semibold'
                  : 'bg-[#1A1A1A] text-[#B3B3B3] hover:bg-[#303030] hover:text-white'
              }`}
            >
              Disponibles
            </button>

            <div className="ml-auto inline-flex items-center gap-1.5 text-[#808080]">
              <ArrowDownUp className="w-3.5 h-3.5" />
              <select
                aria-label="Ordenar resultados"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortOption)}
                className="px-3 py-1 rounded-full bg-[#1A1A1A] border border-white/[0.1] text-[#E6E6E6] text-xs focus:outline-none cursor-pointer"
              >
                <option value="relevance" className="bg-[#141414]">Relevancia</option>
                <option value="rating" className="bg-[#141414]">Mejor valoración</option>
                <option value="year_desc" className="bg-[#141414]">Año de estreno</option>
                <option value="recent" className="bg-[#141414]">Añadidos recientemente</option>
                <option value="alpha" className="bg-[#141414]">Orden alfabético</option>
              </select>
            </div>
          </div>
        </div>

        <div className="max-h-[62vh] overflow-y-auto p-4 space-y-5 bg-[#090B10] md:bg-[#0D0D0D]">
          {!searchingRemote &&
            activeFilterDescriptions.length > 0 &&
            matchedMovies.length === 0 &&
            matchedSeries.length === 0 &&
            matchedChannels.length === 0 && (
              <div
                data-testid="search-active-filters-empty"
                className="p-4 rounded-[16px] bg-[#141821] border border-[#303846] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-[#F7F9FC]">
                    Sin resultados con los filtros activos
                  </div>
                  <div className="text-xs text-[#BCC5D2]">
                    Filtros activos: {activeFilterDescriptions.join(' · ')}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={clearAllFilters}
                  className="min-h-[44px] px-4 py-2 rounded-[12px] bg-[#F7F9FC] text-[#10141C] text-xs font-semibold shrink-0 cursor-pointer"
                >
                  Quitar filtros
                </button>
              </div>
            )}
          {typeFilter !== 'series' && typeFilter !== 'tv' && (
            <div>
              <div className="text-xs font-semibold text-slate-400 mb-2.5 flex items-center gap-1.5">
                <Film className="w-3.5 h-3.5 text-slate-300" />
                <span>{trimmed ? `Películas (${matchedMovies.length})` : 'Películas'}</span>
              </div>
              {searchingRemote && matchedMovies.length === 0 ? (
                <SearchSectionSkeleton />
              ) : matchedMovies.length === 0 ? (
                <div className="text-xs text-slate-500 py-1.5">No se encontraron películas con estos filtros.</div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {matchedMovies.map(renderMediaRowItem)}
                </div>
              )}
            </div>
          )}

          {typeFilter !== 'movies' && typeFilter !== 'tv' && (
            <div className="pt-3 border-t border-white/[0.08]">
              <div className="text-xs font-semibold text-slate-400 mb-2.5 flex items-center gap-1.5">
                <Tv className="w-3.5 h-3.5 text-slate-300" />
                <span>{trimmed ? `Series (${matchedSeries.length})` : 'Series'}</span>
              </div>
              {searchingRemote && matchedSeries.length === 0 ? (
                <SearchSectionSkeleton />
              ) : matchedSeries.length === 0 ? (
                <div className="text-xs text-slate-500 py-1.5">No se encontraron series con estos filtros.</div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {matchedSeries.map(renderMediaRowItem)}
                </div>
              )}
            </div>
          )}

          {typeFilter !== 'movies' &&
            typeFilter !== 'series' &&
            typeFilter !== 'documentary' &&
            providerFilter !== 'plex' &&
            providerFilter !== 'stremio' && (
              <div className="pt-3 border-t border-white/[0.08]">
                <div className="text-xs font-semibold text-slate-400 mb-2.5 flex items-center gap-1.5">
                  <Radio className="w-3.5 h-3.5 text-amber-400" />
                  <span>{trimmed ? `Televisión y EPG (${matchedChannels.length})` : 'Canales en directo'}</span>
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
                          if (trimmed.length >= 2) addSearchHistory(trimmed);
                          onClose();
                          onSelectChannel(ch);
                        }}
                        className="w-full flex items-center justify-between gap-3 p-2.5 rounded-xl hover:bg-white/[0.07] text-left transition-colors cursor-pointer"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <ChannelLogo name={ch.effectiveName} logo={ch.logo} color={ch.logoColor} size="sm" />
                          <div className="min-w-0">
                            <div className="text-sm font-semibold text-white truncate">
                              <span className="font-mono text-xs text-amber-400 mr-1.5">{ch.effectiveNumber}</span>
                              {ch.effectiveName}
                            </div>
                            <div className="text-xs text-slate-400">{ch.effectiveGroup}</div>
                          </div>
                        </div>
                        <span className="font-mono text-xs text-slate-300 shrink-0">{ch.quality}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
        </div>
      </div>
    </div>
  );
};
