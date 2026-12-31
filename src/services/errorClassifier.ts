export type AppErrorCategory =
  | 'network'
  | 'auth'
  | 'provider'
  | 'format'
  | 'codec'
  | 'permissions'
  | 'expired'
  | 'connection_limit'
  | 'metadata'
  | 'unknown';

export interface ClassifiedAppError {
  category: AppErrorCategory;
  userMessage: string;
  recommendedAction: string;
  recoverable: boolean;
}

/**
 * Strips any credentials, tokens, passwords, or private query params from error messages or URLs
 * before showing them in diagnostics or logs.
 */
export function redactSensitiveText(input: string): string {
  return (input || '')
    .replace(/([?&](?:X-Plex-Token|token|password|pass|username|user|api_key|apikey|authKey|key)=)[^&\s]+/gi, '$1[OCULTO]')
    .replace(/(https?:\/\/)([^:@\s/]+):([^@\s/]+)@/gi, '$1[OCULTO]:[OCULTO]@')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[OCULTO]')
    .replace(/(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,})/g, '[TOKEN_OCULTO]');
}

/**
 * Translates raw network, HTTP, player, or provider errors into clear, calm Castilian Spanish
 * messages without technical jargon or exposed secrets.
 */
export function classifyAppError(
  rawError: unknown,
  context?: {
    provider?: 'plex' | 'iptv' | 'stremio' | 'epg' | 'tmdb' | 'player';
    hasAlternativeSource?: boolean;
  }
): ClassifiedAppError {
  const rawStr = redactSensitiveText(
    rawError instanceof Error ? rawError.message : String(rawError || '')
  );
  const lower = rawStr.toLowerCase();
  const prov = context?.provider;

  if (/401|403|unauthorized|forbidden|invalid token|token|auth/i.test(lower)) {
    if (prov === 'plex') {
      return {
        category: 'auth',
        userMessage: 'Tu sesión de Plex ha caducado o no tiene permisos para esta biblioteca.',
        recommendedAction: 'Vuelve a vincular tu cuenta de Plex desde Ajustes → Plex.',
        recoverable: false,
      };
    }
    if (prov === 'iptv') {
      return {
        category: 'auth',
        userMessage: 'El proveedor IPTV ha rechazado las credenciales o la cuenta no está autorizada.',
        recommendedAction: 'Comprueba tu usuario, contraseña o URL en Ajustes → IPTV.',
        recoverable: false,
      };
    }
    return {
      category: 'permissions',
      userMessage: 'No hay permisos suficientes para acceder a este recurso.',
      recommendedAction: 'Revisa las credenciales del proveedor en Ajustes.',
      recoverable: false,
    };
  }

  if (/expired|caducad|expirad|458|account.*inactive/i.test(lower)) {
    return {
      category: 'expired',
      userMessage: 'La fuente o suscripción del proveedor parece haber caducado.',
      recommendedAction: context?.hasAlternativeSource
        ? 'Esta obra sigue disponible en otro servidor.'
        : 'Verifica el estado de tu lista en Ajustes → IPTV.',
      recoverable: Boolean(context?.hasAlternativeSource),
    };
  }

  if (/max_connections|too many connections|429|limit.*connection|l[ií]mite de conexiones/i.test(lower)) {
    return {
      category: 'connection_limit',
      userMessage: 'Has alcanzado el límite de conexiones simultáneas de tu proveedor IPTV.',
      recommendedAction: 'Cierra la reproducción en otros dispositivos o espera unos segundos antes de reintentar.',
      recoverable: true,
    };
  }

  if (/castellano|no_confirmed_castilian|audio.*es-es/i.test(lower)) {
    return {
      category: 'metadata',
      userMessage: 'No se ha encontrado audio en castellano confirmado.',
      recommendedAction: 'Puedes revisar manualmente otras pistas o idiomas en «Ver fuentes».',
      recoverable: false,
    };
  }

  if (/codec|hevc|h\.?265|ac3|eac3|dts|decode|media_err_decode/i.test(lower)) {
    return {
      category: 'codec',
      userMessage: 'Este códec de vídeo o audio no es compatible con este navegador o dispositivo.',
      recommendedAction: context?.hasAlternativeSource
        ? 'Buscando otra fuente compatible o usa la app nativa Android con Media3 / reproductor externo.'
        : 'Abre el enlace en la app Android nativa o en un reproductor externo compatible (VLC / MX).',
      recoverable: Boolean(context?.hasAlternativeSource),
    };
  }

  if (/media_err_src_not_supported|not supported|manifest|format|415|unsupported/i.test(lower)) {
    return {
      category: 'format',
      userMessage: 'Este formato de vídeo no es compatible con tu dispositivo.',
      recommendedAction: context?.hasAlternativeSource
        ? 'Esta película sigue disponible en otro servidor.'
        : 'Prueba otra fuente desde «Ver fuentes» o abre el stream en reproductor externo.',
      recoverable: Boolean(context?.hasAlternativeSource),
    };
  }

  if (/timeout|timed out|failed to fetch|network|err_connection|econnrefused|offline|abort/i.test(lower)) {
    if (prov === 'plex') {
      return {
        category: 'network',
        userMessage: context?.hasAlternativeSource
          ? 'El servidor Plex no responde. Se está buscando otra fuente disponible.'
          : 'El servidor Plex no responde en este momento.',
        recommendedAction: 'Comprueba que tu servidor Plex esté encendido y conectado a la red.',
        recoverable: true,
      };
    }
    if (prov === 'iptv') {
      return {
        category: 'provider',
        userMessage: 'El proveedor IPTV ha rechazado la conexión o no responde.',
        recommendedAction: context?.hasAlternativeSource
          ? 'Esta película sigue disponible en otro servidor.'
          : 'Reintenta en unos segundos o comprueba la conexión en Ajustes → Sistema.',
        recoverable: true,
      };
    }
    if (prov === 'epg') {
      return {
        category: 'provider',
        userMessage: 'La guía de televisión no está disponible temporalmente.',
        recommendedAction: 'Puedes seguir viendo tus canales en directo con normalidad.',
        recoverable: true,
      };
    }
    return {
      category: 'network',
      userMessage: 'No se pudo completar la conexión de red.',
      recommendedAction: 'Verifica tu conexión a Internet y vuelve a intentarlo.',
      recoverable: true,
    };
  }

  if (prov === 'epg') {
    return {
      category: 'provider',
      userMessage: 'La guía de televisión no está disponible temporalmente.',
      recommendedAction: 'Se conservará la programación local hasta la próxima actualización.',
      recoverable: true,
    };
  }

  return {
    category: 'unknown',
    userMessage: context?.hasAlternativeSource
      ? 'No se pudo reproducir esta fuente. Esta película sigue disponible en otro servidor.'
      : 'Ha ocurrido un problema temporal al cargar este contenido.',
    recommendedAction: 'Reintenta o comprueba el estado de tus fuentes en Ajustes.',
    recoverable: true,
  };
}
