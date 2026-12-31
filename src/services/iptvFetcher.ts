import type { LiveChannel, MediaItem } from '../types/media';

export type IptvFetchCause =
  | 'mixed_content'
  | 'cors_blocked'
  | 'timeout'
  | 'auth_invalid'
  | 'not_found'
  | 'cloud_ip_blocked'
  | 'http_error'
  | 'ssrf_blocked'
  | 'size_exceeded'
  | 'proxy_requires_auth'
  | 'html_response'
  | 'native_error'
  | 'network_error';

export type IptvDiagnosticTransportLabel = 'CapacitorHttp' | 'Proxy' | 'Directo';

export interface IptvTechnicalDetail {
  platform: string;
  isNativePlatform: boolean;
  transportUsed: IptvDiagnosticTransportLabel;
  initialUrl: string;
  finalUrl: string;
  redirectCount?: number;
  httpStatus: number;
  errorMessage: string;
  userAgentUsed?: string;
  responsePreview?: string;
}

export interface IptvFetchDiagnostic {
  cause: IptvFetchCause;
  title: string;
  detail: string;
  httpStatus?: number;
  suggestLocalFileUpload: boolean;
  usedProxy: boolean;
  technical?: IptvTechnicalDetail;
}

export interface IptvFetchResult {
  ok: boolean;
  text: string;
  usedProxy: boolean;
  httpStatus: number;
  finalUrl?: string;
  diagnostic?: IptvFetchDiagnostic;
}

export function isHttpUrl(url: string): boolean {
  return /^http:\/\//i.test((url || '').trim());
}

