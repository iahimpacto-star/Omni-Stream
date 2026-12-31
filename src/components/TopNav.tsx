import React, { useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  Check,
  Download,
  Film,
  Globe,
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
  onOpenDownloadApp?: () => void;
  onOpenWebPortal?: () => void;
  onRequestPinUnlock?: (action: () => void, reason?: string) => void;
  scrolled: boolean;
}

interface SidebarDestination {
  id: 'home' | 'search' | 'movies' | 'series' | 'live' | 'mylist' | 'settings';
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

// Strict 7-destination NuvioTV Modern sidebar navigation:
// Inicio · Buscar · Películas · Series · TV en directo · Mi lista · Ajustes
const SIDEBAR_DESTINATIONS: SidebarDestination[] = [
  { id: 'home', label: 'Inicio', icon: Home },
  { id: 'search', label: 'Buscar', icon: Search },
  { id: 'movies', label: 'Películas', icon: Film },
  { id: 'series', label: 'Series', icon: Tv },
  { id: 'live', label: 'TV en directo', icon: Radio },
  { id: 'mylist', label: 'Mi lista', icon: Bookmark },
  { id: 'settings', label: 'Ajustes', icon: Settings },
];

export const TopNav: React.FC<TopNavProps> = ({
  activeTab,
  onSelectTab,
  onOpenSearch,
  onOpenSources,
  onOpenDownloadApp,
  onOpenWebPortal,
  onRequestPinUnlock,
  scrolled,
}) => {
  const { state, activeProfile, switchProfile, isBackgroundSyncing } = useMediaStore();
  const { isTv, isMobile } = usePlatform();
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [sidebarExpanded, setSidebarExpanded] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const mobileMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      const inDesktopMenu = menuRef.current?.contains(target);
      const inMobileMenu = mobileMenuRef.current?.contains(target);
      if (!inDesktopMenu && !inMobileMenu) {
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

  const handleDestinationClick = (id: SidebarDestination['id']) => {
    if (id === 'search') {
      onOpenSearch();
      return;
    }
    if (id === 'settings') {
      onOpenSources();
      return;
    }
    onSelectTab(id);
  };

  const renderProfileDropdown = (placement: 'sidebar' | 'mobile') => {
    if (!profileMenuOpen) return null;
    return (
      <div
        className={`w-60 rounded-[20px] bg-[#161616]/96 backdrop-blur-2xl border border-white/[0.12] shadow-[0_20px_56px_rgba(0,0,0,0.8)] p-2 z-50 ${
          placement === 'sidebar' ? 'absolute left-full bottom-0 ml-3' : 'absolute right-0 mt-2'
        }`}
      >
        <div className="px-3 py-1.5 text-[11px] font-medium text-[#808080] tracking-wide uppercase">
          Cambiar perfil
        </div>
        {state.profiles.map((profile) => {
          const selected = profile.id === activeProfile.id;
          return (
            <button
              key={profile.id}
              type="button"
              onClick={() => handleSelectProfile(profile.id)}
              className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-[12px] text-left text-sm transition-colors cursor-pointer ${
                selected
                  ? 'bg-[#303030] text-white font-semibold'
                  : 'text-[#B3B3B3] hover:bg-white/[0.06] hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <span
                  className="w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold text-[#0D0D0D] shrink-0"
                  style={{ backgroundColor: profile.avatarColor }}
                >
                  {profile.name[0]?.toUpperCase()}
                </span>
                <span className="truncate">
                  {profile.name}
                  {profile.isKids && (
                    <span className="ml-1.5 text-[11px] text-[#B3B3B3]">Infantil</span>
                  )}
                </span>
              </span>
              {selected && <Check className="w-4 h-4 text-white shrink-0" />}
            </button>
          );
        })}

        <div className="my-1.5 border-t border-white/[0.08]" />

        <button
          type="button"
          onClick={() => {
            setProfileMenuOpen(false);
            onOpenSources();
          }}
          className="w-full text-left px-3 py-2 rounded-[12px] text-xs font-medium text-[#B3B3B3] hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
        >
          Ajustes y proveedores
        </button>

        {onOpenDownloadApp && (
          <button
            type="button"
            data-testid="topnav-download-apk-btn"
            onClick={() => {
              setProfileMenuOpen(false);
              onOpenDownloadApp();
            }}
            className="w-full flex items-center gap-2 text-left px-3 py-2 rounded-[12px] text-xs font-semibold text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span>Descargar App Android (.apk)</span>
          </button>
        )}

        {onOpenWebPortal && (
          <button
            type="button"
            onClick={() => {
              setProfileMenuOpen(false);
              onOpenWebPortal();
            }}
            className="w-full flex items-center gap-2 text-left px-3 py-2 rounded-[12px] text-xs text-[#808080] hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
          >
            <Globe className="w-3.5 h-3.5 shrink-0" />
            <span>Página web de descarga</span>
          </button>
        )}
      </div>
    );
  };

  return (
    <>
      {/* ====================================================================
          NuvioTV Modern Floating Left Pill Sidebar (Desktop & Android TV)
          Exact NuvioRadii.sidebar = 30px, collapsed 64px -> expanded 224px
          ==================================================================== */}
      {!isMobile && (
        <aside
          data-testid="nuvio-tv-sidebar"
          data-focus-row="topnav"
          aria-label="Navegación principal"
          onMouseEnter={() => setSidebarExpanded(true)}
          onMouseLeave={() => {
            if (!profileMenuOpen) setSidebarExpanded(false);
          }}
          onFocus={() => setSidebarExpanded(true)}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node) && !profileMenuOpen) {
              setSidebarExpanded(false);
            }
          }}
          className={`hidden md:flex fixed left-3.5 top-1/2 -translate-y-1/2 z-40 flex-col justify-between py-3 px-2.5 rounded-[30px] bg-[#141414]/92 backdrop-blur-2xl border border-white/[0.09] shadow-[0_24px_64px_rgba(0,0,0,0.72)] transition-[width] duration-[220ms] ease-[cubic-bezier(0.2,0,0,1)] ${
            sidebarExpanded ? 'w-[224px]' : 'w-[64px]'
          }`}
        >
          {/* OmniStream Brand Identity Mark (preserves own brand name & icon) */}
          <div className="mb-3">
            <button
              type="button"
              data-focusable="true"
              onClick={() => onSelectTab('home')}
              aria-label={`Ir al inicio de ${state.settings.appName || 'OmniStream'}`}
              className="w-full h-11 flex items-center gap-3 px-1.5 rounded-full text-white hover:bg-white/[0.06] transition-colors cursor-pointer overflow-hidden"
            >
              <span className="w-8 h-8 rounded-full bg-white text-[#0D0D0D] flex items-center justify-center font-extrabold text-sm shrink-0">
                {(state.settings.appName || 'O')[0].toUpperCase()}
              </span>
              <span
                className={`font-semibold text-[15px] tracking-tight whitespace-nowrap transition-opacity duration-150 ${
                  sidebarExpanded ? 'opacity-100' : 'opacity-0 pointer-events-none'
                }`}
              >
                {state.settings.appName || 'OmniStream'}
              </span>
            </button>
          </div>

          {/* 7 Exact Navigation Destinations */}
          <nav className="flex flex-col gap-1.5">
            {SIDEBAR_DESTINATIONS.map((item) => {
              const Icon = item.icon;
              const isActive =
                item.id !== 'search' && item.id !== 'settings' && activeTab === item.id;
              const isLiveActive = item.id === 'live' && isActive;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-focusable="true"
                  onClick={() => handleDestinationClick(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                  title={!sidebarExpanded ? item.label : undefined}
                  className={`group/nav relative h-11 flex items-center gap-3 px-2.5 rounded-full font-medium transition-all duration-[180ms] ease-[cubic-bezier(0.2,0,0,1)] cursor-pointer overflow-hidden ${
                    isTv ? 'text-[15px]' : 'text-[14px]'
                  } ${
                    isLiveActive
                      ? 'bg-[#E5A00D] text-[#0D0D0D] font-semibold'
                      : isActive
                      ? 'bg-white text-[#0D0D0D] font-semibold shadow-sm'
                      : 'text-[#B3B3B3] hover:text-white hover:bg-[#303030]/80'
                  }`}
                >
                  <Icon
                    className={`w-[20px] h-[20px] shrink-0 transition-colors ${
                      isLiveActive || isActive
                        ? 'text-[#0D0D0D]'
                        : 'text-[#B3B3B3] group-hover/nav:text-white'
                    }`}
                  />
                  <span
                    className={`whitespace-nowrap truncate transition-opacity duration-150 ${
                      sidebarExpanded ? 'opacity-100' : 'opacity-0 pointer-events-none'
                    }`}
                  >
                    {item.label}
                  </span>
                </button>
              );
            })}
          </nav>

          {/* Bottom Profile + Discreet Sync Status */}
          <div className="mt-4 pt-3 border-t border-white/[0.08] space-y-2">
            {isBackgroundSyncing && (
              <div
                aria-live="polite"
                title="Actualizando contenido…"
                className="h-9 flex items-center gap-2.5 px-2.5 rounded-full bg-white/[0.05] text-[#B3B3B3] overflow-hidden"
              >
                <RefreshCw className="w-4 h-4 animate-spin text-white shrink-0" />
                <span
                  className={`text-[11px] font-medium whitespace-nowrap truncate transition-opacity duration-150 ${
                    sidebarExpanded ? 'opacity-100' : 'opacity-0 pointer-events-none'
                  }`}
                >
                  Actualizando…
                </span>
              </div>
            )}

            <div className="relative" ref={menuRef}>
              <button
                type="button"
                data-focusable="true"
                onClick={() => setProfileMenuOpen((v) => !v)}
                aria-expanded={profileMenuOpen}
                aria-label={`Perfil activo: ${activeProfile.name}`}
                className="w-full h-11 flex items-center gap-3 px-2 rounded-full hover:bg-[#303030]/80 transition-colors cursor-pointer overflow-hidden"
              >
                <span
                  className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold text-[#0D0D0D] shrink-0"
                  style={{ backgroundColor: activeProfile.avatarColor }}
                >
                  {activeProfile.name[0]?.toUpperCase() || <User className="w-3.5 h-3.5" />}
                </span>
                <span
                  className={`text-xs font-medium text-white truncate whitespace-nowrap transition-opacity duration-150 ${
                    sidebarExpanded ? 'opacity-100' : 'opacity-0 pointer-events-none'
                  }`}
                >
                  {activeProfile.name}
                </span>
              </button>
              {renderProfileDropdown('sidebar')}
            </div>
          </div>
        </aside>
      )}

      {/* ====================================================================
          NuvioMobile Minimal Top Header (Mobile & Narrow Viewports < md)
          ==================================================================== */}
      <header
        className={`${isMobile ? 'flex' : 'flex md:hidden'} fixed top-0 inset-x-0 z-40 transition-all duration-[220ms] ${
          scrolled
            ? 'bg-[#0D0D0D]/92 backdrop-blur-xl border-b border-white/[0.08] py-2.5'
            : 'bg-gradient-to-b from-[#0D0D0D]/90 via-[#0D0D0D]/45 to-transparent py-3'
        }`}
        style={{ paddingTop: 'max(0.65rem, env(safe-area-inset-top))' }}
      >
        <div className="w-full px-4 flex items-center justify-between gap-3">
          {/* OmniStream Brand Mark */}
          <button
            type="button"
            onClick={() => onSelectTab('home')}
            className="flex items-center gap-2 text-white font-bold text-[17px] tracking-tight whitespace-nowrap shrink-0 cursor-pointer"
            aria-label={`Ir al inicio de ${state.settings.appName || 'OmniStream'}`}
          >
            <span className="w-7 h-7 rounded-full bg-white text-[#0D0D0D] flex items-center justify-center font-extrabold text-xs">
              {(state.settings.appName || 'O')[0].toUpperCase()}
            </span>
            <span>{state.settings.appName || 'OmniStream'}</span>
          </button>

          {/* Compact NuvioMobile Filter Pills for Películas / Series */}
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            <button
              type="button"
              onClick={() => onSelectTab('movies')}
              className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                activeTab === 'movies'
                  ? 'bg-white text-[#0D0D0D] font-semibold'
                  : 'bg-[#1A1A1A]/85 text-[#B3B3B3] border border-white/[0.08]'
              }`}
            >
              Películas
            </button>
            <button
              type="button"
              onClick={() => onSelectTab('series')}
              className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                activeTab === 'series'
                  ? 'bg-white text-[#0D0D0D] font-semibold'
                  : 'bg-[#1A1A1A]/85 text-[#B3B3B3] border border-white/[0.08]'
              }`}
            >
              Series
            </button>
          </div>

          {/* Right Quick Actions: Sync + Profile */}
          <div className="flex items-center gap-1.5 shrink-0">
            {isBackgroundSyncing && (
              <span
                aria-live="polite"
                className="w-8 h-8 rounded-full bg-[#1A1A1A]/85 border border-white/[0.08] flex items-center justify-center"
              >
                <RefreshCw className="w-3.5 h-3.5 animate-spin text-white" />
              </span>
            )}

            <div className="relative" ref={mobileMenuRef}>
              <button
                type="button"
                onClick={() => setProfileMenuOpen((v) => !v)}
                aria-expanded={profileMenuOpen}
                aria-label={`Perfil activo: ${activeProfile.name}`}
                className="w-9 h-9 rounded-full bg-[#1A1A1A]/90 border border-white/[0.12] flex items-center justify-center cursor-pointer"
              >
                <span
                  className="w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold text-[#0D0D0D]"
                  style={{ backgroundColor: activeProfile.avatarColor }}
                >
                  {activeProfile.name[0]?.toUpperCase() || <User className="w-3.5 h-3.5" />}
                </span>
              </button>
              {renderProfileDropdown('mobile')}
            </div>
          </div>
        </div>
      </header>
    </>
  );
};
