import React, { useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  CalendarClock,
  Check,
  Film,
  Home,
  Radio,
  Search,
  SlidersHorizontal,
  Tv,
  User,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useMediaStore } from '../context/MediaStore';
import { usePlatform } from '../context/PlatformContext';
import type { NavTab } from '../types/media';
import { PWAInstallButton } from './PWAInstallPrompt';

interface TopNavProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  onOpenSearch: () => void;
  onOpenSources: () => void;
  onOpenTvLink?: () => void;
  onRequestPinUnlock?: (action: () => void, reason?: string) => void;
  scrolled: boolean;
}

const NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'home', label: 'Inicio', icon: Home },
  { id: 'movies', label: 'Películas', icon: Film },
  { id: 'series', label: 'Series', icon: Tv },
  { id: 'upcoming', label: 'Próximos estrenos', icon: CalendarClock },
  { id: 'live', label: 'TV en Directo', icon: Radio },
  { id: 'mylist', label: 'Mi Lista', icon: Bookmark },
];

export const TopNav: React.FC<TopNavProps> = ({
  activeTab,
  onSelectTab,
  onOpenSearch,
  onOpenSources,
  onOpenTvLink,
  onRequestPinUnlock,
  scrolled,
}) => {
  const { state, activeProfile, switchProfile } = useMediaStore();
  const { user } = useAuth();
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
    // Leaving Kids profile requires PIN if enabled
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
          ? 'bg-[#090B10]/85 backdrop-blur-xl border-b border-white/[0.08] py-3'
          : 'bg-gradient-to-b from-[#090B10]/90 via-[#090B10]/45 to-transparent py-4'
      }`}
      style={isMobile ? { paddingTop: 'max(0.75rem, env(safe-area-inset-top))' } : undefined}
    >
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 flex items-center justify-between gap-4 lg:gap-6">
        {/* Zone 1: Brand Wordmark */}
        <button
          type="button"
          data-focusable="true"
          onClick={() => onSelectTab('home')}
          className="font-display text-lg sm:text-xl font-bold tracking-tight text-white hover:text-slate-200 transition-colors whitespace-nowrap shrink-0 flex items-center gap-2.5 cursor-pointer"
          aria-label={`Ir al inicio de ${state.settings.appName}`}
        >
          <span className="w-7 h-7 rounded-lg bg-white text-[#090B10] flex items-center justify-center font-extrabold text-sm">
            {(state.settings.appName || 'O')[0].toUpperCase()}
          </span>
          <span>{state.settings.appName || 'OmniStream'}</span>
        </button>

        {/* Zone 2: Primary Google TV / Desktop Navigation Links */}
        {!isMobile && (
          <nav
            aria-label="Navegación principal"
            className="hidden md:flex items-center gap-1 lg:gap-1.5"
          >
            {NAV_ITEMS.map((item) => {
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
                      ? 'text-white bg-white/[0.09]'
                      : 'text-slate-300 hover:text-white hover:bg-white/[0.04]'
                  }`}
                >
                  {item.label}
                  {isActive && (
                    <span className="absolute bottom-0.5 inset-x-3 h-0.5 rounded-full bg-white" />
                  )}
                </button>
              );
            })}
          </nav>
        )}

        {/* Zone 3: Search, PWA Install, TV Link, Profile Switcher, Sources/Settings */}
        <div className="flex items-center gap-2 shrink-0">
          {!isTv && <PWAInstallButton />}

          {user && !isTv && onOpenTvLink && (
            <button
              type="button"
              onClick={onOpenTvLink}
              aria-label="Vincular Google TV"
              title="Vincular Google TV con código QR o 6 dígitos"
              className="hidden lg:inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium text-sky-200 bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/25 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Tv className="w-3.5 h-3.5" />
              <span>Vincular TV</span>
            </button>
          )}

          <button
            type="button"
            data-focusable="true"
            onClick={onOpenSearch}
            aria-label="Buscar contenido (Ctrl+K)"
            className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-slate-300 hover:text-white bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Search className="w-4 h-4" />
            <span className="hidden xl:inline text-xs text-slate-400">Buscar</span>
            {!isTv && !isMobile && (
              <kbd className="hidden xl:inline font-mono text-[11px] text-slate-400 bg-black/40 px-1.5 py-0.5 rounded">
                Ctrl+K
              </kbd>
            )}
          </button>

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
                className="w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold text-[#090B10]"
                style={{ backgroundColor: activeProfile.avatarColor }}
              >
                {activeProfile.name[0]?.toUpperCase() || <User className="w-3.5 h-3.5" />}
              </span>
              <span className="hidden sm:inline text-xs font-medium text-slate-200 max-w-[80px] truncate">
                {activeProfile.name}
              </span>
            </button>

            {profileMenuOpen && (
              <div className="absolute right-0 mt-2 w-56 rounded-xl bg-[#121620]/95 backdrop-blur-xl border border-white/10 shadow-2xl p-1.5 z-50">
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
                          className="w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold text-[#090B10] shrink-0"
                          style={{ backgroundColor: profile.avatarColor }}
                        >
                          {profile.name[0]?.toUpperCase()}
                        </span>
                        <span className="truncate">
                          {profile.name}
                          {profile.isKids && (
                            <span className="ml-1.5 text-[11px] text-amber-300">Familiar</span>
                          )}
                        </span>
                      </span>
                      {selected && <Check className="w-4 h-4 text-sky-400 shrink-0" />}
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
                  Gestionar perfiles y ajustes
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            data-focusable="true"
            onClick={onOpenSources}
            aria-label="Fuentes y Ajustes"
            className="flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-semibold text-[#090B10] bg-white hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Fuentes</span>
          </button>
        </div>
      </div>
    </header>
  );
};
