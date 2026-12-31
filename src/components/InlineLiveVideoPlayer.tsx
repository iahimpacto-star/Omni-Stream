import React, { useMemo, useRef, useState } from 'react';
import {
  Cpu,
  Languages,
  Maximize2,
  Pause,
  Play,
  Square,
  Star,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { AspectRatioMode, LiveChannel } from '../types/media';
import type { UniversalCodecMode } from '../utils/streamCandidates';
import { HlsVideo, type MediaTrackOption, type StreamStats } from './HlsVideo';
import { ChannelLogo } from './MediaArtwork';

export interface InlineLiveVideoPlayerProps {
  channel: LiveChannel;
  effectiveName: string;
  effectiveNumber: number;
  effectiveGroup: string;
  programTitle?: string;
  isFavorite: boolean;
  bufferProfile?: 'auto' | 'fast_start' | 'balanced' | 'unstable';
  selectedVersionId?: string;
  onSelectVersion?: (versionId: string) => void;
  onToggleFavorite: () => void;
  onExpandFullscreen: (activeChannel: LiveChannel) => void;
  onStop: () => void;
}

const CODEC_MODE_LABELS: Record<UniversalCodecMode, string> = {
  auto: 'Auto',
  audio: 'Audio AAC',
  universal: 'Universal',
};

export const InlineLiveVideoPlayer: React.FC<InlineLiveVideoPlayerProps> = ({
  channel,
  effectiveName,
  effectiveNumber,
  effectiveGroup,
  programTitle,
  isFavorite,
  bufferProfile = 'auto',
  selectedVersionId,
  onSelectVersion,
  onToggleFavorite,
  onExpandFullscreen,
  onStop,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(true);
  const [isMuted, setIsMuted] = useState(false);
  const [aspectMode, setAspectMode] = useState<AspectRatioMode>('contain');
  const [codecMode, setCodecMode] = useState<UniversalCodecMode>('auto');
  const [audioTracks, setAudioTracks] = useState<MediaTrackOption[]>([]);
  const [selectedAudioTrackId, setSelectedAudioTrackId] = useState<number>(0);
  const [stats, setStats] = useState<StreamStats>({
    width: 1920,
    height: 1080,
    bufferSeconds: 0,
    protocol: 'HLS (hls.js)',
    state: 'loading',
  });

  const activeChannel = useMemo(() => {
    if (!selectedVersionId || !channel.alternativeVersions?.length) return channel;
    const alt = channel.alternativeVersions.find((v) => v.channelId === selectedVersionId);
    if (!alt) return channel;
    return {
      ...channel,
      streamUrl: alt.streamUrl,
      format: alt.format,
      quality: alt.quality,
      codec: alt.codec,
    };
  }, [channel, selectedVersionId]);

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      v.play().catch(() => undefined);
      setIsPlaying(true);
    } else {
      v.pause();
      setIsPlaying(false);
    }
  };

  const cycleCodecMode = () => {
    setCodecMode((prev) => (prev === 'auto' ? 'audio' : prev === 'audio' ? 'universal' : 'auto'));
  };

  const cycleAspect = () => {
    setAspectMode((prev) => (prev === 'contain' ? 'cover' : prev === 'cover' ? '16:9' : 'contain'));
  };

  return (
    <div
      data-testid="inline-live-player"
      className="rounded-xl overflow-hidden bg-[#06080D] border border-white/[0.1] flex flex-col"
    >
      {/* 16:9 Live In-App Video Viewport */}
      <div className="relative aspect-video w-full bg-black">
        <HlsVideo
          src={activeChannel.streamUrl}
          format={activeChannel.format}
          codecMode={codecMode}
          bufferProfile={bufferProfile}
          videoRef={videoRef}
          autoPlay
          muted={isMuted}
          loop
          aspectMode={aspectMode}
          selectedAudioTrackId={selectedAudioTrackId}
          onStatsUpdate={setStats}
          onTracksUpdate={(aTracks) => setAudioTracks(aTracks)}
          onRequestUniversalCodec={() => setCodecMode('universal')}
        />

        {/* Top subtle live channel header overlay */}
        <div className="pointer-events-none absolute top-0 inset-x-0 px-3 py-2 bg-gradient-to-b from-black/80 via-black/35 to-transparent flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <ChannelLogo
              name={effectiveName}
              logo={channel.logo}
              color={channel.logoColor}
              size="sm"
            />
            <div className="min-w-0">
              <div className="text-xs font-bold text-white truncate">
                <span className="font-mono text-amber-400 mr-1.5 tabular-nums">
                  {String(effectiveNumber).padStart(2, '0')}
                </span>
                {effectiveName}
              </div>
              <div className="text-[10px] text-slate-300 truncate">
                {programTitle || effectiveGroup}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0 font-mono text-[10px] tabular-nums">
            <span className="px-1.5 py-0.5 rounded bg-black/75 border border-white/15 text-slate-200">
              {stats.state === 'playing'
                ? `${stats.width}×${stats.height}`
                : stats.state === 'loading'
                  ? 'Conectando...'
                  : 'Reintentando'}
            </span>
          </div>
        </div>
      </div>

      {/* Compact TiviMate-Style Embedded Controls Strip */}
      <div className="px-2.5 py-2 bg-[#0D111A] border-t border-white/[0.08] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={togglePlay}
            aria-label={isPlaying ? 'Pausar emisión' : 'Reanudar emisión'}
            className="w-8 h-8 rounded-lg bg-amber-400 hover:bg-amber-300 text-[#08090C] flex items-center justify-center transition-colors cursor-pointer"
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current ml-0.5" />}
          </button>

          <button
            type="button"
            onClick={() => setIsMuted((m) => !m)}
            aria-label={isMuted ? 'Activar sonido' : 'Silenciar'}
            className="w-8 h-8 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 flex items-center justify-center transition-colors cursor-pointer"
          >
            {isMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
          </button>

          <button
            type="button"
            onClick={onStop}
            title="Detener emisión"
            aria-label="Detener emisión"
            className="w-8 h-8 rounded-lg bg-white/[0.06] hover:bg-rose-500/20 text-slate-300 hover:text-rose-200 flex items-center justify-center transition-colors cursor-pointer"
          >
            <Square className="w-3 h-3 fill-current" />
          </button>

          <button
            type="button"
            onClick={onToggleFavorite}
            aria-label={isFavorite ? 'Quitar de favoritos' : 'Añadir a favoritos'}
            className={`w-8 h-8 rounded-lg flex items-center justify-center border transition-colors cursor-pointer ${
              isFavorite
                ? 'bg-amber-400/20 border-amber-400/50 text-amber-300'
                : 'bg-white/[0.05] border-white/[0.08] text-slate-300 hover:text-white'
            }`}
          >
            <Star className={`w-3.5 h-3.5 ${isFavorite ? 'fill-current' : ''}`} />
          </button>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {/* Universal Codec Switcher (fixes AC3/EAC3/DTS/MP2/HEVC right inside the app) */}
          <button
            type="button"
            onClick={cycleCodecMode}
            title="Cambiar motor de códecs si no hay audio (AC3/EAC3) o vídeo (HEVC)"
            className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer ${
              codecMode !== 'auto'
                ? 'bg-sky-500/20 border-sky-400/50 text-sky-200'
                : 'bg-white/[0.05] border-white/[0.08] text-slate-300 hover:text-white'
            }`}
          >
            <Cpu className="w-3 h-3" />
            <span>Códec: {CODEC_MODE_LABELS[codecMode]}</span>
          </button>

          {/* Audio track switcher when multiple tracks exist */}
          {audioTracks.length > 1 && (
            <button
              type="button"
              onClick={() => {
                const idx = audioTracks.findIndex((t) => t.id === selectedAudioTrackId);
                const next = audioTracks[(idx + 1) % audioTracks.length];
                if (next) setSelectedAudioTrackId(next.id);
              }}
              title="Cambiar pista de audio"
              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-[11px] text-slate-200 cursor-pointer"
            >
              <Languages className="w-3 h-3" />
              <span className="max-w-[70px] truncate">
                {audioTracks.find((t) => t.id === selectedAudioTrackId)?.label || 'Audio'}
              </span>
            </button>
          )}

          {/* Quality versions if grouped (4K / FHD / HD) */}
          {channel.alternativeVersions && channel.alternativeVersions.length > 1 && onSelectVersion && (
            <div className="flex items-center gap-0.5 bg-black/40 p-0.5 rounded-lg border border-white/[0.08]">
              {channel.alternativeVersions.map((ver) => {
                const active = (selectedVersionId || channel.alternativeVersions![0].channelId) === ver.channelId;
                return (
                  <button
                    key={ver.channelId}
                    type="button"
                    onClick={() => onSelectVersion(ver.channelId)}
                    className={`px-1.5 py-1 rounded text-[10px] font-mono font-semibold cursor-pointer ${
                      active ? 'bg-amber-400 text-[#08090C]' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {ver.quality}
                  </button>
                );
              })}
            </div>
          )}

          <button
            type="button"
            onClick={cycleAspect}
            title="Relación de aspecto"
            className="px-2 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-[11px] text-slate-300 cursor-pointer"
          >
            {aspectMode === 'contain' ? 'Ajustar' : aspectMode === 'cover' ? 'Rellenar' : '16:9'}
          </button>

          <button
            type="button"
            onClick={() => onExpandFullscreen(activeChannel)}
            data-testid="inline-player-fullscreen-btn"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-200 text-[#08090C] text-[11px] font-bold transition-colors cursor-pointer"
          >
            <Maximize2 className="w-3 h-3" />
            <span>Pantalla completa</span>
          </button>
        </div>
      </div>

      {/* Discreet single-line engine & buffer footer */}
      <div className="px-3 py-1.5 bg-[#090C12] border-t border-white/[0.06] flex items-center justify-between text-[10px] font-mono text-slate-400 tabular-nums">
        <span className="truncate">{stats.protocol}</span>
        <span>Búfer {stats.bufferSeconds} s · {activeChannel.quality}</span>
      </div>
    </div>
  );
};
