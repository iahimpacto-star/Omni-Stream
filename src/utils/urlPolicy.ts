export type UrlContext =
  | 'supabase'
  | 'oauth'
  | 'tmdb'
  | 'cinemeta'
  | 'stremio'
  | 'plex'
  | 'iptv_stream'
  | 'iptv_playlist'
  | 'epg'
  | 'cors_proxy'
  | 'generic';

export interface UrlPolicyResult {
  allowed: boolean;
  reason?: string;
  warning?: string;
  isUnencryptedHttp?: boolean;
}

const BLOCKED_PUBLIC_CORS_PROXY_HOSTS = [
  'cors-anywhere.herokuapp.com',
  'cors-anywhere',
  'api.allorigins.win',
  'allorigins.win',
  'thingproxy.freeboard.io',
  'corsproxy.io',
  'api.codetabs.com',
  'crossorigin.me',
  'whateverorigin.org',
  'cors.bridged.cc',
  'yacdn.org',
  'cors.sh',
  'proxy.cors.sh',
];

const STRICT_HTTPS_CONTEXTS = new Set<UrlContext>([
  'supabase',
  'oauth',
  'tmdb',
  'cinemeta',
  'stremio',
  'cors_proxy',
]);

export function parseUrlSafely(raw: string): URL | null {
  try {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    return new URL(trimmed);
  } catch {
    return null;
  }
}

export function isUnencryptedHttpUrl(raw?: string): boolean {
  if (!raw) return false;
  const parsed = parseUrlSafely(raw);
  return parsed?.protocol === 'http:';
}

export function isPrivateOrLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.local')) {
    return true;
  }
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  const m172 = host.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

export function isBlockedPublicCorsProxy(proxyUrl: string): boolean {
  const parsed = parseUrlSafely(proxyUrl);
  if (!parsed) return true;
  const host = parsed.hostname.toLowerCase();
  return BLOCKED_PUBLIC_CORS_PROXY_HOSTS.some(
    (blocked) => host === blocked || host.endsWith(`.${blocked}`) || host.includes(blocked)
  );
}

/**
 * Validates a CORS proxy URL. Proxies MUST use https:// (except localhost dev proxy if explicitly local),
 * and public third-party CORS proxies are ALWAYS blocked when sending credentials/tokens.
 */
export function validateCorsProxyUrl(
  proxyUrl: string,
  options: { hasCredentials?: boolean } = {}
): UrlPolicyResult {
  const trimmed = proxyUrl.trim();
  if (!trimmed) return { allowed: true };

  const parsed = parseUrlSafely(trimmed);
  if (!parsed) {
    return { allowed: false, reason: 'La URL del Proxy CORS no es válida.' };
  }

  if (parsed.protocol !== 'https:') {
    return {
      allowed: false,
      reason: 'Por seguridad, el Proxy CORS debe utilizar estrictamente HTTPS (http:// está prohibido).',
    };
  }

  if (options.hasCredentials && isBlockedPublicCorsProxy(trimmed)) {
    return {
      allowed: false,
      reason:
        'Bloqueado por seguridad: no se permite enviar tokens ni credenciales (Plex, Xtream, API Keys o Authorization) a través de proxies CORS públicos.',
    };
  }

  if (isBlockedPublicCorsProxy(trimmed)) {
    return {
      allowed: true,
      warning:
        'Estás usando un proxy CORS público. Nunca se enviarán tokens ni credenciales por este proxy.',
    };
  }

  return { allowed: true };
}

/**
 * Enforces URL security policy by context:
 * - Supabase, OAuth, TMDB, Cinemeta, Stremio addons, and credentialed requests require HTTPS.
 * - IPTV video streams allow HTTP with an explicit "HTTP sin cifrar" indicator.
 * - IPTV playlists / Xtream servers on HTTP trigger a clear warning before saving.
 */
