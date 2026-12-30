import React from 'react';

export const HeroSkeleton: React.FC = () => (
  <section className="relative w-full min-h-[520px] lg:min-h-[600px] flex items-end overflow-hidden bg-[#090B10]">
    <div className="absolute inset-0 bg-gradient-to-t from-[#090B10] via-[#121620]/60 to-[#121620]/30 animate-pulse" />
    <div className="relative z-10 w-full max-w-[1440px] mx-auto px-4 sm:px-8 pt-28 pb-12">
      <div className="max-w-2xl space-y-4">
        <div className="h-4 w-56 rounded-md bg-white/10 animate-pulse" />
        <div className="h-12 w-3/4 rounded-xl bg-white/10 animate-pulse" />
        <div className="space-y-2">
          <div className="h-4 w-full rounded bg-white/[0.07] animate-pulse" />
          <div className="h-4 w-5/6 rounded bg-white/[0.07] animate-pulse" />
        </div>
        <div className="flex items-center gap-3 pt-2">
          <div className="h-11 w-44 rounded-xl bg-white/15 animate-pulse" />
          <div className="h-11 w-32 rounded-xl bg-white/[0.08] animate-pulse" />
        </div>
      </div>
    </div>
  </section>
);

export const RowSkeleton: React.FC<{ titleWidth?: string; count?: number }> = ({
  titleWidth = 'w-48',
  count = 7,
}) => (
  <section className="py-5">
    <div className="max-w-[1440px] mx-auto px-4 sm:px-8">
      <div className={`h-6 ${titleWidth} rounded-lg bg-white/10 animate-pulse mb-4`} />
      <div className="flex gap-4 overflow-hidden">
        {Array.from({ length: count }).map((_, idx) => (
          <div key={idx} className="w-[162px] sm:w-[192px] shrink-0 space-y-2.5">
            <div className="aspect-[2/3] rounded-xl bg-[#121620] border border-white/[0.06] animate-pulse" />
            <div className="h-4 w-4/5 rounded bg-white/10 animate-pulse" />
            <div className="h-3 w-1/2 rounded bg-white/[0.06] animate-pulse" />
          </div>
        ))}
      </div>
    </div>
  </section>
);

export const GridSkeleton: React.FC<{ count?: number }> = ({ count = 12 }) => (
  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4 sm:gap-5">
    {Array.from({ length: count }).map((_, idx) => (
      <div key={idx} className="space-y-2.5">
        <div className="aspect-[2/3] rounded-xl bg-[#121620] border border-white/[0.06] animate-pulse" />
        <div className="h-4 w-4/5 rounded bg-white/10 animate-pulse" />
        <div className="h-3 w-1/2 rounded bg-white/[0.06] animate-pulse" />
      </div>
    ))}
  </div>
);

export const DetailPanelSkeleton: React.FC = () => (
  <div className="space-y-3">
    {[0, 1, 2].map((i) => (
      <div
        key={i}
        className="p-3.5 rounded-xl bg-[#121620] border border-white/[0.06] animate-pulse space-y-2"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="h-4 w-36 rounded bg-white/10" />
          <div className="h-4 w-16 rounded bg-white/10" />
        </div>
        <div className="h-3 w-48 rounded bg-white/[0.06]" />
      </div>
    ))}
  </div>
);

export const SearchSectionSkeleton: React.FC = () => (
  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
    {[0, 1, 2, 3].map((i) => (
      <div
        key={i}
        className="flex items-center gap-3 p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.06] animate-pulse"
      >
        <div className="w-11 h-16 rounded-lg bg-white/10 shrink-0" />
        <div className="flex-1 space-y-2">
          <div className="h-4 w-3/4 rounded bg-white/10" />
          <div className="h-3 w-1/2 rounded bg-white/[0.06]" />
        </div>
      </div>
    ))}
  </div>
);
