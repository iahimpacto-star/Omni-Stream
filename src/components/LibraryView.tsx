import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarClock,
  Check,
  Filter,
  Grid2x2,
  Grid3x3,
  LayoutGrid,
  List,
  Play,
  RotateCcw,
  Search,
} from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import { useLazyTmdbEnrichment } from '../hooks/useLazyTmdb';
import { useWindowRowVirtualizer } from '../hooks/useVirtualizer';
import type {
  GridDensity,
  LibrarySortBy,
  LibraryViewMode,
  MediaItem,
  MediaKind,
  SourceType,
  StreamSource,
} from '../types/media';
import { filterAndSortMedia, formatDurationMinutes } from '../utils/mediaParsers';
import {
  formatSourceCornerBadge,
  getReleaseState,
  isLowQualityStream,
} from '../utils/qualityRanker';
import { classifyCastilianLanguage } from '../services/playbackDecisionEngine';
import { GridSkeleton, HeroSkeleton } from './CatalogSkeletons';
import { HeroBanner } from './HeroBanner';
import { KeylessSpanishBanner } from './KeylessSpanishBanner';
import { MediaArtwork, SOURCE_TYPE_META } from './MediaArtwork';

type PlexAudioFilter = 'all' | 'confirmed_castilian' | 'pending_verification';

interface LibraryViewProps {
  kind: MediaKind;
  initialPlexFullLibrary?: { enabled: boolean; sectionKey?: string } | null;
  onConsumeInitialPlexShortcut?: () => void;
  onSelectMedia: (item: MediaItem) => void;
  onPlayMedia: (item: MediaItem, source?: StreamSource) => void;
  onOpenUpcoming?: () => void;
  onOpenTmdbSettings?: () => void;
  onOpenGroupFilters?: () => void;
  onAmbientChange: (color: string) => void;
}

const SOURCE_TABS: Array<{ id: 'all' | SourceType; label: string }> = [
  { id: 'all', label: 'Todas' },
  { id: 'plex', label: 'Plex' },
  { id: 'stremio', label: 'Stremio' },
  { id: 'iptv', label: 'IPTV VOD' },
  { id: 'catalog', label: 'Mi Catálogo' },
];

function computeGridColumns(width: number, density: GridDensity): number {
  if (density === 'sm') {
    if (width >= 1280) return 7;
    if (width >= 1024) return 6;
    if (width >= 768) return 5;
    if (width >= 640) return 4;
    return 2;
  }
  if (density === 'lg') {
    if (width >= 1024) return 4;
    if (width >= 640) return 3;
    return 2;
  }
  if (width >= 1024) return 5;
  if (width >= 768) return 4;
  if (width >= 640) return 3;
  return 2;
}

interface LibraryPosterCardProps {
  item: MediaItem;
  isWatched: boolean;
  watchedEpCount: number;
  progressPct: number;
  plexStatusNotice?: string;
  tmdbApiKey: string;
  language: string;
  region: string;
  onEnriched: (mediaId: string, patch: Partial<MediaItem>) => void;
  onSelectMedia: (item: MediaItem) => void;
  onAmbientChange: (color: string) => void;
}

