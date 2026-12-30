import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { validateUrlForContext } from '../utils/urlPolicy';

export const CAPACITOR_OAUTH_REDIRECT = 'com.omnistream.app://auth/callback';

export interface SupabaseConfigStatus {
  configured: boolean;
  urlValid: boolean;
  hasAnonKey: boolean;
  url?: string;
  anonKey?: string;
  urlHost?: string;
  error?: string;
}

const rawUrl = (import.meta.env?.VITE_SUPABASE_URL as string | undefined)?.trim() || '';
const rawAnonKey = (import.meta.env?.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() || '';

let cachedClient: SupabaseClient | null = null;

export function getSupabaseConfigStatus(): SupabaseConfigStatus {
  if (!rawUrl || !rawAnonKey) {
    return {
      configured: false,
      urlValid: Boolean(rawUrl),
      hasAnonKey: Boolean(rawAnonKey),
      error: 'Faltan las variables de entorno VITE_SUPABASE_URL y/o VITE_SUPABASE_ANON_KEY.',
    };
  }

  const policy = validateUrlForContext(rawUrl, 'supabase');
  if (!policy.allowed) {
    return {
      configured: false,
      urlValid: false,
      hasAnonKey: true,
      error: policy.reason || 'VITE_SUPABASE_URL debe usar HTTPS.',
    };
  }

  let urlHost: string | undefined;
  try {
    urlHost = new URL(rawUrl).hostname;
  } catch {
    return {
      configured: false,
      urlValid: false,
      hasAnonKey: true,
      error: 'VITE_SUPABASE_URL no es una URL válida.',
    };
  }

  return {
    configured: true,
    urlValid: true,
    hasAnonKey: true,
    url: rawUrl,
    anonKey: rawAnonKey,
    urlHost,
  };
}

export function isSupabaseConfigured(): boolean {
  return getSupabaseConfigStatus().configured;
}

export function getSupabaseClient(): SupabaseClient | null {
  const status = getSupabaseConfigStatus();
  if (!status.configured) return null;

  if (!cachedClient) {
    cachedClient = createClient(rawUrl, rawAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: 'pkce',
      },
    });
  }
  return cachedClient;
}

export function getSupabaseFunctionsUrl(functionName: string): string | null {
  if (!isSupabaseConfigured()) return null;
  const base = rawUrl.replace(/\/+$/, '');
  return `${base}/functions/v1/${functionName}`;
}

export function getSupabaseAnonKey(): string {
  return rawAnonKey;
}
