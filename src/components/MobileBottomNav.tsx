import React from 'react';
import { Bookmark, Home, Radio, Search, Settings2 } from 'lucide-react';
import type { NavTab } from '../types/media';

interface MobileBottomNavProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
}

/**
 * Exact NuvioMobile Floating Glass Capsule Bottom Navigation Bar
 * (`FloatingNavigationBar.android.kt`: RoundedCornerShape(50), max-w 400dp,
 * trackHeight 64dp, selectedSurface translucent pill indicator).
 */
export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  activeTab,
  onSelectTab,
  onOpenSearch,
  onOpenSettings,
}) => {
  const items: Array<{
    id: 'home' | 'search' | 'live' | 'mylist' | 'settings';
    label: string;
    icon: React.FC<{ className?: string }>;
  }> = [
    { id: 'home', label: 'Inicio', icon: Home },
    { id: 'search', label: 'Buscar', icon: Search },
    { id: 'live', label: 'TV', icon: Radio },
    { id: 'mylist', label: 'Mi lista', icon: Bookmark },
    { id: 'settings', label: 'Ajustes', icon: Settings2 },
  ];

  return (
    <nav
      data-testid="nuvio-mobile-floating-nav"
      aria-label="Navegación móvil inferior"
      className="fixed inset-x-0 bottom-0 z-40 pointer-events-none flex justify-center px-5"
      style={{ paddingBottom: 'calc(0.65rem + env(safe-area-inset-bottom, 0px))' }}
    >
      <div className="pointer-events-auto w-full max-w-[400px] h-[64px] rounded-full bg-[#181818]/88 backdrop-blur-2xl border border-white/[0.12] shadow-[0_14px_42px_rgba(0,0,0,0.72),inset_0_1px_0_rgba(255,255,255,0.12)] px-1.5 grid grid-cols-5 items-center gap-0.5">
        {items.map((item) => {
          const Icon = item.icon;
          const active =
            (item.id === 'home' &&
              (activeTab === 'home' || activeTab === 'movies' || activeTab === 'series')) ||
            (item.id === 'live' && activeTab === 'live') ||
            (item.id === 'mylist' && activeTab === 'mylist');
          const isLiveActive = active && item.id === 'live';

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                if (item.id === 'search') onOpenSearch();
                else if (item.id === 'settings') onOpenSettings();
                else onSelectTab(item.id);
              }}
              aria-current={active ? 'page' : undefined}
              className={`h-[50px] flex flex-col items-center justify-center gap-1 rounded-full transition-all duration-[220ms] ease-[cubic-bezier(0.2,0,0,1)] cursor-pointer ${
                isLiveActive
                  ? 'bg-[#E5A00D]/20 text-[#F59E0B]'
                  : active
                  ? 'bg-white/[0.15] text-[#F5F7F8]'
                  : 'text-[#969CA3] hover:text-white'
              }`}
            >
              <Icon className="w-[21px] h-[21px]" />
              <span className="text-[11px] font-medium leading-none tracking-tight">
                {item.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};