const LibraryPosterCard: React.FC<LibraryPosterCardProps> = React.memo(
  ({
    item,
    isWatched,
    watchedEpCount,
    progressPct,
    plexStatusNotice,
    tmdbApiKey,
    language,
    region,
    onEnriched,
    onSelectMedia,
    onAmbientChange,
  }) => {
    const cardRef = useLazyTmdbEnrichment(item, tmdbApiKey, onEnriched, language, region);
    const bestSource = item.sources[0];
    const releaseState = getReleaseState(item.releaseDate);
    const distinctSourceTypes = Array.from(new Set(item.sources.map((s) => s.sourceType)));

    return (
      <button
        ref={cardRef as React.RefObject<HTMLButtonElement>}
        type="button"
        data-focusable="true"
        data-testid="library-poster-card"
        onClick={() => onSelectMedia(item)}
        onMouseEnter={() => onAmbientChange(item.ambientColor)}
        className="group text-left rounded-[12px] transition-transform duration-[220ms] ease-[cubic-bezier(0.2,0,0,1)] hover:scale-[1.04] focus-visible:scale-[1.04] cursor-pointer w-full outline-none"
      >
        <div className="relative aspect-[2/3] rounded-[12px] overflow-hidden bg-[#242424] border-2 border-transparent group-hover:border-white group-focus-visible:border-white transition-colors duration-[200ms] shadow-[0_8px_24px_rgba(0,0,0,0.45)]">
          <MediaArtwork
            src={item.poster}
            alt={item.title}
            title={item.title}
            subtitle={`${item.year} · ${item.genres[0] || ''}`}
            palette={item.artworkPalette}
            variant="poster"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#0D0D0D]/80 via-transparent to-transparent" />

          {releaseState.isUpcoming && releaseState.countdownPill && (
            <span className="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-white text-[#0D0D0D] text-[10px] font-bold shadow">
              {releaseState.countdownPill}
            </span>
          )}

          {isWatched ? (
            <span
              title="Visto"
              className="absolute top-2 right-2 w-6 h-6 rounded-full bg-[#0D0D0D]/80 border border-white/25 text-white flex items-center justify-center backdrop-blur-md"
            >
              <Check className="w-3.5 h-3.5 stroke-[2.75]" />
            </span>
          ) : watchedEpCount > 0 && item.episodes?.length ? (
            <span
              title={`${watchedEpCount} de ${item.episodes.length} episodios vistos`}
              className="absolute top-2 right-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#0D0D0D]/85 border border-white/20 text-white font-mono text-[10px] font-semibold backdrop-blur-md"
            >
              <Check className="w-2.5 h-2.5 stroke-[3]" />
              <span>
                {watchedEpCount}/{item.episodes.length}
              </span>
            </span>
          ) : null}

          {/* Discreet monochrome Nuvio availability caption on bottom corner */}
          {bestSource && (
            <div className="absolute bottom-2 left-2 right-2 flex items-center">
              <span
                className={`font-mono text-[10px] font-medium backdrop-blur-md px-2 py-0.5 rounded-full border truncate ${
                  isLowQualityStream(bestSource)
                    ? 'bg-[#0D0D0D]/85 border-amber-400/35 text-amber-200'
                    : 'bg-[#0D0D0D]/80 border-white/[0.14] text-white/90'
                }`}
              >
                {formatSourceCornerBadge(bestSource)}
                {distinctSourceTypes.length > 1 ? ` +${distinctSourceTypes.length - 1}` : ''}
              </span>
            </div>
          )}

          {progressPct > 0 && (
            <div className="absolute bottom-0 inset-x-0 h-[3px] bg-white/20">
              <div className="h-full bg-white" style={{ width: `${progressPct}%` }} />
            </div>
          )}
        </div>
        <div className="mt-2 px-0.5">
          <h3 className="text-[13px] font-medium text-[#E6E6E6] group-hover:text-white truncate leading-snug">
            {item.title}
          </h3>
          <div className="flex items-center gap-1.5 text-[11px] text-[#BCC5D2] md:text-[#808080] mt-0.5">
            {item.year > 1900 && <span className="tabular-nums">{item.year}</span>}
            {item.rating > 0 && (
              <>
                {item.year > 1900 && <span aria-hidden="true">·</span>}
                <span className="text-[#FFD700] font-medium tabular-nums">★ {item.rating.toFixed(1)}</span>
              </>
            )}
            {item.sources.length > 1 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#B3B3B3]">{item.sources.length} fuentes</span>
              </>
            )}
          </div>
          {plexStatusNotice && (
            <div className="mt-1 text-[11px] text-[#FFD080] truncate" title={plexStatusNotice}>
              {plexStatusNotice}
            </div>
          )}
        </div>
      </button>
    );
  }
);

