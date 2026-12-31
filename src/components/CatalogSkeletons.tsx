import React from 'react';

export const HeroSkeleton: React.FC = () => (
  <section className="relative w-full min-h-[460px] lg:min-h-[540px] flex items-end overflow-hidden bg-[#0D0D0D]">
    <div className="absolute inset-0 bg-gradient-to-t from-[#0D0D0D] via-[#1A1A1A]/60 to-[#141414]/30 animate-pulse" />
    <div className="relative z-10 w-full max-w-[1680px] mx-auto px-4 sm:px-10 md:pl-[104px] md:pr-12 pt-28 pb-12">
      <div className="max-w-2xl space-y-4">
        <div className="h-12 w-3/4 rounded-[12px] nuvio-shimmer" />
        <div className="h-4 w-56 rounded-md nuvio-shimmer" />
        <div className="space-y-2">
          <div className="h-4 w-full rounded nuvio-shimmer" />
          <div className="h-4 w-5/6 rounded nuvio-shimmer" />
        </div>
        <div className="flex items-center gap-3 pt-2">
          <div className="h-11 w-40 rounded-[12px] nuvio-shimmer" />
          <div className="h-11 w-32 rounded-[12px] nuvio-shimmer" />
        </div>
      </div>
    </div>
  </section>
);

export const RowSkeleton: React.FC<{ titleWidth?: string; count?: number }> = ({
  titleWidth = 'w-48',
  count = 7,
}) => (
  <section className="py-4">
    <div className="max-w-[1680px] mx-auto px-4 sm:px-10 md:pl-[104px] md:pr-12">
      <div className={`h-6 ${titleWidth} rounded-lg nuvio-shimmer mb-3.5`} />
      <div className="flex gap-3 overflow-hidden">
        {Array.from({ length: count }).map((_, idx) => (
          <div key={idx} className="w-[136px] sm:w-[164px] lg:w-[176px] shrink-0 space-y-2">
            <div className="aspect-[2/3] rounded-[12px] nuvio-shimmer border border-white/[0.06]" />
            <div className="h-3.5 w-4/5 rounded nuvio-shimmer" />
            <div className="h-3 w-1/2 rounded nuvio-shimmer" />
          </div>
        ))}
      </div>
    </div>
  </section>
);

export const GridSkeleton: React.FC<{ count?: number }> = ({ count = 12 }) => (
  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3.5 sm:gap-4">
    {Array.from({ length: count }).map((_, idx) => (
      <div key={idx} className="space-y-2">
        <div className="aspect-[2/3] rounded-[12px] nuvio-shimmer border border-white/[0.06]" />
        <div className="h-3.5 w-4/5 rounded nuvio-shimmer" />
        <div className="h-3 w-1/2 rounded nuvio-shimmer" />
      </div>
    ))}
  </div>
);

export const DetailPanelSkeleton: React.FC = () => (
  <div className="space-y-3">
    {[0, 1, 2].map((i) => (
      <div
        key={i}
        className="p-3.5 rounded-[14px] bg-[#1A1A1A] border border-white/[0.07] space-y-2"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="h-4 w-36 rounded nuvio-shimmer" />
          <div className="h-4 w-16 rounded nuvio-shimmer" />
        </div>
        <div className="h-3 w-48 rounded nuvio-shimmer" />
      </div>
    ))}
  </div>
);

export const SearchSectionSkeleton: React.FC = () => (
  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
    {[0, 1, 2, 3].map((i) => (
      <div
        key={i}
        className="flex items-center gap-3 p-2.5 rounded-[12px] bg-[#1A1A1A] border border-white/[0.06]"
      >
        <div className="w-11 h-16 rounded-[8px] nuvio-shimmer shrink-0" />
        <div className="flex-1 space-y-2">
          <div className="h-4 w-3/4 rounded nuvio-shimmer" />
          <div className="h-3 w-1/2 rounded nuvio-shimmer" />
        </div>
      </div>
    ))}
  </div>
);
