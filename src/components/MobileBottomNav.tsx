import React from 'react';
import { Bookmark, Home, Radio, Search, Settings2 } from 'lucide-react';
import type { NavTab } from '../types/media';

interface MobileBottomNavProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
}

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
      aria-label="Navegación móvil inferior"
      className="fixed inset-x-0 bottom-0 z-40 bg-[#07080B]/95 backdrop-blur-xl border-t border-white/[0.08]"
      style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
    >
      <div className="grid grid-cols-5 h-16 max-w-lg mx-auto px-1">
        {items.map((item) => {
          const Icon = item.icon;
          const active =
            (item.id === 'home' && (activeTab === 'home' || activeTab === 'movies' || activeTab === 'series')) ||
            (item.id === 'live' && activeTab === 'live') ||
            (item.id === 'mylist' && activeTab === 'mylist');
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
              className={`min-h-[44px] flex flex-col items-center justify-center gap-1 rounded-xl transition-colors cursor-pointer ${
                active ? 'text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon
                className={`w-5 h-5 ${
                  active ? (item.id === 'live' ? 'text-amber-400' : 'text-white') : ''
                }`}
              />
              <span className="text-[10px] font-medium leading-none tracking-tight">{item.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};
