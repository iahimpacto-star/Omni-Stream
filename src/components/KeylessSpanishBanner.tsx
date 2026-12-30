import React, { useState } from 'react';
import { Globe, X } from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';

const DISMISS_SESSION_KEY = 'omnistream_keyless_es_banner_dismissed';

interface KeylessSpanishBannerProps {
  onOpenTmdbSettings: () => void;
  className?: string;
}

/**
 * Compact, dismissible banner shown at the top of catalog views when no TMDB key
 * is configured (neither in Settings nor via VITE_TMDB_API_KEY), offering a 1-click jump
 * straight to the TMDB API key field in Settings.
 */
export const KeylessSpanishBanner: React.FC<KeylessSpanishBannerProps> = ({
  onOpenTmdbSettings,
  className = '',
}) => {
  const { hasTmdbKey } = useMediaStore();
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return typeof sessionStorage !== 'undefined' && sessionStorage.getItem(DISMISS_SESSION_KEY) === '1';
    } catch {
      return false;
    }
  });

  if (hasTmdbKey || dismissed) return null;

  const handleDismiss = () => {
    setDismissed(true);
    try {
      sessionStorage.setItem(DISMISS_SESSION_KEY, '1');
    } catch {
      // ignore
    }
  };

  return (
    <div
      role="status"
      data-testid="keyless-spanish-banner"
      className={`rounded-xl bg-[#121620]/95 backdrop-blur-xl border border-sky-400/25 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 ${className}`}
    >
      <div className="flex items-start sm:items-center gap-2.5 min-w-0">
        <Globe className="w-4 h-4 text-sky-400 shrink-0 mt-0.5 sm:mt-0" />
        <p className="text-xs text-slate-200 leading-relaxed">
          Estás viendo el catálogo de respaldo (solo disponible en inglés). Añade tu clave gratuita de TMDB en Ajustes
          para tener títulos, sinopsis, episodios y carátulas 100% en castellano.
        </p>
      </div>

      <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
        <button
          type="button"
          data-testid="keyless-banner-cta"
          onClick={onOpenTmdbSettings}
          className="px-3 py-1.5 rounded-lg bg-white text-[#090B10] hover:bg-slate-200 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
        >
          Añadir clave TMDB
        </button>
        <button
          type="button"
          onClick={handleDismiss}
          aria-label="Ocultar aviso de catálogo en inglés"
          className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
