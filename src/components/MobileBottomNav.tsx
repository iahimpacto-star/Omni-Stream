import React from 'react';
import { Clapperboard, Home, Radio, Settings2, Tv } from 'lucide-react';
import type { NavTab } from '../types/media';

interface MobileBottomNavProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  onOpenSettings: () => void;
}

export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  activeTab,
  onSelectTab,
  onOpenSettings,
}) => {
  const items: Array<{ id: NavTab | 'settings'; label: string; icon: React.FC<{ className?: string }> }> = [
    { id: 'home', label: 'Inicio', icon: Home },
    { id: 'movies', label: 'Películas', icon: Clapperboard },
    { id: 'series', label: 'Series', icon: Tv },
    { id: 'live', label: 'TV', icon: Radio },
    { id: 'settings', label: 'Ajustes', icon: Settings2 },
  ];

  return (
    <nav
      aria-label="Navegación móvil inferior"
      className="fixed inset-x-0 bottom-0 z-40 bg-[#090B10]/95 backdrop-blur-xl border-t border-white/[0.08]"
      style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
    >
      <div className="grid grid-cols-5 h-16 max-w-lg mx-auto px-1">
        {items.map((item) => {
          const Icon = item.icon;
          const active = item.id !== 'settings' && activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                if (item.id === 'settings') onOpenSettings();
                else onSelectTab(item.id);
              }}
              aria-current={active ? 'page' : undefined}
              className={`flex flex-col items-center justify-center gap-1 rounded-xl transition-colors cursor-pointer ${
                active ? 'text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className={`w-5 h-5 ${active ? 'text-sky-400' : ''}`} />
              <span className="text-[11px] font-medium leading-none">{item.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};
