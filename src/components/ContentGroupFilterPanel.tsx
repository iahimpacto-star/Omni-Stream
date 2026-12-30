import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckSquare,
  Clapperboard,
  Film,
  Globe,
  Minus,
  Search,
  Square,
  Tv,
} from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import { useContainerVirtualizer } from '../hooks/useVirtualizer';
import {
  COUNTRY_REGION_LABELS,
  detectGroupCountryTag,
  type ContentGroupInfo,
} from '../utils/mediaParsers';

export type FilterScope = 'tv' | 'movies' | 'series';

interface ContentGroupFilterPanelProps {
  initialScope?: FilterScope;
  onFeedback?: (type: 'ok' | 'error', text: string) => void;
}

const SCOPE_META: Record<
  FilterScope,
  {
    label: string;
    nounPlural: string;
    emptyTitle: string;
    emptyDesc: string;
    icon: React.ComponentType<{ className?: string }>;
  }
> = {
  tv: {
    label: 'TV en Directo',
    nounPlural: 'canales',
    emptyTitle: 'Sin grupos de TV en Directo todavía',
    emptyDesc: 'Importa una lista IPTV (M3U o Xtream) en la pestaña «IPTV y EPG» para filtrar sus países y grupos de canales.',
    icon: Tv,
  },
  movies: {
    label: 'Películas',
    nounPlural: 'películas',
    emptyTitle: 'Sin grupos IPTV de Películas todavía',
    emptyDesc: 'Cuando tu lista IPTV o Xtream incluya películas VOD, sus categorías aparecerán aquí para activarlas o desactivarlas.',
    icon: Film,
  },
  series: {
    label: 'Series',
    nounPlural: 'series',
    emptyTitle: 'Sin grupos IPTV de Series todavía',
    emptyDesc: 'Cuando tu lista IPTV o Xtream incluya series VOD, sus categorías aparecerán aquí para activarlas o desactivarlas.',
    icon: Clapperboard,
  },
};

