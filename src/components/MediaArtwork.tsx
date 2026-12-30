import React, { useEffect, useState } from 'react';
import type { ArtworkPalette, SourceType } from '../types/media';
import {
  getChannelBrandFallback,
  resolveChannelLogoCandidates,
} from '../utils/channelLogoResolver';

interface MediaArtworkProps {
  src?: string;
  alt: string;
  title: string;
  subtitle?: string;
  palette: ArtworkPalette;
  variant?: 'poster' | 'backdrop' | 'thumb';
  className?: string;
  showTitleOnFallback?: boolean;
}

export const SOURCE_TYPE_META: Record<SourceType, { label: string; short: string; color: string }> = {
  plex: { label: 'Plex', short: 'PLEX', color: '#E5A00D' },
  stremio: { label: 'Stremio', short: 'STRM', color: '#8B5CF6' },
  iptv: { label: 'IPTV VOD', short: 'IPTV', color: '#10B981' },
  catalog: { label: 'Mi Catálogo', short: 'LOCAL', color: '#38BDF8' },
};

const MotifSvg: React.FC<{ motif: ArtworkPalette['motif']; accent: string }> = ({ motif, accent }) => {
  switch (motif) {
    case 'orbit':
      return (
        <svg viewBox="0 0 320 440" className="w-full h-full opacity-50" aria-hidden="true">
          <defs>
            <radialGradient id="orb-g" cx="50%" cy="42%" r="48%">
              <stop offset="0%" stopColor={accent} stopOpacity="0.65" />
              <stop offset="60%" stopColor={accent} stopOpacity="0.12" />
              <stop offset="100%" stopColor="#090B10" stopOpacity="0" />
            </radialGradient>
          </defs>
          <circle cx="160" cy="180" r="110" fill="url(#orb-g)" />
          <ellipse cx="160" cy="185" rx="145" ry="38" fill="none" stroke={accent} strokeOpacity="0.45" strokeWidth="1.2" transform="rotate(-16 160 185)" />
          <ellipse cx="160" cy="185" rx="115" ry="26" fill="none" stroke="#ffffff" strokeOpacity="0.18" strokeWidth="0.9" transform="rotate(-16 160 185)" />
          <circle cx="242" cy="152" r="5" fill={accent} />
        </svg>
      );
    case 'beacon':
      return (
        <svg viewBox="0 0 320 440" className="w-full h-full opacity-55" aria-hidden="true">
          <polygon points="150,150 320,95 320,215 150,165" fill={accent} fillOpacity="0.22" />
          <rect x="138" y="155" width="24" height="140" fill="#ffffff" fillOpacity="0.12" />
          <circle cx="150" cy="156" r="14" fill={accent} fillOpacity="0.65" />
          <path d="M0 320 Q80 292 160 320 T320 312 L320 440 L0 440 Z" fill="#090B10" fillOpacity="0.65" />
        </svg>
      );
    case 'glacier':
      return (
        <svg viewBox="0 0 320 440" className="w-full h-full opacity-50" aria-hidden="true">
          <polygon points="0,310 95,165 185,270 250,145 320,260 320,440 0,440" fill={accent} fillOpacity="0.18" />
          <polygon points="65,330 165,195 270,330" fill="#ffffff" fillOpacity="0.08" />
          <path d="M20 95 Q140 50 290 110" fill="none" stroke={accent} strokeOpacity="0.5" strokeWidth="2.5" />
        </svg>
      );
    case 'prism':
      return (
        <svg viewBox="0 0 320 440" className="w-full h-full opacity-50" aria-hidden="true">
          <polygon points="160,88 265,285 55,285" fill="none" stroke={accent} strokeOpacity="0.55" strokeWidth="1.5" />
          <polygon points="160,122 232,262 88,262" fill={accent} fillOpacity="0.16" />
          <line x1="0" y1="220" x2="122" y2="195" stroke="#ffffff" strokeOpacity="0.3" strokeWidth="1.5" />
          <line x1="205" y1="195" x2="320" y2="155" stroke={accent} strokeOpacity="0.65" strokeWidth="2" />
        </svg>
      );
    case 'waves':
      return (
        <svg viewBox="0 0 320 440" className="w-full h-full opacity-55" aria-hidden="true">
          <circle cx="220" cy="130" r="64" fill={accent} fillOpacity="0.22" />
          <path d="M0 245 C80 205 160 285 320 225 L320 440 L0 440 Z" fill={accent} fillOpacity="0.16" />
          <path d="M0 290 C100 250 210 325 320 275 L320 440 L0 440 Z" fill="#090B10" fillOpacity="0.55" />
        </svg>
      );
    case 'horizon':
    case 'noir':
    default:
      return (
        <svg viewBox="0 0 320 440" className="w-full h-full opacity-55" aria-hidden="true">
          <rect x="34" y="96" width="252" height="1" fill={accent} fillOpacity="0.45" />
          <rect x="34" y="255" width="252" height="1" fill="#ffffff" fillOpacity="0.14" />
          <circle cx="160" cy="176" r="56" fill={accent} fillOpacity="0.2" />
          <circle cx="160" cy="176" r="24" fill={accent} fillOpacity="0.45" />
        </svg>
      );
  }
};

