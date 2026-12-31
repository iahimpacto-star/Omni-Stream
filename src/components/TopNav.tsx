import React, { useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  Check,
  Film,
  Home,
  Radio,
  RefreshCw,
  Search,
  Settings,
  Tv,
  User,
} from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import { usePlatform } from '../context/PlatformContext';
import type { NavTab } from '../types/media';

interface TopNavProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  onOpenSearch: () => void;
  onOpenSources: () => void;
  onOpenTvLink?: () => void;
  onRequestPinUnlock?: (action: () => void, reason?: string) => void;
  scrolled: boolean;
}

const PRIMARY_NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'home', label: 'Inicio', icon: Home },
  { id: 'movies', label: 'Películas', icon: Film },
  { id: 'series', label: 'Series', icon: Tv },
  { id: 'live', label: 'TV en directo', icon: Radio },
  { id: 'mylist', label: 'Mi lista', icon: Bookmark },
];

export const TopNav: React.FC<TopNavProps> = ({
  activeTab,
  onSelectTab,
  onOpenSearch,
  onOpenSources,
  onRequestPinUnlock,
  scrolled,
}) => {
  const { state, activeProfile, switchProfile, isBackgroundSyncing } = useMediaStore();
  const { isTv, isMobile } = usePlatform();
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setProfileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const handleSelectProfile = (profileId: string) => {
    const target = state.profiles.find((p) => p.id === profileId);
    if (!target) return;
    if (activeProfile.isKids && !target.isKids && onRequestPinUnlock) {
      setProfileMenuOpen(false);
      onRequestPinUnlock(() => switchProfile(profileId), 'Salir del perfil infantil');
      return;
    }
    switchProfile(profileId);
    setProfileMenuOpen(false);
  };

  return (
    <header
      data-focus-row="topnav"
      className={`fixed top-0 inset-x-0 z-40 transition-all duration-300 ${
        scrolled
          ? 'bg-[#07080B]/92 backdrop-blur-xl border-b border-white/[0.07] py-2.5'
          : 'bg-gradient-to-b from-[#07080B]/95 via-[#07080B]/55 to-transparent py-3.5'
      }`}
      style={isMobile ? { paddingTop: 'max(0.65rem, env(safe-area-inset-top))' } : undefined}
    >
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 flex items-center justify-between gap-4">
        {/* Brand Wordmark */}
        <button
          type="button"
          data-focusable="true"
          onClick={() => onSelectTab('home')}
          className="font-display text-lg sm:text-xl font-bold tracking-tight text-white hover:text-slate-200 transition-colors whitespace-nowrap shrink-0 flex items-center gap-2.5 cursor-pointer"
          aria-label={`Ir al inicio de ${state.settings.appName}`}
        >
          <span className="w-7 h-7 rounded-lg bg-white text-[#07080B] flex items-center justify-center font-extrabold text-sm">
            {(state.settings.appName || 'O')[0].toUpperCase()}
          </span>
          <span>{state.settings.appName || 'OmniStream'}</span>
        </button>

        {/* Strict 7-destination Navigation: Inicio · Buscar · Películas · Series · TV en directo · Mi lista · Ajustes */}
        {!isMobile && (
          <nav
            aria-label="Navegación principal"
            className="hidden md:flex items-center gap-1 lg:gap-1.5"
          >
            <button
              type="button"
              data-focusable="true"
              onClick={() => onSelectTab('home')}
              aria-current={activeTab === 'home' ? 'page' : undefined}
              className={`relative px-3 py-2 font-medium transition-colors whitespace-nowrap shrink-0 rounded-lg cursor-pointer ${
                isTv ? 'text-base px-4 py-2.5' : 'text-sm'
              } ${
                activeTab === 'home'
                  ? 'text-white bg-white/[0.09]'
                  : 'text-slate-300 hover:text-white hover:bg-white/[0.05]'
              }`}
            >
              Inicio
              {activeTab === 'home' && (
                <span className="absolute bottom-0.5 inset-x-3 h-0.5 rounded-full bg-white" />
              )}
            </button>

            <button
              type="button"
              data-focusable="true"
              onClick={onOpenSearch}
              className={`relative px-3 py-2 font-medium transition-colors whitespace-nowrap shrink-0 rounded-lg cursor-pointer inline-flex items-center gap-1.5 text-slate-300 hover:text-white hover:bg-white/[0.05] ${
                isTv ? 'text-base px-4 py-2.5' : 'text-sm'
              }`}
            >
              <Search className="w-3.5 h-3.5" />
              <span>Buscar</span>
            </button>

            {PRIMARY_NAV_ITEMS.filter((i) => i.id !== 'home').map((item) => {
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-focusable="true"
                  onClick={() => onSelectTab(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`relative px-3 py-2 font-medium transition-colors whitespace-nowrap shrink-0 rounded-lg cursor-pointer ${
                    isTv ? 'text-base px-4 py-2.5' : 'text-sm'
                  } ${
                    isActive
                      ? item.id === 'live'
                        ? 'text-amber-300 bg-amber-500/12'
                        : 'text-white bg-white/[0.09]'
                      : 'text-slate-300 hover:text-white hover:bg-white/[0.05]'
                  }`}
                >
                  {item.label}
                  {isActive && (
                    <span
                      className={`absolute bottom-0.5 inset-x-3 h-0.5 rounded-full ${
                        item.id === 'live' ? 'bg-amber-400' : 'bg-white'
                      }`}
                    />
                  )}
                </button>
              );
            })}

            <button
              type="button"
              data-focusable="true"
              onClick={onOpenSources}
              className={`relative px-3 py-2 font-medium transition-colors whitespace-nowrap shrink-0 rounded-lg cursor-pointer inline-flex items-center gap-1.5 text-slate-300 hover:text-white hover:bg-white/[0.05] ${
                isTv ? 'text-base px-4 py-2.5' : 'text-sm'
              }`}
            >
              <Settings className="w-3.5 h-3.5" />
              <span>Ajustes</span>
            </button>
          </nav>
        )}

        {/* Right Utility Zone: Discreet background sync indicator + Profile + Mobile quick search */}
        <div className="flex items-center gap-2 shrink-0">
          {isBackgroundSyncing && (
            <span
              aria-live="polite"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.05] border border-white/[0.08] text-[11px] text-slate-300 whitespace-nowrap"
            >
              <RefreshCw className="w-3 h-3 animate-spin text-amber-400" />
              <span className="hidden sm:inline">Actualizando contenido…</span>
            </span>
          )}

          {isMobile && (
            <button
              type="button"
              onClick={onOpenSearch}
              aria-label="Buscar"
              className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-slate-200 hover:text-white hover:bg-white/10 cursor-pointer"
            >
              <Search className="w-5 h-5" />
            </button>
          )}

          <div className="relative" ref={menuRef}>
            <button
              type="button"
              data-focusable="true"
              onClick={() => setProfileMenuOpen((v) => !v)}
              aria-expanded={profileMenuOpen}
              aria-label={`Perfil activo: ${activeProfile.name}`}
              className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span
                className="w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold text-[#07080B]"
                style={{ backgroundColor: activeProfile.avatarColor }}
              >
                {activeProfile.name[0]?.toUpperCase() || <User className="w-3.5 h-3.5" />}
              </span>
              <span className="hidden lg:inline text-xs font-medium text-slate-200 max-w-[84px] truncate">
                {activeProfile.name}
              </span>
            </button>

            {profileMenuOpen && (
              <div className="absolute right-0 mt-2 w-56 rounded-xl bg-[#11131A]/95 backdrop-blur-xl border border-white/10 shadow-2xl p-1.5 z-50">
                <div className="px-2.5 py-1.5 text-[11px] font-medium text-slate-400">
                  Cambiar perfil
                </div>
                {state.profiles.map((profile) => {
                  const selected = profile.id === activeProfile.id;
                  return (
                    <button
                      key={profile.id}
                      type="button"
                      onClick={() => handleSelectProfile(profile.id)}
                      className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left text-sm transition-colors cursor-pointer ${
                        selected ? 'bg-white/10 text-white' : 'text-slate-300 hover:bg-white/[0.06] hover:text-white'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <span
                          className="w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold text-[#07080B] shrink-0"
                          style={{ backgroundColor: profile.avatarColor }}
                        >
                          {profile.name[0]?.toUpperCase()}
                        </span>
                        <span className="truncate">
                          {profile.name}
                          {profile.isKids && (
                            <span className="ml-1.5 text-[11px] text-amber-300">Infantil</span>
                          )}
                        </span>
                      </span>
                      {selected && <Check className="w-4 h-4 text-amber-400 shrink-0" />}
                    </button>
                  );
                })}
                <div className="my-1 border-t border-white/[0.08]" />
                <button
                  type="button"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    onOpenSources();
                  }}
                  className="w-full text-left px-2.5 py-2 rounded-lg text-xs text-slate-300 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
                >
                  Ajustes y proveedores
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
};
