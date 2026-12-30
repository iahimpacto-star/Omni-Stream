import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Eye,
  EyeOff,
  Filter,
  Globe,
  GripVertical,
  Plus,
  RotateCcw,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import { useContainerVirtualizer } from '../hooks/useVirtualizer';
import type { ChannelSortMode } from '../types/media';
import {
  COUNTRY_REGION_LABELS,
  detectGroupCountryTag,
  reorderList,
} from '../utils/mediaParsers';
import { ChannelLogo } from './MediaArtwork';

interface ChannelManagerModalProps {
  onClose: () => void;
  initialTab?: 'groups' | 'channels' | 'favorites' | 'playlists';
}

export const ChannelManagerModal: React.FC<ChannelManagerModalProps> = ({
  onClose,
  initialTab = 'groups',
}) => {
  const {
    state,
    liveChannels,
    allChannelsIncludingHidden,
    allGroups,
    updateSettings,
    setChannelOrder,
    setGroupOrder,
    updateChannelCustomization,
    updateGroupCustomization,
    batchUpdateGroupVisibility,
    batchUpdateChannelVisibility,
    toggleFavoriteChannel,
    createFavoriteList,
    renameFavoriteList,
    deleteFavoriteList,
    toggleSourceActiveInGuide,
  } = useMediaStore();

  const [tab, setTab] = useState<'groups' | 'channels' | 'favorites' | 'playlists'>(initialTab);
  const [dragChannelIdx, setDragChannelIdx] = useState<number | null>(null);
  const [dragGroupIdx, setDragGroupIdx] = useState<number | null>(null);
  const [newFavName, setNewFavName] = useState('');
  const [channelSearch, setChannelSearch] = useState('');
  const [groupSearch, setGroupSearch] = useState('');
  const [selectedRegionFilter, setSelectedRegionFilter] = useState<string>('ALL');
  const [feedbackBanner, setFeedbackBanner] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    if (!feedbackBanner) return;
    const t = window.setTimeout(() => setFeedbackBanner(null), 3500);
    return () => window.clearTimeout(t);
  }, [feedbackBanner]);

  const activeChannelIdSet = useMemo(() => new Set(liveChannels.map((c) => c.id)), [liveChannels]);

  // Compute total channel counts & country tags per group (including hidden channels)
  const enrichedGroups = useMemo(() => {
    const totalCounts = new Map<string, number>();
    const sampleLang = new Map<string, string>();
    for (const ch of allChannelsIncludingHidden) {
      const baseGroup = state.channelCustomizations[ch.id]?.customGroup || ch.group;
      totalCounts.set(baseGroup, (totalCounts.get(baseGroup) || 0) + 1);
      if (ch.language && !sampleLang.has(baseGroup)) {
        sampleLang.set(baseGroup, ch.language);
      }
    }
    return allGroups.map((g) => ({
      ...g,
      totalCount: totalCounts.get(g.key) || g.count,
      regionTag: detectGroupCountryTag(g.name || g.key, sampleLang.get(g.key)),
    }));
  }, [allGroups, allChannelsIncludingHidden, state.channelCustomizations]);

  // Country/region summary for 1-tap toggle chips (TiviMate style)
  const regionSummaries = useMemo(() => {
    const map = new Map<
      string,
      { tag: string; label: string; totalGroups: number; visibleGroups: number; totalChannels: number }
    >();
    for (const g of enrichedGroups) {
      const entry = map.get(g.regionTag) || {
        tag: g.regionTag,
        label: COUNTRY_REGION_LABELS[g.regionTag] || g.regionTag,
        totalGroups: 0,
        visibleGroups: 0,
        totalChannels: 0,
      };
      entry.totalGroups += 1;
      if (!g.hidden) entry.visibleGroups += 1;
      entry.totalChannels += g.totalCount;
      map.set(g.regionTag, entry);
    }
    const order = ['ES', 'LATAM', 'UK', 'US', 'FR', 'DE', 'IT', 'PT', 'NL', 'AR', 'TR', 'PL', 'RO', 'RU', 'GR', 'ADULT', 'Otros'];
    return Array.from(map.values()).sort((a, b) => {
      const ia = order.indexOf(a.tag);
      const ib = order.indexOf(b.tag);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
  }, [enrichedGroups]);

  const hiddenGroupsCount = useMemo(() => enrichedGroups.filter((g) => g.hidden).length, [enrichedGroups]);
  const visibleGroupsCount = enrichedGroups.length - hiddenGroupsCount;

  const filteredGroups = useMemo(() => {
    const q = groupSearch.trim().toLowerCase();
    return enrichedGroups.filter((g) => {
      if (selectedRegionFilter !== 'ALL' && g.regionTag !== selectedRegionFilter) return false;
      if (!q) return true;
      const regionLabel = (COUNTRY_REGION_LABELS[g.regionTag] || g.regionTag).toLowerCase();
      return (
        g.name.toLowerCase().includes(q) ||
        g.key.toLowerCase().includes(q) ||
        regionLabel.includes(q)
      );
    });
  }, [enrichedGroups, groupSearch, selectedRegionFilter]);

  const applyRegionPreset = (allowedTags: Set<string>, label: string) => {
    const updates: Record<string, boolean> = {};
    let kept = 0;
    let hidden = 0;
    for (const g of enrichedGroups) {
      const shouldHide = !allowedTags.has(g.regionTag);
      updates[g.key] = shouldHide;
      if (shouldHide) hidden++;
      else kept++;
    }
    if (kept === 0) {
      setFeedbackBanner('No se detectaron grupos con esa etiqueta. Usa el buscador para filtrar manualmente.');
      return;
    }
    batchUpdateGroupVisibility(updates);
    setFeedbackBanner(`${label}: ${kept} grupos visibles · ${hidden} ocultos.`);
  };

  const toggleRegionGroups = (tag: string) => {
    const matching = enrichedGroups.filter((g) => g.regionTag === tag);
    if (matching.length === 0) return;
    const anyVisible = matching.some((g) => !g.hidden);
    const updates: Record<string, boolean> = {};
    for (const g of matching) {
      updates[g.key] = anyVisible; // if any visible -> hide all in this country; else show all
    }
    batchUpdateGroupVisibility(updates);
    const regionLabel = COUNTRY_REGION_LABELS[tag] || tag;
    setFeedbackBanner(
      anyVisible
        ? `Ocultados ${matching.length} grupos de ${regionLabel}.`
        : `Mostrados ${matching.length} grupos de ${regionLabel}.`
    );
  };

  const showAllGroups = () => {
    const updates: Record<string, boolean> = {};
    for (const g of enrichedGroups) {
      updates[g.key] = false;
    }
    batchUpdateGroupVisibility(updates);
    setFeedbackBanner(`Restaurados todos los grupos (${enrichedGroups.length}).`);
  };

  const hideFilteredGroups = () => {
    if (filteredGroups.length === 0) return;
    const updates: Record<string, boolean> = {};
    for (const g of filteredGroups) {
      updates[g.key] = true;
    }
    batchUpdateGroupVisibility(updates);
    setFeedbackBanner(`Ocultados ${filteredGroups.length} grupos que coinciden con el filtro.`);
  };

  const showFilteredGroups = () => {
    if (filteredGroups.length === 0) return;
    const updates: Record<string, boolean> = {};
    for (const g of filteredGroups) {
      updates[g.key] = false;
    }
    batchUpdateGroupVisibility(updates);
    setFeedbackBanner(`Mostrados ${filteredGroups.length} grupos que coinciden con el filtro.`);
  };

  const keepOnlyFilteredGroups = () => {
    if (filteredGroups.length === 0) return;
    const keepSet = new Set(filteredGroups.map((g) => g.key));
    const updates: Record<string, boolean> = {};
    for (const g of enrichedGroups) {
      updates[g.key] = !keepSet.has(g.key);
    }
    batchUpdateGroupVisibility(updates);
    setFeedbackBanner(`Dejados solo ${keepSet.size} grupos visibles (${enrichedGroups.length - keepSet.size} ocultos).`);
  };

  // Channel manager virtualization
  const channelIds = useMemo(() => allChannelsIncludingHidden.map((c) => c.id), [allChannelsIncludingHidden]);
  const channelIndexMap = useMemo(() => new Map(channelIds.map((id, i) => [id, i])), [channelIds]);
  const groupKeys = allGroups.map((g) => g.key);

  const visibleChannelsInList = useMemo(() => {
    const q = channelSearch.trim().toLowerCase();
    if (!q) return allChannelsIncludingHidden;
    return allChannelsIncludingHidden.filter((ch) =>
      `${ch.effectiveName} ${ch.effectiveGroup} ${ch.effectiveNumber}`.toLowerCase().includes(q)
    );
  }, [allChannelsIncludingHidden, channelSearch]);

  const {
    scrollRef: channelsScrollRef,
    startIndex: chStart,
    endIndex: chEnd,
    paddingTop: chPadTop,
    paddingBottom: chPadBottom,
  } = useContainerVirtualizer({
    itemCount: visibleChannelsInList.length,
    itemHeight: 72,
    overscan: 8,
    defaultViewportHeight: 420,
  });

  const windowedChannels = useMemo(
    () => visibleChannelsInList.slice(chStart, chEnd),
    [visibleChannelsInList, chStart, chEnd]
  );

  const {
    scrollRef: groupsScrollRef,
    startIndex: grpStart,
    endIndex: grpEnd,
    paddingTop: grpPadTop,
    paddingBottom: grpPadBottom,
  } = useContainerVirtualizer({
    itemCount: filteredGroups.length,
    itemHeight: 62,
    overscan: 10,
    defaultViewportHeight: 360,
  });

  const windowedGroups = useMemo(
    () => filteredGroups.slice(grpStart, grpEnd),
    [filteredGroups, grpStart, grpEnd]
  );

  const moveChannel = (fromIdx: number, toIdx: number) => {
    if (channelIds.length > 500) {
      setFeedbackBanner('Para listas con más de 500 canales, usa Favoritos o número de dial personalizado.');
      return;
    }
    const nextOrder = reorderList(channelIds, fromIdx, toIdx);
    setChannelOrder(nextOrder);
  };

  const moveGroup = (fromIdx: number, toIdx: number) => {
    const nextOrder = reorderList(groupKeys, fromIdx, toIdx);
    setGroupOrder(nextOrder);
  };

  const hideMatchingChannels = () => {
    if (visibleChannelsInList.length === 0 || visibleChannelsInList.length === allChannelsIncludingHidden.length) return;
    const updates: Record<string, boolean> = {};
    for (const ch of visibleChannelsInList) {
      updates[ch.id] = true;
    }
    batchUpdateChannelVisibility(updates);
    setFeedbackBanner(`Ocultados ${visibleChannelsInList.length} canales que coinciden con «${channelSearch.trim()}».`);
  };

  const showMatchingChannels = () => {
    if (visibleChannelsInList.length === 0) return;
    const updates: Record<string, boolean> = {};
    for (const ch of visibleChannelsInList) {
      updates[ch.id] = false;
    }
    batchUpdateChannelVisibility(updates);
    setFeedbackBanner(`Mostrados ${visibleChannelsInList.length} canales.`);
  };

  const iptvSources = state.sources.filter((s) => s.type === 'iptv');

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Filtrar países, grupos y canales"
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/85 backdrop-blur-md"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-5xl bg-[#0A0F1A] border border-white/15 rounded-2xl shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="px-5 sm:px-6 py-4 border-b border-white/10 flex items-center justify-between gap-4 bg-[#070B14]">
          <div className="min-w-0">
            <h2 className="font-display text-lg sm:text-xl font-bold text-white truncate">
              Filtrar países, grupos y favoritos
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Oculta países o grupos enteros (como UK, FR, DE o Movistar UK), deja solo Español y organiza tus Favoritos
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar gestor de canales"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Sub-nav tabs */}
        <div className="px-5 sm:px-6 py-3 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3 bg-[#0D1424]/70">
          <div className="flex items-center gap-1 bg-[#060910] p-1 rounded-xl border border-white/10 overflow-x-auto max-w-full">
            {[
              { id: 'groups', label: `Países y Grupos (${visibleGroupsCount}/${enrichedGroups.length})` },
              { id: 'channels', label: `Canales (${liveChannels.length})` },
              { id: 'favorites', label: `Favoritos (${state.favoriteChannelLists.length})` },
              { id: 'playlists', label: `Listas (${iptvSources.length})` },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id as typeof tab)}
                className={`px-3 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  tab === t.id ? 'bg-[#0099FF] text-[#060910]' : 'text-slate-300 hover:text-white'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={state.settings.hideEmptyGroups}
                onChange={(e) => updateSettings({ hideEmptyGroups: e.target.checked })}
                className="rounded accent-[#0099FF]"
              />
              <span>Ocultar vacíos</span>
            </label>
            <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={state.settings.hideDuplicateChannels}
                onChange={(e) => updateSettings({ hideDuplicateChannels: e.target.checked })}
                className="rounded accent-[#0099FF]"
              />
              <span>Ocultar duplicados</span>
            </label>
          </div>
        </div>

        {feedbackBanner && (
          <div className="px-5 sm:px-6 py-2.5 bg-[#0099FF]/15 border-b border-[#0099FF]/30 text-xs font-medium text-sky-100 flex items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <Check className="w-4 h-4 text-[#0099FF] shrink-0" />
              {feedbackBanner}
            </span>
            <button
              type="button"
              onClick={() => setFeedbackBanner(null)}
              className="text-sky-200 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          {tab === 'groups' && (
            <div className="space-y-5">
              {/* 1-Click Quick Presets */}
              <div className="p-4 rounded-2xl bg-[#0F172A]/80 border border-white/10 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-white">
                    <Globe className="w-4 h-4 text-[#0099FF]" />
                    <span>Filtro rápido por idioma y país (estilo TiviMate)</span>
                  </div>
                  <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                    {visibleGroupsCount} visibles · {hiddenGroupsCount} ocultos
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="preset-only-es"
                    onClick={() => applyRegionPreset(new Set(['ES']), 'Solo España (ES)')}
                    className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#0099FF] hover:bg-[#38BDF8] text-[#060910] text-xs font-bold transition-colors cursor-pointer"
                  >
                    Dejar solo España (ES)
                  </button>
                  <button
                    type="button"
                    data-testid="preset-es-latam"
                    onClick={() => applyRegionPreset(new Set(['ES', 'LATAM']), 'España + Latinoamérica')}
                    className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-white text-xs font-semibold transition-colors cursor-pointer"
                  >
                    Solo Español (ES + Latam)
                  </button>
                  {regionSummaries.some((r) => r.tag === 'ADULT' && r.visibleGroups > 0) && (
                    <button
                      type="button"
                      onClick={() => toggleRegionGroups('ADULT')}
                      className="min-h-[40px] px-3.5 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/30 text-rose-200 text-xs font-semibold transition-colors cursor-pointer"
                    >
                      Ocultar +18
                    </button>
                  )}
                  {hiddenGroupsCount > 0 && (
                    <button
                      type="button"
                      onClick={showAllGroups}
                      className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/[0.06] hover:bg-white/15 text-slate-200 text-xs font-medium transition-colors cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Mostrar todos</span>
                    </button>
                  )}
                </div>

                {/* Individual Country Toggle Grid */}
                {regionSummaries.length > 1 && (
                  <div className="pt-2 border-t border-white/[0.07]">
                    <p className="text-[11px] text-slate-400 mb-2">
                      Pulsa un país para ocultar o activar todos sus grupos a la vez:
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {regionSummaries.map((reg) => {
                        const allHidden = reg.visibleGroups === 0;
                        return (
                          <button
                            key={reg.tag}
                            type="button"
                            onClick={() => toggleRegionGroups(reg.tag)}
                            className={`min-h-[38px] inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-medium transition-colors cursor-pointer ${
                              allHidden
                                ? 'bg-[#060910] border-white/[0.08] text-slate-500 line-through hover:text-slate-300'
                                : 'bg-[#121D33] border-[#0099FF]/35 text-white hover:bg-[#162542]'
                            }`}
                          >
                            {allHidden ? (
                              <EyeOff className="w-3.5 h-3.5 text-slate-500" />
                            ) : (
                              <Eye className="w-3.5 h-3.5 text-[#0099FF]" />
                            )}
                            <span>{reg.label}</span>
                            <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                              {reg.visibleGroups}/{reg.totalGroups}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Search + Bulk Actions for specific groups (e.g. "Movistar UK") */}
              <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center justify-between gap-2.5">
                <div className="relative flex-1 min-w-[220px]">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={groupSearch}
                    onChange={(e) => setGroupSearch(e.target.value)}
                    placeholder="Buscar grupo (ej. Movistar, UK, Deportes, Cine)..."
                    aria-label="Buscar grupo para ocultar o mostrar"
                    className="w-full bg-[#0F172A] border border-white/15 rounded-xl pl-9 pr-3 py-2.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#0099FF]"
                  />
                </div>

                <select
                  aria-label="Filtrar lista por país"
                  value={selectedRegionFilter}
                  onChange={(e) => setSelectedRegionFilter(e.target.value)}
                  className="bg-[#0F172A] border border-white/15 rounded-xl px-3 py-2.5 text-xs text-white"
                >
                  <option value="ALL">Todos los países ({enrichedGroups.length})</option>
                  {regionSummaries.map((r) => (
                    <option key={r.tag} value={r.tag}>
                      {r.label} ({r.totalGroups})
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Ordenación de grupos"
                  value={state.settings.groupSortMode}
                  onChange={(e) =>
                    updateSettings({ groupSortMode: e.target.value as 'default' | 'alpha_asc' | 'alpha_desc' })
                  }
                  className="bg-[#0F172A] border border-white/15 rounded-xl px-3 py-2.5 text-xs text-white"
                >
                  <option value="default">Orden manual</option>
                  <option value="alpha_asc">Alfabético (A–Z)</option>
                  <option value="alpha_desc">Alfabético (Z–A)</option>
                </select>
              </div>

              {/* Contextual Bulk Action Strip when searching or filtering */}
              {(groupSearch.trim() || selectedRegionFilter !== 'ALL') && filteredGroups.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 px-3.5 py-2.5 rounded-xl bg-[#111B2E] border border-[#0099FF]/25">
                  <Filter className="w-3.5 h-3.5 text-[#0099FF]" />
                  <span className="text-xs text-slate-300 font-medium mr-auto">
                    {filteredGroups.length} grupos coinciden
                  </span>
                  <button
                    type="button"
                    data-testid="bulk-hide-groups"
                    onClick={hideFilteredGroups}
                    className="px-3 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/30 text-rose-200 text-xs font-semibold cursor-pointer"
                  >
                    Ocultar estos {filteredGroups.length}
                  </button>
                  <button
                    type="button"
                    onClick={showFilteredGroups}
                    className="px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/30 text-emerald-200 text-xs font-semibold cursor-pointer"
                  >
                    Mostrar estos {filteredGroups.length}
                  </button>
                  <button
                    type="button"
                    onClick={keepOnlyFilteredGroups}
                    className="px-3 py-1.5 rounded-lg bg-[#0099FF]/20 hover:bg-[#0099FF]/30 border border-[#0099FF]/40 text-sky-200 text-xs font-semibold cursor-pointer"
                  >
                    Dejar solo estos
                  </button>
                </div>
              )}

              {/* Virtualized Groups List */}
              <div
                ref={groupsScrollRef}
                className="max-h-[380px] overflow-y-auto pr-1"
              >
                {grpPadTop > 0 && <div style={{ height: `${grpPadTop}px` }} aria-hidden="true" />}
                <div className="space-y-2">
                  {windowedGroups.map((g, offsetIdx) => {
                    const realIdx = allGroups.findIndex((item) => item.key === g.key);
                    return (
                      <div
                        key={g.key}
                        draggable={!groupSearch.trim() && selectedRegionFilter === 'ALL'}
                        onDragStart={() => setDragGroupIdx(realIdx)}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={() => {
                          if (dragGroupIdx !== null && dragGroupIdx !== realIdx) {
                            moveGroup(dragGroupIdx, realIdx);
                          }
                          setDragGroupIdx(null);
                        }}
                        className={`flex items-center gap-2.5 sm:gap-3 p-2.5 sm:p-3 rounded-xl border transition-colors ${
                          g.hidden
                            ? 'bg-[#060910]/60 border-white/[0.05] opacity-60'
                            : 'bg-[#0F172A]/90 border-white/[0.09]'
                        }`}
                      >
                        <div className="hidden sm:flex items-center gap-0.5 text-slate-500 cursor-grab shrink-0">
                          <GripVertical className="w-4 h-4" />
                          <button
                            type="button"
                            onClick={() => moveGroup(realIdx, realIdx - 1)}
                            disabled={realIdx <= 0}
                            aria-label={`Subir grupo ${g.name}`}
                            className="p-1 rounded hover:bg-white/10 hover:text-white disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveGroup(realIdx, realIdx + 1)}
                            disabled={realIdx >= allGroups.length - 1 || offsetIdx < 0}
                            aria-label={`Bajar grupo ${g.name}`}
                            className="p-1 rounded hover:bg-white/10 hover:text-white disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <span className="font-mono text-[10px] font-bold text-[#0099FF] w-11 text-center shrink-0">
                          {g.regionTag}
                        </span>

                        <input
                          type="text"
                          aria-label={`Renombrar grupo ${g.key}`}
                          value={g.name}
                          onChange={(e) => updateGroupCustomization(g.key, { customName: e.target.value })}
                          className="flex-1 min-w-0 bg-[#060910] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs sm:text-sm text-white"
                        />

                        <span className="font-mono text-xs text-slate-400 tabular-nums shrink-0 hidden md:inline">
                          {g.totalCount} ch
                        </span>

                        <button
                          type="button"
                          onClick={() => updateGroupCustomization(g.key, { hidden: !g.hidden })}
                          className={`min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer shrink-0 ${
                            g.hidden
                              ? 'bg-rose-500/15 text-rose-300 hover:bg-rose-500/25'
                              : 'bg-[#0099FF]/15 text-sky-200 hover:bg-[#0099FF]/25'
                          }`}
                        >
                          {g.hidden ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          <span>{g.hidden ? 'Oculto' : 'Visible'}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
                {grpPadBottom > 0 && <div style={{ height: `${grpPadBottom}px` }} aria-hidden="true" />}
              </div>
            </div>
          )}

          {tab === 'channels' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="relative flex-1 min-w-[220px]">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={channelSearch}
                    onChange={(e) => setChannelSearch(e.target.value)}
                    placeholder="Buscar canal (ej. Movistar UK, DAZN, La 1)..."
                    aria-label="Filtrar canales en el gestor"
                    className="w-full bg-[#0F172A] border border-white/15 rounded-xl pl-9 pr-3 py-2 text-xs text-white placeholder:text-slate-500"
                  />
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-xs text-slate-400 hidden sm:inline">Orden:</span>
                  <select
                    aria-label="Ordenación automática de canales"
                    value={state.settings.channelSortMode}
                    onChange={(e) => updateSettings({ channelSortMode: e.target.value as ChannelSortMode })}
                    className="bg-[#0F172A] border border-white/15 rounded-xl px-3 py-2 text-xs text-white"
                  >
                    <option value="default">Orden manual / Por defecto</option>
                    <option value="alpha_asc">Alfabético (A–Z)</option>
                    <option value="alpha_desc">Alfabético (Z–A)</option>
                    <option value="number">Por número de dial</option>
                    <option value="most_watched">Más vistos</option>
                    <option value="recent">Recientes</option>
                  </select>
                </div>
              </div>

              {channelSearch.trim() && visibleChannelsInList.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 px-3.5 py-2.5 rounded-xl bg-[#111B2E] border border-[#0099FF]/25">
                  <span className="text-xs text-slate-300 font-medium mr-auto">
                    {visibleChannelsInList.length} canales coinciden con «{channelSearch.trim()}»
                  </span>
                  <button
                    type="button"
                    onClick={hideMatchingChannels}
                    className="px-3 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/30 text-rose-200 text-xs font-semibold cursor-pointer"
                  >
                    Ocultar estos {visibleChannelsInList.length} canales
                  </button>
                  <button
                    type="button"
                    onClick={showMatchingChannels}
                    className="px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/30 text-emerald-200 text-xs font-semibold cursor-pointer"
                  >
                    Mostrar todos
                  </button>
                </div>
              )}

              <div
                ref={channelsScrollRef}
                data-testid="virtualized-channel-manager"
                className="max-h-[430px] overflow-y-auto pr-1"
              >
                {chPadTop > 0 && <div style={{ height: `${chPadTop}px` }} aria-hidden="true" />}
                <div className="space-y-2">
                  {windowedChannels.map((ch) => {
                    const realIdx = channelIndexMap.get(ch.id) ?? 0;
                    const custom = state.channelCustomizations[ch.id] || {};
                    const isHidden = Boolean(custom.hidden);

                    return (
                      <div
                        key={ch.id}
                        draggable={channelIds.length <= 500}
                        onDragStart={() => setDragChannelIdx(realIdx)}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={() => {
                          if (dragChannelIdx !== null && dragChannelIdx !== realIdx) {
                            moveChannel(dragChannelIdx, realIdx);
                          }
                          setDragChannelIdx(null);
                        }}
                        className={`flex flex-wrap lg:flex-nowrap items-center gap-2.5 p-2.5 sm:p-3 rounded-xl border transition-colors ${
                          isHidden
                            ? 'bg-[#060910]/60 border-white/[0.05] opacity-60'
                            : 'bg-[#0F172A]/90 border-white/[0.08]'
                        }`}
                      >
                        {channelIds.length <= 500 && (
                          <div className="hidden sm:flex items-center gap-0.5 text-slate-500 cursor-grab shrink-0">
                            <GripVertical className="w-4 h-4" />
                            <button
                              type="button"
                              onClick={() => moveChannel(realIdx, realIdx - 1)}
                              disabled={realIdx <= 0}
                              aria-label={`Subir ${ch.effectiveName}`}
                              className="p-1 rounded hover:bg-white/10 hover:text-white disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => moveChannel(realIdx, realIdx + 1)}
                              disabled={realIdx >= channelIds.length - 1}
                              aria-label={`Bajar ${ch.effectiveName}`}
                              className="p-1 rounded hover:bg-white/10 hover:text-white disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}

                        <ChannelLogo name={ch.effectiveName} logo={ch.logo} color={ch.logoColor} size="sm" />

                        <input
                          type="number"
                          aria-label={`Número de canal de ${ch.effectiveName}`}
                          value={ch.effectiveNumber}
                          onChange={(e) =>
                            updateChannelCustomization(ch.id, {
                              customNumber: Math.max(1, parseInt(e.target.value, 10) || 1),
                            })
                          }
                          className="w-14 bg-[#060910] border border-white/10 rounded-lg px-2 py-1.5 text-xs font-mono text-white text-center tabular-nums"
                        />

                        <input
                          type="text"
                          aria-label={`Nombre personalizado de ${ch.name}`}
                          value={custom.customName ?? ch.name}
                          onChange={(e) =>
                            updateChannelCustomization(ch.id, { customName: e.target.value })
                          }
                          className="flex-1 min-w-[140px] bg-[#060910] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white"
                        />

                        <span className="text-[11px] text-slate-400 shrink-0 hidden md:inline max-w-[150px] truncate">
                          {ch.effectiveGroup}
                        </span>

                        <div className="flex items-center gap-1 flex-wrap">
                          {state.favoriteChannelLists.map((fav) => {
                            const inFav = fav.channelIds.includes(ch.id);
                            return (
                              <button
                                key={fav.id}
                                type="button"
                                onClick={() => toggleFavoriteChannel(ch.id, fav.id)}
                                title={`Asignar a ${fav.name}`}
                                className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[11px] border transition-colors cursor-pointer ${
                                  inFav
                                    ? 'bg-amber-500/20 border-amber-400/40 text-amber-200'
                                    : 'bg-[#060910] border-white/10 text-slate-400 hover:text-white'
                                }`}
                              >
                                <Star className={`w-3 h-3 ${inFav ? 'fill-current' : ''}`} />
                                <span className="max-w-[78px] truncate">{fav.name}</span>
                              </button>
                            );
                          })}
                        </div>

                        <button
                          type="button"
                          onClick={() => updateChannelCustomization(ch.id, { hidden: !isHidden })}
                          aria-label={isHidden ? `Mostrar ${ch.effectiveName}` : `Ocultar ${ch.effectiveName}`}
                          className={`min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                            isHidden
                              ? 'bg-rose-500/15 text-rose-300 hover:bg-rose-500/25'
                              : 'bg-white/[0.06] text-slate-200 hover:bg-white/[0.12]'
                          }`}
                        >
                          {isHidden ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          <span>{isHidden ? 'Oculto' : 'Visible'}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
                {chPadBottom > 0 && <div style={{ height: `${chPadBottom}px` }} aria-hidden="true" />}
              </div>
            </div>
          )}

          {tab === 'favorites' && (
            <div className="space-y-4">
              <p className="text-xs text-slate-400">
                Crea listas de favoritos personalizadas (como en TiviMate: Deportes, Cine, Infantil...) y añade cualquier canal con la estrella ★ desde la vista de TV.
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!newFavName.trim()) return;
                  createFavoriteList(newFavName);
                  setNewFavName('');
                }}
                className="flex gap-2.5"
              >
                <input
                  type="text"
                  value={newFavName}
                  onChange={(e) => setNewFavName(e.target.value)}
                  placeholder="Nueva lista de favoritos (ej. Fútbol, Cine, TDT)..."
                  aria-label="Nombre de nueva lista de favoritos"
                  className="flex-1 bg-[#0F172A] border border-white/15 rounded-xl px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500"
                />
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#0099FF] text-[#060910] text-xs font-bold hover:bg-[#38BDF8] cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Crear lista</span>
                </button>
              </form>

              <div className="space-y-2.5">
                {state.favoriteChannelLists.map((fav, idx) => {
                  const activeCount = fav.channelIds.filter((id) => activeChannelIdSet.has(id)).length;
                  return (
                    <div
                      key={fav.id}
                      className="flex items-center justify-between gap-3 p-3.5 sm:p-4 rounded-xl bg-[#0F172A]/90 border border-white/[0.08]"
                    >
                      <div className="flex items-center gap-3 flex-1 min-w-0">
                        <Star className="w-4 h-4 text-amber-400 fill-current shrink-0" />
                        <div className="flex-1 min-w-0">
                          <input
                            type="text"
                            aria-label={`Renombrar lista ${fav.name}`}
                            value={fav.name}
                            onChange={(e) => renameFavoriteList(fav.id, e.target.value)}
                            className="w-full max-w-xs bg-[#060910] border border-white/10 rounded-lg px-2.5 py-1 text-sm font-semibold text-white"
                          />
                          <div className="text-xs text-slate-400 mt-1 font-mono tabular-nums">
                            {activeCount} canales activos en esta lista
                          </div>
                        </div>
                      </div>
                      {idx > 0 && (
                        <button
                          type="button"
                          onClick={() => deleteFavoriteList(fav.id)}
                          className="min-h-[38px] inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs text-rose-300 hover:bg-rose-500/15 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Eliminar</span>
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {tab === 'playlists' && (
            <div className="space-y-3">
              <p className="text-xs text-slate-400">
                Activa o desactiva qué listas IPTV aparecen actualmente en la guía de TV en Directo.
              </p>
              {iptvSources.length === 0 ? (
                <div className="p-8 rounded-xl bg-[#0F172A] text-center text-xs text-slate-400">
                  No hay listas IPTV configuradas todavía. Añade una desde Fuentes y Ajustes.
                </div>
              ) : (
                iptvSources.map((src) => {
                  const active = src.enabled && src.activeInGuide !== false;
                  return (
                    <div
                      key={src.id}
                      className="flex items-center justify-between gap-4 p-4 rounded-xl bg-[#0F172A]/90 border border-white/[0.08]"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-white truncate">{src.name}</div>
                        <div className="text-xs text-slate-400 mt-0.5 truncate">
                          {src.statusMessage || 'Lista IPTV conectada'}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleSourceActiveInGuide(src.id)}
                        className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
                          active
                            ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/30'
                            : 'bg-white/[0.06] text-slate-400 border border-white/10'
                        }`}
                      >
                        {active ? 'Activa en guía' : 'Oculta en guía'}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 sm:px-6 py-3.5 border-t border-white/10 flex items-center justify-between gap-3 bg-[#070B14]">
          <span className="text-xs text-slate-400 font-mono tabular-nums">
            {liveChannels.length} canales visibles
          </span>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[42px] px-5 py-2 rounded-xl bg-[#0099FF] text-[#060910] text-xs font-bold hover:bg-[#38BDF8] transition-colors cursor-pointer"
          >
            Aplicar y volver a TV
          </button>
        </div>
      </div>
    </div>
  );
};