export const MediaArtwork: React.FC<MediaArtworkProps> = ({
  src,
  alt,
  title,
  subtitle,
  palette,
  variant = 'poster',
  className = '',
  showTitleOnFallback = true,
}) => {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [src]);
  const showImage = Boolean(src) && !failed;

  if (showImage) {
    return (
      <img
        src={src}
        alt={alt}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`w-full h-full object-cover ${className}`}
      />
    );
  }

  return (
    <div
      className={`relative w-full h-full overflow-hidden select-none ${className}`}
      style={{
        background: `radial-gradient(circle at 28% 22%, ${palette.from}, ${palette.via} 55%, ${palette.to} 100%)`,
      }}
      role="img"
      aria-label={alt}
    >
      <div className="absolute inset-0">
        <MotifSvg motif={palette.motif} accent={palette.accent} />
      </div>
      <div className="absolute inset-0 bg-gradient-to-t from-[#090B10]/90 via-transparent to-black/20" />
      {showTitleOnFallback && (
        <div
          className={`absolute inset-x-0 bottom-0 flex flex-col justify-end ${
            variant === 'backdrop' ? 'p-8' : variant === 'thumb' ? 'p-2.5' : 'px-4 pt-4 pb-11'
          }`}
        >
          {subtitle && variant !== 'thumb' && (
            <span className="text-[11px] font-medium tracking-wider text-slate-300/80 mb-1 truncate">
              {subtitle}
            </span>
          )}
          <span
            className={`font-display font-bold text-white leading-tight line-clamp-2 ${
              variant === 'backdrop' ? 'text-2xl' : variant === 'thumb' ? 'text-xs' : 'text-sm'
            }`}
          >
            {title}
          </span>
        </div>
      )}
    </div>
  );
};

interface ChannelLogoProps {
  name: string;
  logo?: string;
  color: string;
  size?: 'sm' | 'md' | 'lg';
}

export const ChannelLogo: React.FC<ChannelLogoProps> = ({ name, logo, color, size = 'md' }) => {
  const candidates = React.useMemo(
    () => resolveChannelLogoCandidates(name, logo),
    [name, logo]
  );
  const [candidateIdx, setCandidateIdx] = useState(0);

  useEffect(() => {
    setCandidateIdx(0);
  }, [name, logo]);

  const activeUrl = candidates[candidateIdx];
  const brand = React.useMemo(() => getChannelBrandFallback(name), [name]);

  const initials = name
    .replace(/\[.*?\]|\(.*?\)/g, '')
    .replace(/\b(FHD|UHD|4K|HD|SD|HEVC|ES)\b/gi, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('');

  const sizeClass =
    size === 'sm' ? 'w-8 h-8 text-[10px]' : size === 'lg' ? 'w-12 h-12 text-xs' : 'w-10 h-10 text-[11px]';

  if (activeUrl) {
    return (
      <div className={`${sizeClass} rounded-lg bg-[#090B10] border border-white/10 overflow-hidden shrink-0 flex items-center justify-center p-1`}>
        <img
          src={activeUrl}
          alt={name}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setCandidateIdx((idx) => idx + 1)}
          className="w-full h-full object-contain"
        />
      </div>
    );
  }

  const bgAccent = brand?.bg || color;
  const ringAccent = brand?.accent || color;
  const emblemText = brand?.label || initials || 'TV';

  return (
    <div
      className={`${sizeClass} rounded-lg border border-white/15 shrink-0 flex items-center justify-center font-display font-extrabold text-white tracking-tight px-1 text-center leading-none`}
      style={{
        background: `linear-gradient(135deg, ${bgAccent}CC 0%, #0E1525 100%)`,
        boxShadow: `inset 0 0 0 1px ${ringAccent}55`,
      }}
      aria-hidden="true"
    >
      <span className="truncate">{emblemText}</span>
    </div>
  );
};
