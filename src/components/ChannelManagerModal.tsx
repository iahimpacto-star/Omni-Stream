import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  GripVertical,
  Plus,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import { useContainerVirtualizer } from '../hooks/useVirtualizer';
import type { ChannelSortMode } from '../types/media';
import { reorderList } from '../utils/mediaParsers';
import { ChannelLogo } from './MediaArtwork';

interface ChannelManagerModalProps {
  onClose: () => void;
}

export const ChannelManagerModal: React.FC<ChannelManagerModalProps> = ({ onClose }) => {
  const {
    state,
    allChannelsIncludingHidden,
    allGroups,
    updateSettings,
    setChannelOrder,
    setGroupOrder,
    updateChannelCustomization,
    updateGroupCustomization,
    toggleFavoriteChannel,
    createFavoriteList,
    deleteFavoriteList,
    toggleSourceActiveInGuide,
  } = useMediaStore();

  const [tab, setTab] = useState<'channels' | 'groups' | 'favorites' | 'playlists'>('channels');
  const [dragChannelIdx, setDragChannelIdx] = useState<number | null>(null);
  const [dragGroupIdx, setDragGroupIdx] = useState<number | null>(null);
  const [newFavName, setNewFavName] = useState('');
  const [filterText, setFilterText] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const channelIds = useMemo(() => allChannelsIncludingHidden.map((c) => c.id), [allChannelsIncludingHidden]);
  const channelIndexMap = useMemo(() => new Map(channelIds.map((id, i) => [id, i])), [channelIds]);
  const groupKeys = allGroups.map((g) => g.key);

  const visibleChannelsInList = useMemo(
    () =>
      allChannelsIncludingHidden.filter((ch) =>
        filterText.trim()
          ? `${ch.effectiveName} ${ch.effectiveGroup} ${ch.effectiveNumber}`
              .toLowerCase()
              .includes(filterText.trim().toLowerCase())
          : true
      ),
    [allChannelsIncludingHidden, filterText]
  );

  const {
    scrollRef: channelsScrollRef,
    startIndex: chStart,
    endIndex: chEnd,
    paddingTop: chPadTop,
    paddingBottom: chPadBottom,
  } = useContainerVirtualizer({
    itemCount: visibleChannelsInList.length,
    itemHeight: 68,
    overscan: 8,
    defaultViewportHeight: 420,
  });

  const windowedChannels = useMemo(
    () => visibleChannelsInList.slice(chStart, chEnd),
    [visibleChannelsInList, chStart, chEnd]
  );

  const moveChannel = (fromIdx: number, toIdx: number) => {
    const nextOrder = reorderList(channelIds, fromIdx, toIdx);
    setChannelOrder(nextOrder);
  };

  const moveGroup = (fromIdx: number, toIdx: number) => {
    const nextOrder = reorderList(groupKeys, fromIdx, toIdx);
    setGroupOrder(nextOrder);
  };

  const iptvSources = state.sources.filter((s) => s.type === 'iptv');

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Gestionar canales y grupos"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-5xl bg-[#0E121B] border border-white/15 rounded-2xl shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/10 flex items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-xl font-bold text-white">
              Gestionar canales y grupos
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Arrastra para reordenar, renombra, oculta o asigna a listas de favoritos personalizadas
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar gestor de canales"
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Sub-nav tabs */}
        <div className="px-6 py-3 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3 bg-[#121620]/60">
          <div className="flex items-center gap-1 bg-[#090B10] p-1 rounded-xl border border-white/10">
            {[
              { id: 'channels', label: `Canales (${allChannelsIncludingHidden.length})` },
              { id: 'groups', label: `Grupos (${allGroups.length})` },
              { id: 'favorites', label: `Favoritos (${state.favoriteChannelLists.length})` },
              { id: 'playlists', label: `Listas IPTV (${iptvSources.length})` },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id as typeof tab)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  tab === t.id ? 'bg-white text-[#090B10]' : 'text-slate-300 hover:text-white'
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
                className="rounded accent-sky-400"
              />
              <span>Ocultar grupos vacíos</span>
            </label>
            <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={state.settings.hideDuplicateChannels}
                onChange={(e) => updateSettings({ hideDuplicateChannels: e.target.checked })}
                className="rounded accent-sky-400"
              />
              <span>Ocultar duplicados</span>
            </label>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6">
          {tab === 'channels' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <input
                  type="search"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  placeholder="Filtrar canal por nombre o grupo..."
                  aria-label="Filtrar canales en el gestor"
                  className="w-full sm:w-64 bg-[#121620] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
                />

                <div className="flex items-center gap-2">
                  <span className="text-xs text-slate-400">Ordenación automática:</span>
                  <select
                    aria-label="Ordenación automática de canales"
                    value={state.settings.channelSortMode}
                    onChange={(e) => updateSettings({ channelSortMode: e.target.value as ChannelSortMode })}
                    className="bg-[#121620] border border-white/10 rounded-lg px-3 py-2 text-xs text-white"
                  >
                    <option value="default">Orden manual / Por defecto</option>
                    <option value="alpha_asc">Alfabético (A–Z)</option>
                    <option value="alpha_desc">Alfabético (Z–A)</option>
                    <option value="number">Por número de canal</option>
                    <option value="most_watched">Más vistos</option>
                    <option value="recent">Recientes</option>
                  </select>
                </div>
              </div>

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
                        draggable
                        onDragStart={() => setDragChannelIdx(realIdx)}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={() => {
                          if (dragChannelIdx !== null && dragChannelIdx !== realIdx) {
                            moveChannel(dragChannelIdx, realIdx);
                          }
                          setDragChannelIdx(null);
                        }}
                        className={`flex flex-wrap lg:flex-nowrap items-center gap-3 p-3 rounded-xl border transition-colors ${
                          isHidden
                            ? 'bg-[#090B10]/50 border-white/[0.05] opacity-60'
                            : 'bg-[#121620] border-white/[0.08]'
                        }`}
                      >
                        <div className="flex items-center gap-1 text-slate-500 cursor-grab shrink-0">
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

                        <ChannelLogo name={ch.effectiveName} logo={ch.logo} color={ch.logoColor} size="sm" />

                        {/* Editable channel number */}
                        <input
                          type="number"
                          aria-label={`Número de canal de ${ch.effectiveName}`}
                          value={ch.effectiveNumber}
                          onChange={(e) =>
                            updateChannelCustomization(ch.id, {
                              customNumber: Math.max(1, parseInt(e.target.value, 10) || 1),
                            })
                          }
                          className="w-16 bg-[#090B10] border border-white/10 rounded-lg px-2 py-1.5 text-xs font-mono text-white text-center tabular-nums"
                        />

                        {/* Editable channel name */}
                        <input
                          type="text"
                          aria-label={`Nombre personalizado de ${ch.name}`}
                          value={custom.customName ?? ch.name}
                          onChange={(e) =>
                            updateChannelCustomization(ch.id, { customName: e.target.value })
                          }
                          className="flex-1 min-w-[150px] bg-[#090B10] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white"
                        />

                        {/* Group badge/selector */}
                        <span className="text-xs text-slate-400 shrink-0 hidden sm:inline">
                          {ch.effectiveGroup}
                        </span>

                        {/* Multi-favorites toggles */}
                        <div className="flex items-center gap-1 flex-wrap">
                          {state.favoriteChannelLists.map((fav) => {
                            const inFav = fav.channelIds.includes(ch.id);
                            return (
                              <button
                                key={fav.id}
                                type="button"
                                onClick={() => toggleFavoriteChannel(ch.id, fav.id)}
                                title={`Asignar a ${fav.name}`}
                                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] border transition-colors cursor-pointer ${
                                  inFav
                                    ? 'bg-amber-500/20 border-amber-400/40 text-amber-200'
                                    : 'bg-[#090B10] border-white/10 text-slate-400 hover:text-white'
                                }`}
                              >
                                <Star className={`w-3 h-3 ${inFav ? 'fill-current' : ''}`} />
                                <span className="max-w-[78px] truncate">{fav.name}</span>
                              </button>
                            );
                          })}
                        </div>

                        {/* Visibility toggle */}
                        <button
                          type="button"
                          onClick={() => updateChannelCustomization(ch.id, { hidden: !isHidden })}
                          aria-label={isHidden ? `Mostrar ${ch.effectiveName}` : `Ocultar ${ch.effectiveName}`}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0 ${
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

          {tab === 'groups' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs text-slate-400">
                  Arrastra o usa las flechas para cambiar el orden de las categorías en la guía EPG.
                </p>
                <select
                  aria-label="Ordenación de grupos"
                  value={state.settings.groupSortMode}
                  onChange={(e) =>
                    updateSettings({ groupSortMode: e.target.value as 'default' | 'alpha_asc' | 'alpha_desc' })
                  }
                  className="bg-[#121620] border border-white/10 rounded-lg px-3 py-2 text-xs text-white"
                >
                  <option value="default">Orden manual</option>
                  <option value="alpha_asc">Alfabético (A–Z)</option>
                  <option value="alpha_desc">Alfabético (Z–A)</option>
                </select>
              </div>

              <div className="space-y-2">
                {allGroups.map((g, idx) => (
                  <div
                    key={g.key}
                    draggable
                    onDragStart={() => setDragGroupIdx(idx)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => {
                      if (dragGroupIdx !== null && dragGroupIdx !== idx) {
                        moveGroup(dragGroupIdx, idx);
                      }
                      setDragGroupIdx(null);
                    }}
                    className={`flex items-center gap-3 p-3 rounded-xl border ${
                      g.hidden
                        ? 'bg-[#090B10]/50 border-white/[0.05] opacity-60'
                        : 'bg-[#121620] border-white/[0.08]'
                    }`}
                  >
                    <div className="flex items-center gap-1 text-slate-500 cursor-grab">
                      <GripVertical className="w-4 h-4" />
                      <button
                        type="button"
                        onClick={() => moveGroup(idx, idx - 1)}
                        disabled={idx <= 0}
                        aria-label={`Subir grupo ${g.name}`}
                        className="p-1 rounded hover:bg-white/10 hover:text-white disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveGroup(idx, idx + 1)}
                        disabled={idx >= allGroups.length - 1}
                        aria-label={`Bajar grupo ${g.name}`}
                        className="p-1 rounded hover:bg-white/10 hover:text-white disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <input
                      type="text"
                      aria-label={`Renombrar grupo ${g.key}`}
                      value={g.name}
                      onChange={(e) => updateGroupCustomization(g.key, { customName: e.target.value })}
                      className="flex-1 bg-[#090B10] border border-white/10 rounded-lg px-3 py-1.5 text-sm text-white"
                    />

                    <span className="font-mono text-xs text-slate-400 tabular-nums shrink-0">
                      {g.count} canales
                    </span>

                    <button
                      type="button"
                      onClick={() => updateGroupCustomization(g.key, { hidden: !g.hidden })}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                        g.hidden
                          ? 'bg-rose-500/15 text-rose-300'
                          : 'bg-white/[0.06] text-slate-200 hover:bg-white/[0.12]'
                      }`}
                    >
                      {g.hidden ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      <span>{g.hidden ? 'Oculto' : 'Visible'}</span>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'favorites' && (
            <div className="space-y-4">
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
                  placeholder="Nueva lista de favoritos (ej. Deportes Finde)..."
                  aria-label="Nombre de nueva lista de favoritos"
                  className="flex-1 bg-[#121620] border border-white/10 rounded-lg px-3.5 py-2 text-sm text-white placeholder:text-slate-500"
                />
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Crear lista</span>
                </button>
              </form>

              <div className="space-y-2.5">
                {state.favoriteChannelLists.map((fav, idx) => (
                  <div
                    key={fav.id}
                    className="flex items-center justify-between gap-3 p-4 rounded-xl bg-[#121620] border border-white/[0.08]"
                  >
                    <div>
                      <div className="font-display text-sm font-semibold text-white flex items-center gap-2">
                        <Star className="w-4 h-4 text-amber-400 fill-current" />
                        <span>{fav.name}</span>
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
                        {fav.channelIds.length} canales asignados
                      </div>
                    </div>
                    {idx > 0 && (
                      <button
                        type="button"
                        onClick={() => deleteFavoriteList(fav.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-rose-300 hover:bg-rose-500/15 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Eliminar</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'playlists' && (
            <div className="space-y-3">
              <p className="text-xs text-slate-400">
                Activa o desactiva qué listas IPTV aparecen actualmente en la guía EPG de TV en Directo.
              </p>
              {iptvSources.length === 0 ? (
                <div className="p-8 rounded-xl bg-[#121620] text-center text-xs text-slate-400">
                  No hay listas IPTV configuradas todavía. Añade una desde Fuentes y Ajustes.
                </div>
              ) : (
                iptvSources.map((src) => {
                  const active = src.enabled && src.activeInGuide !== false;
                  return (
                    <div
                      key={src.id}
                      className="flex items-center justify-between gap-4 p-4 rounded-xl bg-[#121620] border border-white/[0.08]"
                    >
                      <div>
                        <div className="text-sm font-semibold text-white">{src.name}</div>
                        <div className="text-xs text-slate-400 mt-0.5">
                          {src.statusMessage || src.m3uUrl || src.xtreamServer || 'Lista local'}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleSourceActiveInGuide(src.id)}
                        className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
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
        <div className="px-6 py-3.5 border-t border-white/10 flex justify-end bg-[#121620]/60">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-xl bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 transition-colors cursor-pointer"
          >
            Guardar y volver a la guía
          </button>
        </div>
      </div>
    </div>
  );
};