export function validateUrlForContext(
  rawUrl: string,
  context: UrlContext,
  options: { hasCredentials?: boolean } = {}
): UrlPolicyResult {
  const parsed = parseUrlSafely(rawUrl);
  if (!parsed) {
    return { allowed: false, reason: 'La URL introducida no tiene un formato válido.' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      allowed: false,
      reason: `Protocolo no permitido (${parsed.protocol}). Solo se admiten direcciones HTTP/HTTPS.`,
    };
  }

  const isHttp = parsed.protocol === 'http:';

  if (context === 'cors_proxy') {
    return validateCorsProxyUrl(rawUrl, options);
  }

  if (STRICT_HTTPS_CONTEXTS.has(context)) {
    if (isHttp) {
      return {
        allowed: false,
        reason: `Por seguridad, ${context.toUpperCase()} requiere conexión cifrada obligatoria (https://).`,
      };
    }
    return { allowed: true };
  }

  if (context === 'plex') {
    if (isHttp && !isPrivateOrLocalHostname(parsed.hostname)) {
      return {
        allowed: false,
        reason:
          'Por seguridad, el servidor Plex con X-Plex-Token requiere HTTPS fuera de tu red local (usa https:// o tu dominio *.plex.direct).',
      };
    }
    if (isHttp) {
      return {
        allowed: true,
        isUnencryptedHttp: true,
        warning: 'Servidor Plex local por HTTP sin cifrar. Se recomienda habilitar HTTPS en Plex.',
      };
    }
    return { allowed: true };
  }

  if (context === 'iptv_stream') {
    if (isHttp) {
      return {
        allowed: true,
        isUnencryptedHttp: true,
        warning: 'HTTP sin cifrar',
      };
    }
    return { allowed: true };
  }

  if (context === 'iptv_playlist' || context === 'epg') {
    if (isHttp) {
      return {
        allowed: true,
        isUnencryptedHttp: true,
        warning: options.hasCredentials
          ? 'Advertencia de seguridad: este servidor IPTV/Xtream envía credenciales sobre HTTP sin cifrar. Usa HTTPS si tu proveedor lo soporta.'
          : 'Esta lista IPTV/EPG utiliza HTTP sin cifrar.',
      };
    }
    return { allowed: true };
  }

  if (options.hasCredentials && isHttp) {
    return {
      allowed: false,
      reason: 'Las peticiones con credenciales o tokens requieren HTTPS obligatorio.',
    };
  }

  return { allowed: true, isUnencryptedHttp: isHttp };
}

/**
 * Safely wraps a target URL with a user-configured CORS proxy.
 * Refuses to route credentialed requests through HTTP proxies or blocked public CORS proxies.
 */
export function buildSafeProxiedUrl(
  targetUrl: string,
  corsProxyUrl?: string,
  options: { hasCredentials?: boolean } = {}
): { url: string; blockedReason?: string } {
  const cleanTarget = targetUrl.trim();
  const proxy = corsProxyUrl?.trim();
  if (!proxy) return { url: cleanTarget };

  const proxyCheck = validateCorsProxyUrl(proxy, options);
  if (!proxyCheck.allowed) {
    return { url: cleanTarget, blockedReason: proxyCheck.reason };
  }

  if (proxy.includes('{url}')) {
    return { url: proxy.replace('{url}', encodeURIComponent(cleanTarget)) };
  }
  if (proxy.endsWith('=') || proxy.endsWith('?')) {
    return { url: `${proxy}${encodeURIComponent(cleanTarget)}` };
  }
  const slash = proxy.endsWith('/') ? '' : '/';
  return { url: `${proxy}${slash}${cleanTarget}` };
}

/**
 * Checks whether an IPTV source uses unencrypted HTTP in its server, playlist or stream URL.
 */
export function getSourceUnencryptedHttpWarning(source: {
  type?: string;
  serverUrl?: string;
  m3uUrl?: string;
  xtreamServer?: string;
  epgUrl?: string;
}): boolean {
  return (
    isUnencryptedHttpUrl(source.serverUrl) ||
    isUnencryptedHttpUrl(source.m3uUrl) ||
    isUnencryptedHttpUrl(source.xtreamServer) ||
    isUnencryptedHttpUrl(source.epgUrl)
  );
}