export const LibraryView: React.FC<LibraryViewProps> = ({
  kind,
  initialPlexFullLibrary,
  onConsumeInitialPlexShortcut,
  onSelectMedia,
  onPlayMedia,
  onOpenUpcoming,
  onOpenTmdbSettings,
  onOpenGroupFilters,
  onAmbientChange,
}) => {
  const {
    state,
    activeProfile,
    movies,
    series,
    allMovieGroups,
    allSeriesGroups,
    plexAuditRows,
    discoverLoading,
    enrichMediaItem,
  } = useMediaStore();
  const baseItems = kind === 'movie' ? movies : series;
  const vodGroups = kind === 'movie' ? allMovieGroups : allSeriesGroups;
  const hiddenVodGroupsCount = useMemo(
    () => vodGroups.filter((g) => g.hidden).length,
    [vodGroups]
  );

  const [availabilityScope, setAvailabilityScope] = useState<'all' | 'mine' | 'plex_full'>(() =>
    initialPlexFullLibrary?.enabled
      ? 'plex_full'
      : baseItems.some((item) => item.sources.length > 0)
        ? 'mine'
        : 'all'
  );
  const [plexAudioFilter, setPlexAudioFilter] = useState<PlexAudioFilter>('all');
  const [plexSectionFilter, setPlexSectionFilter] = useState<string>(
    initialPlexFullLibrary?.sectionKey || 'all'
  );
  const userToggledScopeRef = useRef(Boolean(initialPlexFullLibrary?.enabled));
  const [sourceType, setSourceType] = useState<'all' | SourceType>(
    initialPlexFullLibrary?.enabled ? 'plex' : 'all'
  );
  const [genre, setGenre] = useState<string>('all');
  const [year, setYear] = useState<string>('all');
  const [quality, setQuality] = useState<'all' | '4K' | 'HD'>('all');
  const [status, setStatus] = useState<'all' | 'unwatched' | 'watched' | 'in_progress'>('all');
  const [collectionId, setCollectionId] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<LibrarySortBy>(
    initialPlexFullLibrary?.enabled ? 'title_asc' : 'added'
  );
  const [viewMode, setViewMode] = useState<LibraryViewMode>('grid');
  const [gridDensity, setGridDensity] = useState<GridDensity>('md');
  const [gridWidth, setGridWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? Math.min(1376, window.innerWidth - 64) : 1280
  );
  const widthMeasureRef = useRef<HTMLDivElement | null>(null);

  // Consume deep-link shortcut into "Plex · Biblioteca completa"
  useEffect(() => {
    if (initialPlexFullLibrary?.enabled) {
      userToggledScopeRef.current = true;
      setAvailabilityScope('plex_full');
      setSourceType('plex');
      setPlexAudioFilter('all');
      setPlexSectionFilter(initialPlexFullLibrary.sectionKey || 'all');
      setSortBy('title_asc');
      onConsumeInitialPlexShortcut?.();
    }
  }, [initialPlexFullLibrary, onConsumeInitialPlexShortcut]);

  useEffect(() => {
    const el = widthMeasureRef.current;
    if (!el) return;
    const update = () => {
      if (el.clientWidth > 0) setGridWidth(el.clientWidth);
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Reset genre/year/search when switching between Movies and Series tabs
  useEffect(() => {
    setGenre('all');
    setYear('all');
    setSearch('');
  }, [kind]);

  const availableInMineCount = useMemo(
    () => baseItems.filter((item) => item.sources.length > 0).length,
    [baseItems]
  );

  const sourceTabCounts = useMemo(() => {
    const counts: Record<'all' | SourceType, number> = {
      all: baseItems.length,
      plex: 0,
      stremio: 0,
      iptv: 0,
      catalog: 0,
    };
    for (const item of baseItems) {
      let hasPlex = false;
      let hasStremio = false;
      let hasIptv = false;
      let hasCatalog = false;
      for (const s of item.sources) {
        if (s.sourceType === 'plex') hasPlex = true;
        else if (s.sourceType === 'stremio') hasStremio = true;
        else if (s.sourceType === 'iptv') hasIptv = true;
        else if (s.sourceType === 'catalog') hasCatalog = true;
      }
      if (hasPlex) counts.plex++;
      if (hasStremio) counts.stremio++;
      if (hasIptv) counts.iptv++;
      if (hasCatalog) counts.catalog++;
    }
    return counts;
  }, [baseItems]);

  // Automatically surface the user's imported IPTV / Plex VOD as soon as IndexedDB finishes loading,
  // unless the user explicitly clicked "Todo el catálogo real".
  useEffect(() => {
    if (!userToggledScopeRef.current && availableInMineCount > 0 && availabilityScope !== 'mine') {
      setAvailabilityScope('mine');
    }
  }, [availableInMineCount, availabilityScope]);

  const plexSectionsForKind = useMemo(
    () =>
      plexAuditRows.filter(
        (r) =>
          r.selected &&
          (kind === 'series' ? r.unit === 'series' : r.unit !== 'series')
      ),
    [plexAuditRows, kind]
  );

  const plexFullCounts = useMemo(() => {
    const plexItems = baseItems.filter((item) =>
      item.sources.some((s) => s.sourceType === 'plex')
    );
    let confirmed = 0;
    let pending = 0;
    for (const item of plexItems) {
      const pSources = item.sources.filter((s) => s.sourceType === 'plex');
      const hasConfirmed = pSources.some(
        (s) => classifyCastilianLanguage(s, { itemTitle: item.title }).isConfirmedCastilian
      );
      const isPending =
        !hasConfirmed &&
        pSources.some(
          (s) =>
            s.tracksPendingHydration ||
            classifyCastilianLanguage(s, { itemTitle: item.title }).status === 'unknown'
        );
      if (hasConfirmed) confirmed++;
      if (isPending) pending++;
    }
    return { total: plexItems.length, confirmed, pending };
  }, [baseItems]);

  const getPlexItemStatusNotice = (item: MediaItem): string | undefined => {
    if (availabilityScope !== 'plex_full') return undefined;
    const pSources = item.sources.filter((s) => s.sourceType === 'plex');
    if (pSources.length === 0) return undefined;
    const evals = pSources.map((s) =>
      classifyCastilianLanguage(s, { itemTitle: item.title })
    );
    if (evals.some((e) => e.isConfirmedCastilian)) return undefined;
    if (pSources.some((s) => s.tracksPendingHydration)) {
      return 'Pendiente de verificar pistas al abrir ficha';
    }
    return evals[0]?.reason || 'Sin castellano de España confirmado';
  };

  const scopedItems = useMemo(() => {
    if (availabilityScope === 'plex_full') {
      return baseItems.filter((item) => {
        const pSources = item.sources.filter((s) => s.sourceType === 'plex');
        if (pSources.length === 0) return false;
        if (
          plexSectionFilter !== 'all' &&
          !pSources.some((s) => s.plexSectionKey === plexSectionFilter)
        ) {
          return false;
        }
        if (plexAudioFilter === 'confirmed_castilian') {
          return pSources.some(
            (s) => classifyCastilianLanguage(s, { itemTitle: item.title }).isConfirmedCastilian
          );
        }
        if (plexAudioFilter === 'pending_verification') {
          const hasConfirmed = pSources.some(
            (s) => classifyCastilianLanguage(s, { itemTitle: item.title }).isConfirmedCastilian
          );
          if (hasConfirmed) return false;
          return pSources.some(
            (s) =>
              s.tracksPendingHydration ||
              classifyCastilianLanguage(s, { itemTitle: item.title }).status === 'unknown'
          );
        }
        return true;
      });
    }
    if (availabilityScope === 'mine') {
      return baseItems.filter((item) => item.sources.length > 0);
    }
    return baseItems;
  }, [baseItems, availabilityScope, plexSectionFilter, plexAudioFilter]);

  const availableGenres = useMemo(
    () => Array.from(new Set(scopedItems.flatMap((m) => m.genres))).sort((a, b) => a.localeCompare(b, 'es')),
    [scopedItems]
  );

  const availableYears = useMemo(
    () => Array.from(new Set(scopedItems.map((m) => String(m.year)))).sort((a, b) => Number(b) - Number(a)),
    [scopedItems]
  );

  const selectedCollection = activeProfile.collections.find((c) => c.id === collectionId);

  const filteredItems = useMemo(
    () =>
      filterAndSortMedia(
        scopedItems,
        {
          sourceType,
          genre,
          year,
          quality,
          status,
          collectionId,
          search,
          sortBy,
          isKidsProfile: activeProfile.isKids,
        },
        activeProfile.watchedMediaIds,
        activeProfile.progress,
        selectedCollection?.mediaIds
      ),
    [
      scopedItems,
      sourceType,
      genre,
      year,
      quality,
      status,
      collectionId,
      search,
      sortBy,
      activeProfile.isKids,
      activeProfile.watchedMediaIds,
      activeProfile.progress,
      selectedCollection,
    ]
  );

  const heroItems = useMemo(
    () => [...baseItems].sort((a, b) => b.popularity - a.popularity).slice(0, 4),
    [baseItems]
  );

  const hasActiveFilters =
    availabilityScope !== 'all' ||
    sourceType !== 'all' ||
    genre !== 'all' ||
    year !== 'all' ||
    quality !== 'all' ||
    status !== 'all' ||
    collectionId !== 'all' ||
    search.trim().length > 0;

  const resetFilters = () => {
    userToggledScopeRef.current = true;
    setAvailabilityScope('all');
    setSourceType('all');
    setGenre('all');
    setYear('all');
    setQuality('all');
    setStatus('all');
    setCollectionId('all');
    setSearch('');
    setSortBy('popularity');
  };

  // Virtualization math for massive Movies/Series catalogs
  const cols = viewMode === 'grid' ? computeGridColumns(gridWidth, gridDensity) : 1;
  const gapPx = gridWidth >= 640 ? 20 : 16;
  const cardWidth = Math.max(120, (gridWidth - gapPx * (cols - 1)) / cols);
  const estimatedRowHeight =
    viewMode === 'grid' ? Math.round(cardWidth * 1.5 + 64 + gapPx) : 156;
  const totalRows = Math.ceil(filteredItems.length / cols);

  const { containerRef, startIndex, endIndex, paddingTop, paddingBottom } = useWindowRowVirtualizer({
    rowCount: totalRows,
    rowHeight: estimatedRowHeight,
    overscan: 3,
  });

  const visibleRows = useMemo(() => {
    const rows: MediaItem[][] = [];
    for (let r = startIndex; r < endIndex; r++) {
      rows.push(filteredItems.slice(r * cols, (r + 1) * cols));
    }
    return rows;
  }, [filteredItems, startIndex, endIndex, cols]);

  if (discoverLoading && baseItems.length === 0) {
    return (
      <div className="pb-24 bg-[#0D0D0D]">
        <HeroSkeleton />
        <div className="max-w-[1680px] mx-auto px-4 sm:px-10 md:pl-[104px] md:pr-12 pt-6">
          <GridSkeleton count={12} />
        </div>
      </div>
    );
  }

  return (
    <div className="pb-24 bg-[#0D0D0D]">
      <HeroBanner
        items={heroItems}
        onPlay={(item, src) => onPlayMedia(item, src)}
        onOpenDetail={onSelectMedia}
        onAmbientChange={onAmbientChange}
      />

      <div ref={widthMeasureRef} className="max-w-[1680px] mx-auto px-4 sm:px-10 md:pl-[104px] md:pr-12 pt-4 space-y-5">
        {onOpenTmdbSettings && <KeylessSpanishBanner onOpenTmdbSettings={onOpenTmdbSettings} />}

        {/* Availability Scope Toggle + Plex · Biblioteca completa + Group Filters */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            role="group"
            aria-label="Ámbito del catálogo"
            className="inline-flex flex-wrap items-center gap-1 bg-[#141821] md:bg-[#1A1A1A] p-1 rounded-[14px] md:rounded-full border border-[#303846] md:border-white/[0.08]"
          >
            <button
              type="button"
              onClick={() => {
                userToggledScopeRef.current = true;
                setAvailabilityScope('all');
                setSourceType('all');
              }}
              className={`min-h-[38px] px-3.5 py-1.5 rounded-[10px] md:rounded-full text-xs font-semibold transition-colors cursor-pointer ${
                availabilityScope === 'all'
                  ? 'bg-[#F7F9FC] text-[#10141C]'
                  : 'text-[#BCC5D2] hover:text-white'
              }`}
            >
              Todo el catálogo ({baseItems.length.toLocaleString('es-ES')})
            </button>
            <button
              type="button"
              onClick={() => {
                userToggledScopeRef.current = true;
                setAvailabilityScope('mine');
                if (sourceType === 'plex') setSourceType('all');
              }}
              className={`min-h-[38px] px-3.5 py-1.5 rounded-[10px] md:rounded-full text-xs font-semibold transition-colors cursor-pointer ${
                availabilityScope === 'mine'
                  ? 'bg-[#F7F9FC] text-[#10141C]'
                  : 'text-[#BCC5D2] hover:text-white'
              }`}
            >
              Mis fuentes / IPTV ({availableInMineCount.toLocaleString('es-ES')})
            </button>
            <button
              type="button"
              data-testid="plex-full-library-tab"
              onClick={() => {
                userToggledScopeRef.current = true;
                setAvailabilityScope('plex_full');
                setSourceType('plex');
                setSortBy('title_asc');
              }}
              className={`min-h-[38px] px-3.5 py-1.5 rounded-[10px] md:rounded-full text-xs font-semibold transition-colors cursor-pointer ${
                availabilityScope === 'plex_full'
                  ? 'bg-[#8CCAFF] text-[#10141C]'
                  : 'text-[#8CCAFF] hover:text-white'
              }`}
            >
              Plex · Biblioteca completa ({plexFullCounts.total.toLocaleString('es-ES')})
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onOpenGroupFilters && vodGroups.length > 0 && (
              <button
                type="button"
                data-testid={`library-filter-groups-${kind}`}
                onClick={onOpenGroupFilters}
                className={`min-h-[40px] inline-flex items-center gap-2 px-4 py-2 rounded-full border text-xs font-medium transition-colors cursor-pointer ${
                  hiddenVodGroupsCount > 0
                    ? 'bg-[#303030] border-white/35 text-white'
                    : 'bg-[#1A1A1A] border-white/[0.1] text-[#B3B3B3] hover:text-white hover:bg-[#303030]'
                }`}
              >
                <Filter className="w-3.5 h-3.5 text-white" />
                <span>Filtrar países y grupos</span>
                {hiddenVodGroupsCount > 0 && (
                  <span className="font-mono text-[11px] text-[#B3B3B3] tabular-nums">
                    · {hiddenVodGroupsCount} ocultos
                  </span>
                )}
              </button>
            )}

            {onOpenUpcoming && (
              <button
                type="button"
                onClick={onOpenUpcoming}
                className="min-h-[40px] inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[#1A1A1A] hover:bg-[#303030] border border-white/[0.1] text-xs font-medium text-[#B3B3B3] hover:text-white transition-colors cursor-pointer"
              >
                <CalendarClock className="w-3.5 h-3.5 text-white" />
                <span>Ver próximos estrenos</span>
              </button>
            )}
          </div>
        </div>

        {/* Plex · Biblioteca completa — Filtros explícitos de audio y biblioteca */}
        {availabilityScope === 'plex_full' && (
          <div
            data-testid="plex-full-library-filters"
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-[16px] bg-[#141821] md:bg-[#1A1A1A] border border-[#303846] md:border-white/[0.08]"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-[#F7F9FC] mr-1">
                Plex · Biblioteca completa:
              </span>
              {(
                [
                  { id: 'all', label: 'Todo el catálogo', count: plexFullCounts.total },
                  {
                    id: 'confirmed_castilian',
                    label: 'Castellano confirmado',
                    count: plexFullCounts.confirmed,
                  },
                  {
                    id: 'pending_verification',
                    label: 'Pendiente de verificar',
                    count: plexFullCounts.pending,
                  },
                ] as const
              ).map((opt) => {
                const active = plexAudioFilter === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setPlexAudioFilter(opt.id)}
                    className={`min-h-[36px] px-3.5 py-1.5 rounded-[12px] text-xs font-semibold transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#F7F9FC] text-[#10141C]'
                        : 'bg-[#202632] md:bg-[#242424] text-[#BCC5D2] hover:text-[#F7F9FC]'
                    }`}
                  >
                    {opt.label}
                    <span
                      className={`ml-1.5 font-mono text-[11px] tabular-nums ${
                        active ? 'text-[#10141C]/70' : 'text-[#BCC5D2]/70'
                      }`}
                    >
                      ({opt.count.toLocaleString('es-ES')})
                    </span>
                  </button>
                );
              })}
            </div>

            {plexSectionsForKind.length > 0 && (
              <div className="flex items-center gap-2">
                <label
                  htmlFor="plex-section-select"
                  className="text-xs text-[#BCC5D2] whitespace-nowrap"
                >
                  Biblioteca:
                </label>
                <select
                  id="plex-section-select"
                  value={plexSectionFilter}
                  onChange={(e) => setPlexSectionFilter(e.target.value)}
                  className="min-h-[36px] px-3 py-1.5 rounded-[12px] bg-[#202632] md:bg-[#242424] border border-[#303846] md:border-white/[0.1] text-xs text-[#F7F9FC] focus:outline-none focus:border-[#8CCAFF]"
                >
                  <option value="all">Todas las bibliotecas ({plexSectionsForKind.length})</option>
                  {plexSectionsForKind.map((sec) => (
                    <option key={`${sec.machineIdentifier}:${sec.sectionKey}`} value={sec.sectionKey}>
                      {sec.sectionTitle} ({sec.savedCount.toLocaleString('es-ES')})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        )}

        {/* Source Quick Tabs + Search + Density */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-center gap-1 overflow-x-auto no-scrollbar bg-[#1A1A1A] p-1 rounded-full border border-white/[0.08] w-fit max-w-full">
            {SOURCE_TABS.map((tab) => {
              const active = sourceType === tab.id;
              const tabCount = tab.id === 'all' ? scopedItems.length : sourceTabCounts[tab.id];
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    userToggledScopeRef.current = true;
                    setSourceType(tab.id);
                    if (tab.id !== 'all') setAvailabilityScope('mine');
                  }}
                  className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active ? 'bg-white text-[#0D0D0D]' : 'text-[#B3B3B3] hover:text-white hover:bg-[#303030]'
                  }`}
                >
                  {tab.label}
                  {tabCount > 0 && (
                    <span className={`ml-1.5 font-mono text-[10px] ${active ? 'text-[#0D0D0D]/70' : 'text-[#808080]'}`}>
                      ({tabCount.toLocaleString('es-ES')})
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <div className="relative flex-1 sm:flex-initial">
              <Search className="w-4 h-4 text-[#808080] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={kind === 'movie' ? 'Filtrar películas...' : 'Filtrar series...'}
                aria-label={kind === 'movie' ? 'Filtrar películas' : 'Filtrar series'}
                className="w-full sm:w-60 pl-9 pr-3.5 py-2 rounded-full bg-[#1A1A1A] border border-white/[0.1] text-xs text-white placeholder:text-[#808080] focus:border-white/40"
              />
            </div>

            <div className="flex items-center gap-1 bg-[#1A1A1A] p-1 rounded-full border border-white/[0.08]">
              <button
                type="button"
                onClick={() => {
                  setViewMode('grid');
                  setGridDensity('sm');
                }}
                aria-label="Cuadrícula compacta"
                title="Pósteres pequeños"
                className={`p-1.5 rounded-full transition-colors cursor-pointer ${
                  viewMode === 'grid' && gridDensity === 'sm'
                    ? 'bg-white text-[#0D0D0D]'
                    : 'text-[#808080] hover:text-white'
                }`}
              >
                <Grid3x3 className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setViewMode('grid');
                  setGridDensity('md');
                }}
                aria-label="Cuadrícula mediana"
                title="Pósteres medianos"
                className={`p-1.5 rounded-full transition-colors cursor-pointer ${
                  viewMode === 'grid' && gridDensity === 'md'
                    ? 'bg-white text-[#0D0D0D]'
                    : 'text-[#808080] hover:text-white'
                }`}
              >
                <LayoutGrid className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setViewMode('grid');
                  setGridDensity('lg');
                }}
                aria-label="Cuadrícula grande"
                title="Pósteres grandes"
                className={`p-1.5 rounded-full transition-colors cursor-pointer ${
                  viewMode === 'grid' && gridDensity === 'lg'
                    ? 'bg-white text-[#0D0D0D]'
                    : 'text-[#808080] hover:text-white'
                }`}
              >
                <Grid2x2 className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                aria-label="Vista de lista detallada"
                title="Vista de lista"
                className={`p-1.5 rounded-full transition-colors cursor-pointer ${
                  viewMode === 'list' ? 'bg-white text-[#0D0D0D]' : 'text-[#808080] hover:text-white'
                }`}
              >
                <List className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Clean Nuvio Combinable Filters & Sorting Bar */}
        <div className="flex flex-wrap items-center gap-2 p-3 rounded-[16px] bg-[#1A1A1A] border border-white/[0.08]">
          <select
            aria-label="Filtrar por género"
            value={genre}
            onChange={(e) => setGenre(e.target.value)}
            className="bg-[#0D0D0D] border border-white/[0.1] rounded-full px-3.5 py-1.5 text-xs text-white cursor-pointer"
          >
            <option value="all">Género: Todos</option>
            {availableGenres.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>

          <select
            aria-label="Filtrar por año"
            value={year}
            onChange={(e) => setYear(e.target.value)}
            className="bg-[#0D0D0D] border border-white/[0.1] rounded-full px-3.5 py-1.5 text-xs text-white cursor-pointer"
          >
            <option value="all">Año: Todos</option>
            {availableYears.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>

          <select
            aria-label="Filtrar por calidad"
            value={quality}
            onChange={(e) => setQuality(e.target.value as 'all' | '4K' | 'HD')}
            className="bg-[#0D0D0D] border border-white/[0.1] rounded-full px-3.5 py-1.5 text-xs text-white cursor-pointer"
          >
            <option value="all">Calidad: Todas</option>
            <option value="4K">4K / 4K HDR</option>
            <option value="HD">HD (1080p / 720p)</option>
          </select>

          <select
            aria-label="Filtrar por estado"
            value={status}
            onChange={(e) => setStatus(e.target.value as 'all' | 'unwatched' | 'watched' | 'in_progress')}
            className="bg-[#0D0D0D] border border-white/[0.1] rounded-full px-3.5 py-1.5 text-xs text-white cursor-pointer"
          >
            <option value="all">Estado: Todos</option>
            <option value="unwatched">No vistas</option>
            <option value="in_progress">En curso</option>
            <option value="watched">Vistas</option>
          </select>

          <select
            aria-label="Filtrar por colección"
            value={collectionId}
            onChange={(e) => setCollectionId(e.target.value)}
            className="bg-[#0D0D0D] border border-white/[0.1] rounded-full px-3.5 py-1.5 text-xs text-white cursor-pointer"
          >
            <option value="all">Colección: Todas</option>
            {activeProfile.collections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>

          <div className="flex-1" />

          <select
            aria-label="Ordenar resultados"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as LibrarySortBy)}
            className="bg-[#0D0D0D] border border-white/[0.1] rounded-full px-3.5 py-1.5 text-xs text-white font-medium cursor-pointer"
          >
            <option value="popularity">Orden: Popularidad</option>
            <option value="year_desc">Año de estreno</option>
            <option value="rating_desc">Valoración</option>
            <option value="title_asc">Título (A–Z)</option>
            <option value="title_desc">Título (Z–A)</option>
            <option value="duration_desc">Duración</option>
            <option value="added">Recién añadidas</option>
          </select>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={resetFilters}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs text-white hover:bg-[#303030] transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Limpiar</span>
            </button>
          )}
        </div>

        {/* Results count */}
        <div className="flex items-center justify-between text-xs text-slate-400">
          <span className="font-mono tabular-nums">
            {filteredItems.length}{' '}
            {kind === 'movie'
              ? filteredItems.length === 1
                ? 'película'
                : 'películas'
              : filteredItems.length === 1
              ? 'serie'
              : 'series'}
          </span>
          <span>Emparejamiento automático con tus fuentes</span>
        </div>

        {/* Empty State or Virtualized Grid/List */}
        {filteredItems.length === 0 ? (
          <div className="rounded-2xl bg-[#121620] border border-white/[0.08] p-12 text-center">
            <h3 className="font-display text-lg font-semibold text-white mb-2">
              {availabilityScope === 'mine' && availableInMineCount === 0
                ? 'Aún no hay títulos emparejados con tus fuentes'
                : 'No hay resultados con los filtros actuales'}
            </h3>
            <p className="text-sm text-slate-400 mb-5 max-w-md mx-auto">
              {availabilityScope === 'mine' && availableInMineCount === 0
                ? 'Conecta tu servidor Plex, listas IPTV VOD, addons de Stremio o añade títulos en Catálogo Propio para verlos aquí.'
                : 'Prueba a cambiar los filtros o mostrar todo el catálogo real.'}
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="px-4 py-2 rounded-xl bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 transition-colors cursor-pointer"
              >
                Mostrar todo el catálogo real
              </button>
            )}
          </div>
        ) : (
          <div ref={containerRef} data-testid="virtualized-library-container">
            {paddingTop > 0 && <div style={{ height: `${paddingTop}px` }} aria-hidden="true" />}

            {viewMode === 'grid' ? (
              <div className="space-y-4 sm:space-y-5">
                {visibleRows.map((rowItems, rowOffset) => (
                  <div
                    key={`row-${startIndex + rowOffset}`}
                    className="grid gap-4 sm:gap-5"
                    style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
                  >
                    {rowItems.map((item) => {
                      const isWatched = activeProfile.watchedMediaIds.includes(item.id);
                      const watchedEpCount =
                        item.kind === 'series' && item.episodes?.length
                          ? item.episodes.filter((ep) => activeProfile.watchedEpisodeIds.includes(ep.id)).length
                          : 0;
                      const prog = activeProfile.progress[item.id];
                      const pct =
                        prog && !prog.completed && prog.durationSec > 0
                          ? Math.min(100, Math.round((prog.currentTimeSec / prog.durationSec) * 100))
                          : 0;
                      return (
                        <LibraryPosterCard
                          key={item.id}
                          item={item}
                          isWatched={isWatched}
                          watchedEpCount={watchedEpCount}
                          progressPct={pct}
                          plexStatusNotice={getPlexItemStatusNotice(item)}
                          tmdbApiKey={state.settings.tmdbApiKey}
                          language={state.settings.language || 'es-ES'}
                          region={state.settings.region || 'ES'}
                          onEnriched={enrichMediaItem}
                          onSelectMedia={onSelectMedia}
                          onAmbientChange={onAmbientChange}
                        />
                      );
                    })}
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-2.5">
                {visibleRows.map((rowItems) => {
                  const item = rowItems[0];
                  if (!item) return null;
                  const bestSrc = item.sources[0];
                  const isWatched = activeProfile.watchedMediaIds.includes(item.id);
                  return (
                    <div
                      key={item.id}
                      onMouseEnter={() => onAmbientChange(item.ambientColor)}
                      className="flex flex-col sm:flex-row sm:items-center gap-4 p-3.5 rounded-xl bg-[#121620] border border-white/[0.08] hover:border-white/25 transition-colors"
                    >
                      <button
                        type="button"
                        onClick={() => onSelectMedia(item)}
                        className="w-20 aspect-[2/3] rounded-lg overflow-hidden shrink-0 bg-[#090B10] cursor-pointer"
                      >
                        <MediaArtwork
                          src={item.poster}
                          alt={item.title}
                          title={item.title}
                          palette={item.artworkPalette}
                          variant="thumb"
                          showTitleOnFallback={false}
                        />
                      </button>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <button
                            type="button"
                            onClick={() => onSelectMedia(item)}
                            className="font-display text-base font-bold text-white hover:text-sky-300 transition-colors truncate cursor-pointer"
                          >
                            {item.title}
                          </button>
                          {bestSrc && (
                            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300">
                              {formatSourceCornerBadge(bestSrc)}
                            </span>
                          )}
                          {isWatched && <span className="text-xs text-emerald-400 font-medium">Visto</span>}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 mt-1">
                          <span className="font-mono tabular-nums">{item.year}</span>
                          {item.durationMinutes > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">{formatDurationMinutes(item.durationMinutes)}</span>
                            </>
                          )}
                          {item.rating > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-amber-400 font-mono tabular-nums">★ {item.rating.toFixed(1)}</span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span>{item.genres.join(', ')}</span>
                        </div>
                        <p className="text-xs text-slate-400 mt-1.5 line-clamp-2">{item.synopsis}</p>
                        {item.sources.length > 0 && (
                          <div className="text-[11px] text-slate-300 mt-2">
                            Fuentes:{' '}
                            {item.sources.map((s, idx) => (
                              <React.Fragment key={s.id}>
                                {idx > 0 && ' · '}
                                <span style={{ color: SOURCE_TYPE_META[s.sourceType].color }} className="font-medium">
                                  {s.serverName} ({s.quality})
                                </span>
                              </React.Fragment>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {bestSrc ? (
                          <button
                            type="button"
                            onClick={() => {
                              if (
                                item.kind === 'series' &&
                                bestSrc.url.startsWith('xtream-series://')
                              ) {
                                onSelectMedia(item);
                              } else {
                                onPlayMedia(item, bestSrc);
                              }
                            }}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 transition-colors cursor-pointer"
                          >
                            <Play className="w-3.5 h-3.5 fill-current" />
                            <span>
                              {item.kind === 'series' && bestSrc.url.startsWith('xtream-series://')
                                ? 'Ver episodios'
                                : 'Reproducir'}
                            </span>
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => onSelectMedia(item)}
                          className={`px-3 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                            bestSrc
                              ? 'bg-white/[0.07] hover:bg-white/[0.14] text-slate-200'
                              : 'bg-white text-[#090B10] hover:bg-slate-200'
                          }`}
                        >
                          {bestSrc ? 'Ficha' : 'Ver disponibilidad'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {paddingBottom > 0 && <div style={{ height: `${paddingBottom}px` }} aria-hidden="true" />}
          </div>
        )}
      </div>
    </div>
  );
};