const SENSITIVE_QUERY_PARAM_RE =
  /([?&](?:password|pass|pwd|username|user|token|auth|key|apikey|api_key|x-plex-token|secret|session)=)([^&#\s"'<>]*)/gi;
const BASIC_AUTH_URL_RE = /(https?:\/\/)([^/@\s:]+):([^/@\s]+)@/gi;

/**
 * Redacts credentials (username, password, token, basic-auth) from URLs while keeping
 * protocol, hostname, port, path, and non-sensitive query params intact for diagnostics.
 */
export function redactUrlCredentials(rawUrl: string): string {
  const value = String(rawUrl || '');
  if (!value) return '';
  return value
    .replace(BASIC_AUTH_URL_RE, '$1***:***@')
    .replace(SENSITIVE_QUERY_PARAM_RE, '$1***');
}

/**
 * Redacts any credentials embedded inside arbitrary error messages or URLs.
 */
export function redactSensitiveIptvText(text: string): string {
  const value = String(text || '');
  if (!value) return '';
  return redactUrlCredentials(value);
}

const DOMAIN_PARKING_PATTERNS: RegExp[] = [
  /abovedomains\.com/i,
  /forsale\.min\.js/i,
  /sedoparking\.com/i,
  /parkingcrew\.net/i,
  /bodis\.com/i,
  /hugedomains\.com/i,
  /afternic\.com/i,
  /dan\.com\/buy-domain/i,
  /godaddy\.com\/domainsearch/i,
  /parked[-_ ]?(?:domain|content)/i,
  /domain\s+(?:is|may\s+be)\s+for\s+sale/i,
  /buy\s+this\s+domain/i,
  /este\s+dominio\s+est[aá]\s+en\s+venta/i,
];

/**
 * Detects HTML pages served by domain-parking / domain-for-sale networks (e.g. AboveDomains,
 * Sedo, Afternic, Dan.com, GoDaddy parking) instead of an active IPTV server.
 */
export function isDomainParkingHtml(htmlOrPreview: string): boolean {
  const sample = String(htmlOrPreview || '');
  if (!sample) return false;
  return DOMAIN_PARKING_PATTERNS.some((re) => re.test(sample));
}

function extractHostAndPortInfo(rawUrl: string): { hostLabel: string; hasExplicitPort: boolean } {
  try {
    const parsed = new URL(rawUrl);
    return {
      hostLabel: parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname,
      hasExplicitPort: Boolean(parsed.port),
    };
  } catch {
    return { hostLabel: '', hasExplicitPort: false };
  }
}

/**
 * Pure diagnostic classifier turning raw HTTP/transport failures into clear, actionable Spanish messages.
 * CRITICAL RULE: When `isNativePlatform` is `true` (Android / Google TV APK), CORS does NOT exist in
 * `CapacitorHttp`; this classifier will NEVER emit "Bloqueo CORS" or "Mixed Content" on native Android
 * and always surfaces the real native error, HTTP status, and final URL (with credentials redacted).
 */
export function classifyIptvFetchError(params: {
  url: string;
  finalUrl?: string;
  status?: number;
  code?: string;
  rawError?: string;
  usedProxy: boolean;
  isHttpsPage: boolean;
  hasSupabaseSession: boolean;
  supabaseConfigured: boolean;
  isNativePlatform?: boolean;
  platform?: string;
  transportUsed?: IptvDiagnosticTransportLabel;
  redirectCount?: number;
  userAgentUsed?: string;
  responsePreview?: string;
}): IptvFetchDiagnostic {
  const {
    url,
    finalUrl = url,
    status = 0,
    code = '',
    rawError = '',
    usedProxy,
    isHttpsPage,
    hasSupabaseSession,
    supabaseConfigured,
    isNativePlatform = false,
    platform = isNativePlatform ? 'android' : 'web',
    transportUsed = isNativePlatform ? 'CapacitorHttp' : usedProxy ? 'Proxy' : 'Directo',
    redirectCount,
    userAgentUsed,
    responsePreview,
  } = params;

  const isHttpTarget = isHttpUrl(url);
  const safeInitialUrl = redactUrlCredentials(url);
  const safeFinalUrl = redactUrlCredentials(finalUrl || url);
  const safeRawError = redactSensitiveIptvText(rawError);
  const safePreview = responsePreview ? redactSensitiveIptvText(responsePreview) : undefined;
  const lowerErr = safeRawError.toLowerCase();

  const technical: IptvTechnicalDetail = {
    platform,
    isNativePlatform,
    transportUsed,
    initialUrl: safeInitialUrl,
    finalUrl: safeFinalUrl,
    redirectCount,
    httpStatus: status,
    errorMessage: safeRawError || (status ? `HTTP ${status}` : 'Sin respuesta del servidor'),
    userAgentUsed,
    responsePreview: safePreview,
  };

  if (code === 'HTML_RESPONSE') {
    const combinedHtml = `${safePreview || ''} ${safeRawError || ''}`;
    if (isDomainParkingHtml(combinedHtml)) {
      const { hostLabel, hasExplicitPort } = extractHostAndPortInfo(finalUrl || url);
      const portHint = hasExplicitPort
        ? ''
        : ' También comprueba si tu proveedor requiere un puerto específico en la dirección (por ejemplo :8080, :8000 o :2095).';
      return {
        cause: 'html_response',
        title: hostLabel
          ? `El dominio IPTV (${hostLabel}) está caducado o aparcado en venta`
          : 'El dominio IPTV está caducado o aparcado en venta',
        detail:
          `El servidor${hostLabel ? ` «${hostLabel}»` : ''} devolvió una página de dominio aparcado/en venta en lugar de una lista M3U. Esto ocurre cuando el proveedor IPTV ha cambiado de dominio, el dominio ha caducado o hay un error tipográfico en la dirección.${portHint} Pide a tu proveedor la URL/dominio actualizado o importa el archivo .m3u local.${safePreview ? ` Inicio de respuesta: «${safePreview}»` : ''}`,
        httpStatus: status || 200,
        suggestLocalFileUpload: true,
        usedProxy,
        technical,
      };
    }

    return {
      cause: 'html_response',
      title: 'La URL devolvió una página HTML en lugar de una lista M3U',
      detail: safePreview
        ? `El servidor respondió con HTML (posible bloqueo Cloudflare, enlace caducado o página de error). Inicio de respuesta: «${safePreview}»`
        : safeRawError ||
          'El servidor devolvió una página HTML en lugar de contenido #EXTM3U/#EXTINF.',
      httpStatus: status || 200,
      suggestLocalFileUpload: true,
      usedProxy,
      technical,
    };
  }

  if (code === 'SSRF_BLOCKED') {
    return {
      cause: 'ssrf_blocked',
      title: 'Dirección local o privada bloqueada por seguridad',
      detail:
        safeRawError ||
        'El proxy no puede acceder a direcciones locales/privadas (localhost, 192.168.x.x, 10.x.x.x). Si tu lista está en tu red doméstica, impórtala como archivo .m3u o usa la APK Android en tu red local.',
      httpStatus: 403,
      suggestLocalFileUpload: true,
      usedProxy,
      technical,
    };
  }

  if (code === 'SIZE_EXCEEDED' || status === 413) {
    return {
      cause: 'size_exceeded',
      title: 'Archivo demasiado grande',
      detail:
        safeRawError ||
        'La lista supera el tamaño máximo seguro (40 MB para M3U / 50 MB para XMLTV). Filtra grupos en tu proveedor o importa una lista reducida.',
      httpStatus: 413,
      suggestLocalFileUpload: true,
      usedProxy,
      technical,
    };
  }

  if (code === 'TIMEOUT' || status === 504 || lowerErr.includes('abort') || lowerErr.includes('timeout')) {
    return {
      cause: 'timeout',
      title: 'Tiempo de espera agotado',
      detail: isNativePlatform
        ? `El servidor IPTV no respondió a tiempo desde Android (${safeRawError || 'timeout'}). Comprueba la URL o sube el archivo .m3u local.`
        : 'El servidor IPTV tardó demasiado en responder. Comprueba que la URL esté activa o descarga el archivo .m3u en tu dispositivo y súbelo directamente.',
      httpStatus: status || 504,
      suggestLocalFileUpload: true,
      usedProxy,
      technical,
    };
  }

  if (code === 'AUTH_INVALID' || status === 401) {
    return {
      cause: 'auth_invalid',
      title: 'Credenciales inválidas o suscripción caducada (HTTP 401)',
      detail:
        'El proveedor IPTV rechazó el usuario, la contraseña o el token incluido en la URL. Revisa tus datos de acceso con tu proveedor.',
      httpStatus: 401,
      suggestLocalFileUpload: true,
      usedProxy,
      technical,
    };
  }

  if (status === 404) {
    return {
      cause: 'not_found',
      title: 'Lista no encontrada (HTTP 404)',
      detail:
        'El servidor respondió 404 Not Found. Revisa que no falte ningún carácter al copiar la URL de tu lista M3U o guía XMLTV.',
      httpStatus: 404,
      suggestLocalFileUpload: true,
      usedProxy,
      technical,
    };
  }

  if (code === 'CLOUD_DATACENTER_BLOCKED') {
    let hostLabel = '';
    try {
      hostLabel = new URL(url).hostname;
    } catch {
      hostLabel = '';
    }
    return {
      cause: 'cloud_ip_blocked',
      title: hostLabel
        ? `Tu proveedor (${hostLabel}) bloquea conexiones desde servidores en la nube`
        : 'Tu proveedor IPTV bloquea conexiones desde servidores en la nube',
      detail:
        safeRawError ||
        'El servidor IPTV está activo, pero rechaza conexiones desde proxies en la nube (bloqueo anti-datacenter). En TiviMate funciona porque usa directamente la IP de tu móvil. Usa los 2 pasos de abajo para importar el archivo .m3u con tu móvil o instala el APK nativo de Android.',
      httpStatus: status || 502,
      suggestLocalFileUpload: true,
      usedProxy,
      technical,
    };
  }

  if (code === 'CLOUD_IP_BLOCKED' || status === 403) {
    return {
      cause: 'cloud_ip_blocked',
      title: 'Acceso rechazado por el proveedor IPTV (HTTP 403)',
      detail: isNativePlatform
        ? `El servidor IPTV rechazó la descarga directa en Android con HTTP 403 tras probar varios User-Agent.${safeRawError ? ` Detalle: ${safeRawError}` : ''}`
        : usedProxy
        ? 'Muchos proveedores IPTV bloquean las descargas desde IPs de servidores en la nube. Usa el botón inferior para subir el archivo .m3u descargado en tu equipo o utiliza la APK Android/Google TV desde tu IP doméstica.'
        : 'El proveedor devolvió HTTP 403 (acceso denegado o bloqueo de User-Agent/IP). Descarga el archivo .m3u en tu equipo y súbelo directamente abajo.',
      httpStatus: 403,
      suggestLocalFileUpload: true,
      usedProxy,
      technical,
    };
  }

  if (status >= 500 && status < 600) {
    const isGatewayOrCloudBlock =
      status === 502 || status === 503 || status === 520 || status === 521 || status === 522 || status === 524 || status === 525;
    const defaultWebDetail = isGatewayOrCloudBlock
      ? 'El proveedor IPTV devolvió un error de conexión o bloqueó la IP del servidor web (habitual en proveedores que solo aceptan IPs domésticas). Pulsa «Descargar archivo .m3u en el navegador» abajo para bajarlo con la IP de tu móvil y súbelo al instante, o usa el APK nativo de Android.'
      : 'El servidor del proveedor devolvió un error temporal o rechazó la conexión desde el proxy. Inténtalo de nuevo o sube el archivo .m3u descargado.';
    return {
      cause: isGatewayOrCloudBlock && usedProxy ? 'cloud_ip_blocked' : 'http_error',
      title:
        isGatewayOrCloudBlock && usedProxy
          ? `El servidor IPTV rechazó la conexión del proxy (HTTP ${status})`
          : `Error interno del servidor IPTV (HTTP ${status})`,
      detail: isNativePlatform
        ? `El servidor IPTV respondió con HTTP ${status} en ${safeFinalUrl}.${safeRawError ? ` Detalle: ${safeRawError}` : ''}`
        : safeRawError
        ? `${safeRawError} Si estás usando la app web/PWA, descarga el archivo .m3u directamente con tu móvil abajo y súbelo al instante.`
        : defaultWebDetail,
      httpStatus: status,
      suggestLocalFileUpload: true,
      usedProxy,
      technical,
    };
  }

  // CRITICAL: Native Android (CapacitorHttp) NEVER reports CORS or Mixed Content.
  // Surface the real native error, HTTP status, and final URL without disguising it.
  if (isNativePlatform) {
    const isCleartextBlocked =
      lowerErr.includes('cleartext') || lowerErr.includes('not permitted by network security');
    return {
      cause: 'native_error',
      title: isCleartextBlocked
        ? 'Tráfico HTTP bloqueado por la política de red del APK'
        : status > 0
        ? `Error HTTP ${status} desde Android (CapacitorHttp)`
        : 'Error de conexión nativa en Android (CapacitorHttp)',
      detail: isCleartextBlocked
        ? `Android rechazó la conexión http:// (${safeRawError}). Verifica que el APK se haya compilado con usesCleartextTraffic="true" y network_security_config.xml.`
        : `${safeRawError || 'Error nativo sin detalle adicional.'}${status > 0 ? ` (HTTP ${status})` : ''} · URL final: ${safeFinalUrl}`,
      httpStatus: status || undefined,
      suggestLocalFileUpload: true,
      usedProxy: false,
      technical,
    };
  }

  if (!usedProxy && isHttpTarget && isHttpsPage) {
    if (!supabaseConfigured || !hasSupabaseSession) {
      return {
        cause: 'mixed_content',
        title: 'Bloqueo Mixed Content (URL http:// desde página HTTPS)',
        detail:
          'Los navegadores bloquean las peticiones http:// desde sitios HTTPS. Para descargar URLs http:// en web necesitas iniciar sesión con Supabase (proxy seguro m3u-proxy desplegado), o bien subir directamente tu archivo .m3u descargado abajo (funciona al instante y sin errores de red).',
        suggestLocalFileUpload: true,
        usedProxy: false,
        technical,
      };
    }
    return {
      cause: 'mixed_content',
      title: 'URL http:// no accesible desde navegador',
      detail:
        'No se pudo descargar la URL http:// a través del proxy seguro m3u-proxy (comprueba que la Edge Function esté desplegada en Supabase) o el proveedor bloquea IPs de nube. Puedes subir el archivo .m3u descargado directamente abajo.',
      suggestLocalFileUpload: true,
      usedProxy: false,
      technical,
    };
  }

  if (!usedProxy && (lowerErr.includes('failed to fetch') || lowerErr.includes('cors') || lowerErr.includes('network'))) {
    return {
      cause: supabaseConfigured && !hasSupabaseSession ? 'proxy_requires_auth' : 'cors_blocked',
      title: 'Bloqueo CORS del servidor IPTV',
      detail:
        supabaseConfigured && !hasSupabaseSession
          ? 'El servidor IPTV no permite peticiones directas desde navegador (CORS). Inicia sesión en tu cuenta para activar el proxy seguro o sube el archivo .m3u descargado directamente.'
          : 'El servidor IPTV bloquea descargas directas desde el navegador (CORS) y el proxy seguro no estuvo disponible. Sube el archivo .m3u descargado abajo o utiliza la APK Android/Google TV.',
      suggestLocalFileUpload: true,
      usedProxy: false,
      technical,
    };
  }

  return {
    cause: 'network_error',
    title: 'No se pudo descargar la lista desde el servidor IPTV',
    detail:
      safeRawError && !/failed to fetch/i.test(safeRawError)
        ? safeRawError
        : 'El proveedor IPTV no respondió o bloqueó la conexión desde nube. Descarga el archivo .m3u en tu dispositivo y súbelo con el botón de abajo.',
    httpStatus: status || undefined,
    suggestLocalFileUpload: true,
    usedProxy,
    technical,
  };
}

/**
 * Counts how many live channels / VOD entries inside an imported playlist use unencrypted http:// streams
 * so web users get an honest heads-up about browser Mixed Content playback limitations.
 */
export function analyzePlaylistHttpStreams(
  channels: LiveChannel[],
  media: MediaItem[]
): { httpChannelCount: number; httpVodCount: number; totalHttpCount: number } {
  let httpChannelCount = 0;
  for (const ch of channels) {
    if (isHttpUrl(ch.streamUrl)) httpChannelCount++;
  }
  let httpVodCount = 0;
  for (const item of media) {
    if (item.sources.some((s) => isHttpUrl(s.url))) httpVodCount++;
  }
  return {
    httpChannelCount,
    httpVodCount,
    totalHttpCount: httpChannelCount + httpVodCount,
  };
}
