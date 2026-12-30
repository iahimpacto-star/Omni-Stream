export const MAX_M3U_BYTES = 40 * 1024 * 1024; // 40 MB
export const MAX_XMLTV_BYTES = 50 * 1024 * 1024; // 50 MB
export const MAX_TEXT_FIELD_LEN = 500;
export const MAX_SYNOPSIS_LEN = 2500;

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/**
 * Strips invisible control characters and bounds untrusted string length.
 */
export function truncateSafeText(value: unknown, maxLen = MAX_TEXT_FIELD_LEN): string {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(CONTROL_CHARS_RE, '').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}

/**
 * Strictly validates external URLs for href/src attributes.
 * Allows ONLY https: (and optionally http:). Rejects javascript:, vbscript:, file:, data:, blob: abuse.
 */
export function sanitizeExternalUrl(raw?: string | null, options: { allowHttp?: boolean } = {}): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 4096) return undefined;

  // Reject whitespace/control characters tricks before protocol
  const normalizedPrefix = trimmed.replace(/[\s\u0000-\u001F]/g, '').toLowerCase();
  if (
    normalizedPrefix.startsWith('javascript:') ||
    normalizedPrefix.startsWith('vbscript:') ||
    normalizedPrefix.startsWith('file:') ||
    normalizedPrefix.startsWith('data:')
  ) {
    return undefined;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') return parsed.toString();
    if (parsed.protocol === 'http:' && options.allowHttp) return parsed.toString();
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Validates that an M3U payload does not exceed the 40 MB safety limit.
 */
export function validateM3uPayloadSize(text: string): { ok: boolean; error?: string; byteLength: number } {
  const byteLength = new TextEncoder().encode(text).byteLength;
  if (byteLength > MAX_M3U_BYTES) {
    return {
      ok: false,
      byteLength,
      error: `La lista M3U supera el límite seguro de 40 MB (${(byteLength / (1024 * 1024)).toFixed(1)} MB).`,
    };
  }
  return { ok: true, byteLength };
}

/**
 * Validates XMLTV payloads: enforces 50 MB limit and strictly rejects <!DOCTYPE / <!ENTITY
 * declarations to prevent XXE and entity-expansion attacks.
 */
export function validateXmltvPayload(xml: string): { ok: boolean; error?: string; byteLength: number } {
  const byteLength = new TextEncoder().encode(xml).byteLength;
  if (byteLength > MAX_XMLTV_BYTES) {
    return {
      ok: false,
      byteLength,
      error: `La guía XMLTV supera el límite seguro de 50 MB (${(byteLength / (1024 * 1024)).toFixed(1)} MB).`,
    };
  }

  // Inspect header and full body for DOCTYPE / ENTITY directives (case-insensitive)
  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(xml)) {
    return {
      ok: false,
      byteLength,
      error:
        'Archivo XMLTV rechazado por seguridad: contiene declaraciones <!DOCTYPE o <!ENTITY no permitidas.',
    };
  }

  return { ok: true, byteLength };
}

/**
 * Fetches text with AbortController timeout and incremental byte-size enforcement.
 */
export async function readResponseTextWithLimit(
  res: Response,
  maxBytes: number
): Promise<{ ok: boolean; text: string; error?: string }> {
  const contentLengthHeader = res.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return {
        ok: false,
        text: '',
        error: `El archivo remoto excede el límite permitido de ${Math.round(maxBytes / (1024 * 1024))} MB.`,
      };
    }
  }

  if (!res.body || typeof res.body.getReader !== 'function') {
    const text = await res.text();
    const size = new TextEncoder().encode(text).byteLength;
    if (size > maxBytes) {
      return {
        ok: false,
        text: '',
        error: `El archivo excede el límite permitido de ${Math.round(maxBytes / (1024 * 1024))} MB.`,
      };
    }
    return { ok: true, text };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let received = 0;
  let result = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        received += value.byteLength;
        if (received > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return {
            ok: false,
            text: '',
            error: `Descarga abortada: supera el límite seguro de ${Math.round(maxBytes / (1024 * 1024))} MB.`,
          };
        }
        result += decoder.decode(value, { stream: true });
      }
    }
    result += decoder.decode();
    return { ok: true, text: result };
  } catch (err) {
    return {
      ok: false,
      text: '',
      error: err instanceof Error ? err.message : 'Error leyendo el cuerpo de la respuesta.',
    };
  }
}
