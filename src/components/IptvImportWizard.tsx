import React, { useMemo, useState } from 'react';
import { Check, Filter, Globe, Radio, Search, Sparkles, X } from 'lucide-react';
import type { EpgProgram, LiveChannel, MediaItem, SourceConfig } from '../types/media';
import { detectIptvGroupsSummary } from '../utils/mediaParsers';

export interface PendingIptvImport {
  source: SourceConfig;
  channels: LiveChannel[];
  media: MediaItem[];
  epg: EpgProgram[];
  statusMessage: string;
}

interface IptvImportWizardProps {
  pending: PendingIptvImport;
  onConfirm: (selectedGroups: string[], hiddenGroups: string[]) => void;
  onCancel: () => void;
}

export const IptvImportWizard: React.FC<IptvImportWizardProps> = ({
  pending,
  onConfirm,
  onCancel,
}) => {
  const groups = useMemo(() => detectIptvGroupsSummary(pending.channels), [pending.channels]);

  const regions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const g of groups) {
      counts.set(g.regionTag, (counts.get(g.regionTag) || 0) + g.channelCount);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [groups]);

  // Default selection: if multiple regions exist and 'ES' or 'LATAM' is present, pre-select ES/LATAM/General, otherwise all
  const [selectedGroups, setSelectedGroups] = useState<Set<string>>(() => {
    if (regions.length > 2) {
      const preferred = groups.filter(
        (g) => g.regionTag === 'ES' || g.regionTag === 'LATAM' || g.regionTag === 'General'
      );
      if (preferred.length > 0 && preferred.length < groups.length) {
        return new Set(preferred.map((g) => g.name));
      }
    }
    return new Set(groups.map((g) => g.name));
  });

  const [activeRegion, setActiveRegion] = useState<string>('ALL');
  const [query, setQuery] = useState('');

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    return groups.filter((g) => {
      if (activeRegion !== 'ALL' && g.regionTag !== activeRegion) return false;
      if (q && !g.name.toLowerCase().includes(q) && !g.regionTag.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [groups, activeRegion, query]);

  const selectedChannelCount = useMemo(
    () =>
      groups.reduce((acc, g) => (selectedGroups.has(g.name) ? acc + g.channelCount : acc), 0),
    [groups, selectedGroups]
  );

  const moviesCount = useMemo(
    () => pending.media.filter((m) => m.kind === 'movie').length,
    [pending.media]
  );
  const seriesCount = useMemo(
    () => pending.media.filter((m) => m.kind === 'series').length,
    [pending.media]
  );

  const toggleGroup = (name: string) => {
    setSelectedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const selectOnlyRegion = (region: string) => {
    setActiveRegion(region);
    if (region === 'ALL') return;
    const matching = groups.filter((g) => g.regionTag === region).map((g) => g.name);
    setSelectedGroups(new Set(matching));
  };

  const selectAllFiltered = () => {
    setSelectedGroups((prev) => {
      const next = new Set(prev);
      filteredGroups.forEach((g) => next.add(g.name));
      return next;
    });
  };

  const clearAllFiltered = () => {
    setSelectedGroups((prev) => {
      const next = new Set(prev);
      filteredGroups.forEach((g) => next.delete(g.name));
      return next;
    });
  };

  const handleApply = () => {
    const visible = groups.filter((g) => selectedGroups.has(g.name)).map((g) => g.name);
    const hidden = groups.filter((g) => !selectedGroups.has(g.name)).map((g) => g.name);
    onConfirm(visible, hidden);
  };

  return (
    <div
      data-testid="iptv-import-wizard"
      className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-6 bg-black/85 backdrop-blur-md"
    >
      <div className="w-full max-w-2xl bg-[#0E121B] border border-white/15 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/10 flex items-start justify-between gap-4 bg-[#121620]">
          <div>
            <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-sky-300 uppercase tracking-wider mb-1">
              <Sparkles className="w-3.5 h-3.5" />
              <span>Asistente rápido IPTV</span>
            </div>
            <h3 className="font-display text-lg font-bold text-white">
              Elige tus grupos o idiomas y ocultamos el resto automáticamente
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              {pending.source.name}: {pending.channels.length} canales detectados
              {moviesCount > 0 ? ` · ${moviesCount} películas VOD` : ''}
              {seriesCount > 0 ? ` · ${seriesCount} series VOD` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Cancelar asistente de importación IPTV"
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Region Quick-Filter Bar */}
        <div className="px-6 py-3.5 border-b border-white/[0.08] space-y-3 bg-[#0B0F17]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-[11px] text-slate-400 mr-1">
              <Globe className="w-3.5 h-3.5" />
              <span>Idioma / País:</span>
            </span>
            <button
              type="button"
              onClick={() => setActiveRegion('ALL')}
              className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                activeRegion === 'ALL'
                  ? 'bg-white text-[#090B10]'
                  : 'bg-white/[0.06] text-slate-300 hover:bg-white/[0.12]'
              }`}
            >
              Todos ({groups.length})
            </button>
            {regions.map(([region, chCount]) => (
              <button
                key={region}
                type="button"
                onClick={() => selectOnlyRegion(region)}
                title={`Seleccionar solo grupos de ${region}`}
                className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                  activeRegion === region
                    ? 'bg-sky-400 text-[#090B10]'
                    : 'bg-white/[0.06] text-slate-300 hover:bg-white/[0.12]'
                }`}
              >
                {region} <span className="opacity-70 font-mono">({chCount})</span>
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative flex-1 min-w-[180px]">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filtrar grupos detectados..."
                aria-label="Filtrar grupos IPTV"
                className="w-full bg-[#121620] border border-white/10 rounded-lg pl-8 pr-3 py-1.5 text-xs text-white placeholder:text-slate-500"
              />
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={selectAllFiltered}
                className="px-2.5 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] text-xs text-slate-200 cursor-pointer"
              >
                Seleccionar todos
              </button>
              <button
                type="button"
                onClick={clearAllFiltered}
                className="px-2.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.12] text-xs text-slate-400 hover:text-white cursor-pointer"
              >
                Ninguno
              </button>
            </div>
          </div>
        </div>

        {/* Detected Groups Checklist */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {filteredGroups.map((group) => {
              const checked = selectedGroups.has(group.name);
              return (
                <button
                  key={group.name}
                  type="button"
                  onClick={() => toggleGroup(group.name)}
                  data-testid={`wizard-group-${group.name}`}
                  className={`flex items-center justify-between gap-3 p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                    checked
                      ? 'bg-sky-500/15 border-sky-400/40 text-white'
                      : 'bg-[#121620] border-white/[0.07] text-slate-400 hover:border-white/20 hover:text-slate-200'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                        checked
                          ? 'bg-sky-400 border-sky-400 text-[#090B10]'
                          : 'border-white/25 bg-black/30'
                      }`}
                    >
                      {checked && <Check className="w-3 h-3 stroke-[3]" />}
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold truncate">{group.name}</div>
                      <div className="text-[10px] text-slate-400 flex items-center gap-1.5 mt-0.5">
                        <span className="font-mono text-sky-300/90">{group.regionTag}</span>
                        <span>·</span>
                        <span className="font-mono">{group.channelCount} canales</span>
                      </div>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
          {filteredGroups.length === 0 && (
            <div className="text-center py-8 text-xs text-slate-400">
              No hay grupos que coincidan con ese filtro.
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-6 py-4 border-t border-white/10 bg-[#121620] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-slate-300">
            <Radio className="w-4 h-4 text-sky-400 shrink-0" />
            <span>
              <strong className="text-white font-mono">{selectedGroups.size}</strong> de {groups.length} grupos activos (
              <strong className="text-white font-mono">{selectedChannelCount}</strong> canales visibles)
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="px-3.5 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-xs font-medium text-slate-300 cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={handleApply}
              disabled={selectedGroups.size === 0}
              data-testid="wizard-confirm-btn"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 disabled:opacity-40 cursor-pointer"
            >
              <Filter className="w-3.5 h-3.5" />
              <span>Aplicar y cargar guía</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