export const ContentGroupFilterPanel: React.FC<ContentGroupFilterPanelProps> = ({
  initialScope = 'tv',
  onFeedback,
}) => {
  const {
    allGroups,
    allChannelsIncludingHidden,
    allMovieGroups,
    allSeriesGroups,
    batchUpdateGroupVisibility,
    batchUpdateMovieGroupVisibility,
    batchUpdateSeriesGroupVisibility,
  } = useMediaStore();

  const [scope, setScope] = useState<FilterScope>(initialScope);
  const [search, setSearch] = useState('');
  const [stateFilter, setStateFilter] = useState<'all' | 'checked' | 'unchecked'>('all');

  useEffect(() => {
    setScope(initialScope);
  }, [initialScope]);

  // Enrich TV groups with true total channel count (including hidden) and detected country tag
  const tvGroups: ContentGroupInfo[] = useMemo(() => {
    const totalCounts = new Map<string, number>();
    const sampleLang = new Map<string, string | undefined>();
    for (const ch of allChannelsIncludingHidden) {
      const baseGroup = ch.group;
      totalCounts.set(baseGroup, (totalCounts.get(baseGroup) || 0) + 1);
      if (!sampleLang.has(baseGroup) && ch.language) {
        sampleLang.set(baseGroup, ch.language);
      }
    }
    return allGroups
      .filter((g) => (totalCounts.get(g.key) || g.count) > 0)
      .map((g) => ({
        key: g.key,
        name: g.name,
        hidden: g.hidden,
        count: totalCounts.get(g.key) || g.count,
        regionTag: detectGroupCountryTag(g.name, sampleLang.get(g.key)),
      }));
  }, [allGroups, allChannelsIncludingHidden]);

  const activeGroups: ContentGroupInfo[] = useMemo(() => {
    if (scope === 'movies') return allMovieGroups;
    if (scope === 'series') return allSeriesGroups;
    return tvGroups;
  }, [scope, tvGroups, allMovieGroups, allSeriesGroups]);

  const applyVisibilityBatch = (updates: Record<string, boolean>) => {
    if (Object.keys(updates).length === 0) return;
    if (scope === 'movies') {
      batchUpdateMovieGroupVisibility(updates);
    } else if (scope === 'series') {
      batchUpdateSeriesGroupVisibility(updates);
    } else {
      batchUpdateGroupVisibility(updates);
    }
  };

  // Country/region aggregation for 1-tap toggle of entire countries
  const countryBuckets = useMemo(() => {
    const map = new Map<
      string,
      { tag: string; label: string; totalGroups: number; activeGroups: number; totalItems: number }
    >();
    for (const g of activeGroups) {
      const cur = map.get(g.regionTag) || {
        tag: g.regionTag,
        label: COUNTRY_REGION_LABELS[g.regionTag] || g.regionTag,
        totalGroups: 0,
        activeGroups: 0,
        totalItems: 0,
      };
      cur.totalGroups += 1;
      if (!g.hidden) cur.activeGroups += 1;
      cur.totalItems += g.count;
      map.set(g.regionTag, cur);
    }

    const priority: Record<string, number> = { ES: 0, LATAM: 1 };
    return Array.from(map.values()).sort((a, b) => {
      const pa = priority[a.tag] ?? 10;
      const pb = priority[b.tag] ?? 10;
      if (pa !== pb) return pa - pb;
      if (a.tag === 'ADULT') return 1;
      if (b.tag === 'ADULT') return -1;
      if (a.tag === 'Otros') return 1;
      if (b.tag === 'Otros') return -1;
      return b.totalGroups - a.totalGroups || a.label.localeCompare(b.label, 'es');
    });
  }, [activeGroups]);

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    return activeGroups.filter((g) => {
      if (stateFilter === 'checked' && g.hidden) return false;
      if (stateFilter === 'unchecked' && !g.hidden) return false;
      if (!q) return true;
      const countryLabel = (COUNTRY_REGION_LABELS[g.regionTag] || g.regionTag).toLowerCase();
      return (
        g.name.toLowerCase().includes(q) ||
        g.regionTag.toLowerCase().includes(q) ||
        countryLabel.includes(q)
      );
    });
  }, [activeGroups, search, stateFilter]);

  const { scrollRef, startIndex, endIndex, paddingTop, paddingBottom } = useContainerVirtualizer({
    itemCount: filteredGroups.length,
    itemHeight: 54,
    overscan: 10,
    defaultViewportHeight: 360,
  });

  const visibleSlice = useMemo(
    () => filteredGroups.slice(startIndex, endIndex),
    [filteredGroups, startIndex, endIndex]
  );

  // Scope stats
  const scopeCounts = useMemo(
    () => ({
      tv: {
        active: tvGroups.filter((g) => !g.hidden).length,
        total: tvGroups.length,
      },
      movies: {
        active: allMovieGroups.filter((g) => !g.hidden).length,
        total: allMovieGroups.length,
      },
      series: {
        active: allSeriesGroups.filter((g) => !g.hidden).length,
        total: allSeriesGroups.length,
      },
    }),
    [tvGroups, allMovieGroups, allSeriesGroups]
  );

  const activeGroupCount = useMemo(
    () => activeGroups.filter((g) => !g.hidden).length,
    [activeGroups]
  );
  const activeItemCount = useMemo(
    () => activeGroups.reduce((acc, g) => acc + (g.hidden ? 0 : g.count), 0),
    [activeGroups]
  );

  const meta = SCOPE_META[scope];

  const handleSelectAll = () => {
    const updates: Record<string, boolean> = {};
    for (const g of activeGroups) updates[g.key] = false;
    applyVisibilityBatch(updates);
    onFeedback?.('ok', `Todos los grupos de ${meta.label} marcados (${activeGroups.length}).`);
  };

  const handleUnselectAll = () => {
    const updates: Record<string, boolean> = {};
    for (const g of activeGroups) updates[g.key] = true;
    applyVisibilityBatch(updates);
    onFeedback?.('ok', `Todos los grupos de ${meta.label} desmarcados. Marca ahora solo los países o grupos que quieras ver.`);
  };

  const handleKeepRegions = (tags: string[], label: string) => {
    const keepSet = new Set(tags);
    const hasMatches = activeGroups.some((g) => keepSet.has(g.regionTag));
    if (!hasMatches) {
      onFeedback?.('error', `No se encontraron grupos etiquetados como ${label} en ${meta.label}.`);
      return;
    }
    const updates: Record<string, boolean> = {};
    for (const g of activeGroups) {
      updates[g.key] = !keepSet.has(g.regionTag);
    }
    applyVisibilityBatch(updates);
    onFeedback?.('ok', `Filtro aplicado en ${meta.label}: ${label}.`);
  };

  const handleToggleCountry = (tag: string, currentlyHasActive: boolean) => {
    const nextHidden = currentlyHasActive;
    const updates: Record<string, boolean> = {};
    for (const g of activeGroups) {
      if (g.regionTag === tag) updates[g.key] = nextHidden;
    }
    applyVisibilityBatch(updates);
  };

  const handleBulkFiltered = (hidden: boolean) => {
    const updates: Record<string, boolean> = {};
    for (const g of filteredGroups) updates[g.key] = hidden;
    applyVisibilityBatch(updates);
  };

  const handleToggleSingle = (groupKey: string, currentlyHidden: boolean) => {
    applyVisibilityBatch({ [groupKey]: !currentlyHidden });
  };

  return (
    <div className="space-y-5" data-testid="content-group-filter-panel">
      {/* Scope Switcher: TV en Directo · Películas · Series */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-base font-bold text-white">
              Filtrar países y grupos visibles
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Elige exactamente qué países y categorías aparecen en TV, Películas y Series. Usa «Desmarcar todos» para empezar limpio y marcar solo lo que te interesa.
            </p>
          </div>
        </div>

        <div
          role="tablist"
          aria-label="Sección a filtrar"
          className="grid grid-cols-3 gap-2 pt-1"
        >
          {(['tv', 'movies', 'series'] as FilterScope[]).map((s) => {
            const Icon = SCOPE_META[s].icon;
            const active = scope === s;
            const counts = scopeCounts[s];
            return (
              <button
                key={s}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`filter-scope-${s}`}
                onClick={() => {
                  setScope(s);
                  setSearch('');
                  setStateFilter('all');
                }}
                className={`min-h-[48px] flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#0099FF]/15 border-[#0099FF] text-white'
                    : 'bg-[#121620] border-white/[0.08] text-slate-300 hover:border-white/20 hover:text-white'
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#0099FF]' : 'text-slate-400'}`} />
                  <span className="text-xs sm:text-sm font-bold truncate">{SCOPE_META[s].label}</span>
                </span>
                <span
                  className={`font-mono text-[11px] tabular-nums shrink-0 ${
                    active ? 'text-[#38BDF8] font-bold' : 'text-slate-500'
                  }`}
                >
                  {counts.active}/{counts.total}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {activeGroups.length === 0 ? (
        <div className="rounded-2xl bg-[#121620] border border-white/[0.08] p-8 text-center space-y-2">
          <Globe className="w-8 h-8 text-slate-500 mx-auto" />
          <div className="font-display text-sm font-bold text-white">{meta.emptyTitle}</div>
          <p className="text-xs text-slate-400 max-w-md mx-auto">{meta.emptyDesc}</p>
        </div>
      ) : (
        <>
          {/* Primary Action Bar: Marcar todos / Desmarcar todos + Presets */}
          <div className="p-4 rounded-xl bg-[#121620] border border-white/[0.08] space-y-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="groups-select-all-btn"
                onClick={handleSelectAll}
                className="min-h-[42px] inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white hover:bg-slate-200 text-[#060910] text-xs font-bold transition-colors cursor-pointer"
              >
                <CheckSquare className="w-4 h-4" />
                <span>Marcar todos</span>
              </button>

              <button
                type="button"
                data-testid="groups-unselect-all-btn"
                onClick={handleUnselectAll}
                className="min-h-[42px] inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/35 text-rose-200 text-xs font-bold transition-colors cursor-pointer"
              >
                <Square className="w-4 h-4" />
                <span>Desmarcar todos</span>
              </button>

              <div className="w-px h-6 bg-white/10 hidden sm:block mx-0.5" aria-hidden="true" />

              <button
                type="button"
                data-testid="groups-only-es-btn"
                onClick={() => handleKeepRegions(['ES'], 'Solo España (ES)')}
                className="min-h-[42px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0099FF]/15 hover:bg-[#0099FF]/25 border border-[#0099FF]/40 text-sky-100 text-xs font-semibold transition-colors cursor-pointer"
              >
                <span>Solo España (ES)</span>
              </button>

              <button
                type="button"
                data-testid="groups-only-spanish-btn"
                onClick={() => handleKeepRegions(['ES', 'LATAM'], 'Español (ES + Latam)')}
                className="min-h-[42px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-slate-200 text-xs font-semibold transition-colors cursor-pointer"
              >
                <span>Español (ES + Latam)</span>
              </button>
            </div>

            {/* Countries / Regions 1-tap Checkbox Matrix */}
            {countryBuckets.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-white/[0.07]">
                <div className="text-[11px] font-semibold text-slate-400">
                  Países y regiones detectados (pulsa para activar o desactivar el país entero)
                </div>
                <div className="flex flex-wrap gap-2">
                  {countryBuckets.map((b) => {
                    const allChecked = b.activeGroups === b.totalGroups;
                    const noneChecked = b.activeGroups === 0;
                    const partial = !allChecked && !noneChecked;

                    return (
                      <button
                        key={b.tag}
                        type="button"
                        data-testid={`country-toggle-${b.tag}`}
                        onClick={() => handleToggleCountry(b.tag, b.activeGroups > 0)}
                        className={`min-h-[40px] inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                          allChecked
                            ? 'bg-[#0099FF]/15 border-[#0099FF]/50 text-white'
                            : partial
                              ? 'bg-amber-500/15 border-amber-400/40 text-amber-100'
                              : 'bg-[#090C14] border-white/[0.08] text-slate-400 hover:text-slate-200 hover:border-white/20'
                        }`}
                      >
                        <span
                          className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                            allChecked
                              ? 'bg-[#0099FF] border-[#0099FF] text-[#060910]'
                              : partial
                                ? 'bg-amber-400 border-amber-400 text-[#060910]'
                                : 'border-white/25 bg-transparent'
                          }`}
                        >
                          {allChecked && <Check className="w-3 h-3 stroke-[3]" />}
                          {partial && <Minus className="w-3 h-3 stroke-[3]" />}
                        </span>
                        <span>{b.label}</span>
                        <span className="font-mono text-[11px] tabular-nums opacity-75">
                          {b.activeGroups}/{b.totalGroups}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Search & Filter Row */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={`Buscar grupo en ${meta.label} (ej. Movistar, Deportes, UK, Estrenos)...`}
                className="w-full min-h-[42px] bg-[#090C14] border border-white/12 rounded-xl pl-9 pr-3 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#0099FF]"
              />
            </div>

            <div className="flex items-center gap-1 bg-[#090C14] border border-white/10 rounded-xl p-1">
              {(
                [
                  { id: 'all', label: 'Todos' },
                  { id: 'checked', label: 'Marcados' },
                  { id: 'unchecked', label: 'Desmarcados' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setStateFilter(opt.id)}
                  className={`min-h-[32px] px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer ${
                    stateFilter === opt.id
                      ? 'bg-white text-[#060910]'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {search.trim() && filteredGroups.length > 0 && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleBulkFiltered(false)}
                  className="min-h-[40px] px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/35 text-emerald-200 text-xs font-semibold cursor-pointer"
                >
                  Marcar ({filteredGroups.length})
                </button>
                <button
                  type="button"
                  onClick={() => handleBulkFiltered(true)}
                  className="min-h-[40px] px-3 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/35 text-rose-200 text-xs font-semibold cursor-pointer"
                >
                  Desmarcar ({filteredGroups.length})
                </button>
              </div>
            )}
          </div>

          {/* Virtualized Group Checkboxes List */}
          <div className="rounded-xl bg-[#090C14] border border-white/[0.08] overflow-hidden">
            <div
              ref={scrollRef}
              className="max-h-[360px] overflow-y-auto divide-y divide-white/[0.05]"
            >
              {paddingTop > 0 && <div style={{ height: `${paddingTop}px` }} aria-hidden="true" />}

              {filteredGroups.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-400">
                  No hay grupos que coincidan con «{search}».
                </div>
              ) : (
                visibleSlice.map((g) => {
                  const checked = !g.hidden;
                  const countryName = COUNTRY_REGION_LABELS[g.regionTag] || g.regionTag;

                  return (
                    <button
                      key={g.key}
                      type="button"
                      role="checkbox"
                      aria-checked={checked}
                      onClick={() => handleToggleSingle(g.key, g.hidden)}
                      className={`w-full h-[54px] px-4 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                        checked
                          ? 'bg-[#0099FF]/[0.05] hover:bg-[#0099FF]/[0.10]'
                          : 'hover:bg-white/[0.04]'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span
                          className={`w-5 h-5 rounded-md flex items-center justify-center border shrink-0 transition-colors ${
                            checked
                              ? 'bg-[#0099FF] border-[#0099FF] text-[#060910]'
                              : 'border-white/25 bg-[#0E1320]'
                          }`}
                        >
                          {checked && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                        </span>
                        <div className="min-w-0">
                          <div
                            className={`text-xs sm:text-sm font-semibold truncate ${
                              checked ? 'text-white' : 'text-slate-400 line-through decoration-slate-600'
                            }`}
                          >
                            {g.name}
                          </div>
                          <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
                            <span>{countryName}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">
                              {g.count.toLocaleString('es-ES')} {meta.nounPlural}
                            </span>
                          </div>
                        </div>
                      </div>

                      <span
                        className={`text-[11px] font-semibold shrink-0 ${
                          checked ? 'text-[#38BDF8]' : 'text-slate-500'
                        }`}
                      >
                        {checked ? 'Visible' : 'Oculto'}
                      </span>
                    </button>
                  );
                })
              )}

              {paddingBottom > 0 && <div style={{ height: `${paddingBottom}px` }} aria-hidden="true" />}
            </div>

            {/* Live Bottom Summary */}
            <div className="px-4 py-3 border-t border-white/[0.08] bg-[#0D121D] flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="text-slate-300">
                <strong className="text-white font-mono tabular-nums">{activeGroupCount}</strong> de{' '}
                <span className="font-mono tabular-nums">{activeGroups.length}</span> grupos marcados{' '}
                <span className="text-slate-500">·</span>{' '}
                <strong className="text-[#38BDF8] font-mono tabular-nums">
                  {activeItemCount.toLocaleString('es-ES')}
                </strong>{' '}
                {meta.nounPlural} visibles en {meta.label}
              </div>
              <span className="text-[11px] text-slate-500">
                Cambios guardados automáticamente
              </span>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
