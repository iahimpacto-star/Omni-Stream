import React, { useMemo, useState } from 'react';
import { Bookmark, Clock, FolderPlus, Play, Trash2 } from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import type { MediaItem, StreamSource } from '../types/media';
import { formatVideoSeconds } from '../utils/mediaParsers';
import { MediaArtwork } from './MediaArtwork';

interface MyListViewProps {
  onSelectMedia: (item: MediaItem) => void;
  onPlayMedia: (item: MediaItem, source?: StreamSource) => void;
}

export const MyListView: React.FC<MyListViewProps> = ({ onSelectMedia, onPlayMedia }) => {
  const {
    activeProfile,
    allMedia,
    toggleWatchlist,
    createCollection,
    deleteCollection,
    clearProgress,
  } = useMediaStore();

  const [newColName, setNewColName] = useState('');
  const [selectedTab, setSelectedTab] = useState<'watchlist' | 'collections' | 'history'>('watchlist');

  const watchlistItems = useMemo(
    () =>
      activeProfile.watchlistIds
        .map((id) => allMedia.find((m) => m.id === id))
        .filter((m): m is MediaItem => Boolean(m)),
    [activeProfile.watchlistIds, allMedia]
  );

  const historyItems = useMemo(
    () =>
      activeProfile.history
        .map((h) => ({
          entry: h,
          item: allMedia.find((m) => m.id === h.mediaId),
        }))
        .filter((row): row is { entry: (typeof activeProfile.history)[number]; item: MediaItem } => Boolean(row.item)),
    [activeProfile.history, allMedia]
  );

  const handleCreateCollection = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newColName.trim()) return;
    createCollection(newColName);
    setNewColName('');
  };

  return (
    <div className="max-w-[1680px] mx-auto px-4 sm:px-10 md:pl-[104px] md:pr-12 pt-24 md:pt-12 pb-24 space-y-8 bg-[#0D0D0D] min-h-screen">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl sm:text-4xl font-bold text-white tracking-[-0.02em]">
            Mi Lista y Colecciones
          </h1>
          <p className="text-sm text-[#B3B3B3] mt-1">
            Perfil {activeProfile.name} · {watchlistItems.length} guardados · {activeProfile.collections.length} colecciones
          </p>
        </div>

        <div className="flex items-center gap-1 bg-[#1A1A1A] p-1 rounded-full border border-white/[0.08] w-fit">
          <button
            type="button"
            onClick={() => setSelectedTab('watchlist')}
            className={`px-4 py-1.5 rounded-full text-xs font-semibold transition-colors cursor-pointer ${
              selectedTab === 'watchlist' ? 'bg-white text-[#0D0D0D]' : 'text-[#B3B3B3] hover:text-white'
            }`}
          >
            Mi Lista ({watchlistItems.length})
          </button>
          <button
            type="button"
            onClick={() => setSelectedTab('collections')}
            className={`px-4 py-1.5 rounded-full text-xs font-semibold transition-colors cursor-pointer ${
              selectedTab === 'collections' ? 'bg-white text-[#0D0D0D]' : 'text-[#B3B3B3] hover:text-white'
            }`}
          >
            Colecciones ({activeProfile.collections.length})
          </button>
          <button
            type="button"
            onClick={() => setSelectedTab('history')}
            className={`px-4 py-1.5 rounded-full text-xs font-semibold transition-colors cursor-pointer ${
              selectedTab === 'history' ? 'bg-white text-[#0D0D0D]' : 'text-[#B3B3B3] hover:text-white'
            }`}
          >
            Historial ({historyItems.length})
          </button>
        </div>
      </div>

      {selectedTab === 'watchlist' && (
        <>
          {watchlistItems.length === 0 ? (
            <div className="rounded-[20px] bg-[#1A1A1A] border border-white/[0.08] p-12 text-center">
              <Bookmark className="w-8 h-8 text-[#808080] mx-auto mb-3" />
              <h2 className="text-lg font-semibold text-white mb-1">Tu lista está vacía</h2>
              <p className="text-sm text-[#B3B3B3]">
                Pulsa "+ Mi Lista" en cualquier película o serie para guardarla aquí.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
              {watchlistItems.map((item) => (
                <div key={item.id} className="group">
                  <div className="relative aspect-[2/3] rounded-[12px] overflow-hidden bg-[#242424] border-2 border-transparent group-hover:border-white transition-all duration-[220ms] ease-[cubic-bezier(0.2,0,0,1)] group-hover:scale-[1.03]">
                    <button
                      type="button"
                      data-focusable="true"
                      onClick={() => onSelectMedia(item)}
                      className="w-full h-full block cursor-pointer"
                    >
                      <MediaArtwork
                        src={item.poster}
                        alt={item.title}
                        title={item.title}
                        palette={item.artworkPalette}
                        variant="poster"
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleWatchlist(item.id)}
                      aria-label={`Quitar ${item.title} de Mi Lista`}
                      className="absolute top-2.5 right-2.5 w-8 h-8 rounded-full bg-[#0D0D0D]/80 hover:bg-rose-600 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 focus:opacity-100 transition-all cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => onSelectMedia(item)}
                    className="mt-2 text-left w-full cursor-pointer"
                  >
                    <div className="text-[13px] font-medium text-white truncate">{item.title}</div>
                    <div className="text-[11px] text-[#808080] tabular-nums mt-0.5">
                      {item.year} · <span className="text-[#FFD700]">★ {item.rating.toFixed(1)}</span>
                    </div>
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {selectedTab === 'collections' && (
        <div className="space-y-6">
          <form
            onSubmit={handleCreateCollection}
            className="flex flex-col sm:flex-row gap-3 p-4 rounded-[16px] bg-[#1A1A1A] border border-white/[0.08]"
          >
            <input
              type="text"
              value={newColName}
              onChange={(e) => setNewColName(e.target.value)}
              placeholder="Nombre de la nueva colección (ej. Cine de los Viernes)..."
              aria-label="Nombre de la nueva colección"
              className="flex-1 bg-[#0D0D0D] border border-white/[0.12] rounded-[12px] px-3.5 py-2.5 text-sm text-white placeholder:text-[#808080]"
            />
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-[12px] bg-white text-[#0D0D0D] text-xs font-semibold hover:bg-white/90 transition-colors cursor-pointer"
            >
              <FolderPlus className="w-4 h-4" />
              <span>Crear colección</span>
            </button>
          </form>

          <div className="space-y-5">
            {activeProfile.collections.map((col) => {
              const items = col.mediaIds
                .map((id) => allMedia.find((m) => m.id === id))
                .filter((m): m is MediaItem => Boolean(m));
              return (
                <div key={col.id} className="p-5 rounded-[20px] bg-[#1A1A1A] border border-white/[0.08]">
                  <div className="flex items-center justify-between gap-3 mb-4">
                    <div>
                      <h2 className="text-lg font-semibold text-white">{col.name}</h2>
                      <p className="text-xs text-[#808080]">{items.length} títulos</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => deleteCollection(col.id)}
                      aria-label={`Eliminar colección ${col.name}`}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs text-[#B3B3B3] hover:text-rose-400 hover:bg-white/[0.06] transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Eliminar</span>
                    </button>
                  </div>
                  {items.length === 0 ? (
                    <p className="text-xs text-[#808080]">
                      Abre la ficha de cualquier película o serie y pulsa "Colecciones" para añadir títulos aquí.
                    </p>
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-4">
                      {items.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          data-focusable="true"
                          onClick={() => onSelectMedia(item)}
                          className="text-left group cursor-pointer"
                        >
                          <div className="aspect-[2/3] rounded-[12px] overflow-hidden bg-[#242424] border-2 border-transparent group-hover:border-white transition-colors">
                            <MediaArtwork
                              src={item.poster}
                              alt={item.title}
                              title={item.title}
                              palette={item.artworkPalette}
                              variant="poster"
                            />
                          </div>
                          <div className="mt-1.5 text-xs font-medium text-[#E6E6E6] group-hover:text-white truncate">
                            {item.title}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {selectedTab === 'history' && (
        <div className="space-y-3">
          {historyItems.length === 0 ? (
            <div className="rounded-[20px] bg-[#1A1A1A] border border-white/[0.08] p-12 text-center">
              <Clock className="w-8 h-8 text-[#808080] mx-auto mb-3" />
              <h2 className="text-lg font-semibold text-white mb-1">Sin historial reciente</h2>
              <p className="text-sm text-[#B3B3B3]">Los títulos que reproduzcas aparecerán aquí.</p>
            </div>
          ) : (
            historyItems.map(({ entry, item }) => {
              const prog = activeProfile.progress[item.id];
              return (
                <div
                  key={`${entry.mediaId}-${entry.episodeId || 'main'}-${entry.watchedAt}`}
                  className="flex items-center justify-between gap-4 p-3.5 rounded-[14px] bg-[#1A1A1A] border border-white/[0.08] hover:border-white/25 transition-colors"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-24 aspect-video rounded-[10px] overflow-hidden bg-[#242424] shrink-0">
                      <MediaArtwork
                        src={item.backdrop || item.poster}
                        alt={item.title}
                        title={item.title}
                        palette={item.artworkPalette}
                        variant="thumb"
                        showTitleOnFallback={false}
                      />
                    </div>
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => onSelectMedia(item)}
                        className="text-sm font-semibold text-white hover:underline truncate block cursor-pointer"
                      >
                        {item.title}
                      </button>
                      <div className="text-xs text-[#808080] mt-0.5 font-mono tabular-nums">
                        {prog && !prog.completed
                          ? `Progreso: ${formatVideoSeconds(prog.currentTimeSec)} / ${formatVideoSeconds(prog.durationSec)}`
                          : 'Reproducido'}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onPlayMedia(item, item.sources[0])}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white text-[#0D0D0D] text-xs font-semibold hover:bg-white/90 cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                      <span>Ver</span>
                    </button>
                    {prog && (
                      <button
                        type="button"
                        onClick={() => clearProgress(item.id)}
                        className="px-3 py-1.5 rounded-full text-xs text-[#B3B3B3] hover:text-white hover:bg-[#303030] cursor-pointer"
                      >
                        Reiniciar
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};
