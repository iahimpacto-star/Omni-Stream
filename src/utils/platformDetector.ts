export type PlatformMode = 'tv' | 'mobile' | 'desktop';
export type PlatformOverride = 'auto' | PlatformMode;

export interface PlatformDetectionInput {
  isNativeCapacitor: boolean;
  nativeIsTvSignal?: boolean;
  userAgent: string;
  viewportWidth: number;
  viewportHeight: number;
  hasCoarsePointer: boolean;
  maxTouchPoints: number;
  override?: PlatformOverride;
}

export interface PlatformDetectionResult {
  mode: PlatformMode;
  detectedMode: PlatformMode;
  override: PlatformOverride;
  reason: string;
}

const TV_UA_REGEX =
  /Android TV|GoogleTV|BRAVIA|AFT[A-Z0-9]*|SHIELD|MiBOX|MiTV|Leanback|SmartTV|SMART-TV|Tizen|Web0S|WebOS|NetCast|CrKey|Chromecast|FireTV|AppleTV/i;

const MOBILE_UA_REGEX = /Android.*Mobile|iPhone|iPod|Windows Phone|BlackBerry|Mobile/i;

export function detectPlatformMode(input: PlatformDetectionInput): PlatformDetectionResult {
  const override: PlatformOverride = input.override || 'auto';
  let detectedMode: PlatformMode = 'desktop';
  let reason = 'Escritorio estándar (ratón/teclado)';

  if (input.nativeIsTvSignal === true) {
    detectedMode = 'tv';
    reason = 'Señal nativa Android TV (FEATURE_LEANBACK / UI_MODE_TYPE_TELEVISION)';
  } else if (TV_UA_REGEX.test(input.userAgent || '')) {
    detectedMode = 'tv';
    reason = 'User-Agent de Smart TV / Google TV / Android TV';
  } else if (
    input.isNativeCapacitor &&
    !input.hasCoarsePointer &&
    input.maxTouchPoints === 0 &&
    input.viewportWidth >= 960
  ) {
    detectedMode = 'tv';
    reason = 'Runtime nativo sin pantalla táctil (TV Box)';
  } else if (
    MOBILE_UA_REGEX.test(input.userAgent || '') ||
    (input.isNativeCapacitor && (input.hasCoarsePointer || input.maxTouchPoints > 0)) ||
    (input.viewportWidth < 768 && (input.hasCoarsePointer || input.maxTouchPoints > 0)) ||
    input.viewportWidth < 640
  ) {
    detectedMode = 'mobile';
    reason = input.isNativeCapacitor
      ? 'Móvil Android nativo (Capacitor + pantalla táctil)'
      : 'Navegador móvil / pantalla táctil compacta';
  }

  const mode: PlatformMode = override === 'auto' ? detectedMode : override;

  return {
    mode,
    detectedMode,
    override,
    reason: override === 'auto' ? reason : `Modo manual fijado en ${override.toUpperCase()}`,
  };
}

export function readNativeTvSignal(): boolean | undefined {
  if (typeof window === 'undefined') return undefined;
  const win = window as unknown as { __OMNISTREAM_IS_TV__?: boolean };
  return typeof win.__OMNISTREAM_IS_TV__ === 'boolean' ? win.__OMNISTREAM_IS_TV__ : undefined;
}
