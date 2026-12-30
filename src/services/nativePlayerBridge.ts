import { getAndroidRelayConfig } from '../utils/streamCandidates';

export interface NativePlayerChannelItem {
  id: string;
  number: number;
  name: string;
  group?: string;
  url: string;
  fallbackUrl?: string;
  subtitle?: string;
  isFavorite?: boolean;
}

export interface NativePlayerLaunchPayload {
  url: string;
  fallbackUrl?: string;
  title: string;
  subtitle?: string;
  channelId?: string;
  channelNumber?: number;
  isLive: boolean;
  isFavorite?: boolean;
  startTimeSec?: number;
  channels?: NativePlayerChannelItem[];
  currentIndex?: number;
}

export interface NativePlayerChannelChangeEvent {
  channelId: string;
  index: number;
}

export interface NativePlayerFavoriteToggleEvent {
  channelId: string;
  isFavorite: boolean;
}

export interface NativePlayerProgressEvent {
  currentTimeSec: number;
  durationSec: number;
  channelId?: string;
}

interface OmniNativePlayerWindowBridge {
  isAvailable?: () => boolean;
  play?: (jsonPayload: string) => void;
}

declare global {
  interface Window {
    OmniNativePlayer?: OmniNativePlayerWindowBridge;
    __OMNISTREAM_NATIVE_PLAYER__?: {
      engine: string;
      version: string;
      codecs: string;
    };
  }
}

export function isNativeUniversalPlayerAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.OmniNativePlayer && typeof window.OmniNativePlayer.play === 'function') {
      if (typeof window.OmniNativePlayer.isAvailable === 'function') {
        return Boolean(window.OmniNativePlayer.isAvailable());
      }
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function buildAndroidRelayFallbackUrl(rawUrl: string): string | undefined {
  const relay = getAndroidRelayConfig();
  if (!relay || !rawUrl || !/^https?:\/\//i.test(rawUrl)) return undefined;
  return `${relay.baseUrl}/stream?token=${encodeURIComponent(relay.token)}&url=${encodeURIComponent(rawUrl)}`;
}

export function launchNativeUniversalPlayer(payload: NativePlayerLaunchPayload): boolean {
  if (!isNativeUniversalPlayerAvailable()) return false;
  try {
    const enrichedPayload: NativePlayerLaunchPayload = {
      ...payload,
      fallbackUrl: payload.fallbackUrl || buildAndroidRelayFallbackUrl(payload.url),
      channels: payload.channels?.map((ch) => ({
        ...ch,
        fallbackUrl: ch.fallbackUrl || buildAndroidRelayFallbackUrl(ch.url),
      })),
    };
    window.OmniNativePlayer?.play?.(JSON.stringify(enrichedPayload));
    return true;
  } catch {
    return false;
  }
}

export function subscribeNativePlayerEvents(handlers: {
  onChannelChange?: (detail: NativePlayerChannelChangeEvent) => void;
  onFavoriteToggle?: (detail: NativePlayerFavoriteToggleEvent) => void;
  onProgress?: (detail: NativePlayerProgressEvent) => void;
  onClosed?: (detail: { channelId?: string; currentTimeSec?: number; durationSec?: number }) => void;
}): () => void {
  if (typeof window === 'undefined') return () => {};

  const handleChannel = (ev: Event) => {
    const detail = (ev as CustomEvent<NativePlayerChannelChangeEvent>).detail;
    if (detail?.channelId) handlers.onChannelChange?.(detail);
  };
  const handleFav = (ev: Event) => {
    const detail = (ev as CustomEvent<NativePlayerFavoriteToggleEvent>).detail;
    if (detail?.channelId) handlers.onFavoriteToggle?.(detail);
  };
  const handleProgress = (ev: Event) => {
    const detail = (ev as CustomEvent<NativePlayerProgressEvent>).detail;
    if (detail) handlers.onProgress?.(detail);
  };
  const handleClosed = (ev: Event) => {
    const detail = (ev as CustomEvent<{ channelId?: string; currentTimeSec?: number; durationSec?: number }>).detail;
    handlers.onClosed?.(detail || {});
  };

  window.addEventListener('omnistream:native-channel-change', handleChannel);
  window.addEventListener('omnistream:native-favorite-toggle', handleFav);
  window.addEventListener('omnistream:native-progress', handleProgress);
  window.addEventListener('omnistream:native-closed', handleClosed);

  return () => {
    window.removeEventListener('omnistream:native-channel-change', handleChannel);
    window.removeEventListener('omnistream:native-favorite-toggle', handleFav);
    window.removeEventListener('omnistream:native-progress', handleProgress);
    window.removeEventListener('omnistream:native-closed', handleClosed);
  };
}
