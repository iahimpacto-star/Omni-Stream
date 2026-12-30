import { base64ToBytes, bytesToBase64, randomBytes } from './cryptoService';

const PIN_STORAGE_KEY = 'omnistream_pin_lock_v1';
const PIN_PBKDF2_ITERATIONS = 150_000;
const MAX_FAILED_ATTEMPTS = 5;

export interface PinLockRecord {
  salt: string; // base64 16 bytes
  hash: string; // base64 32 bytes
  iterations: number;
  failedAttempts: number;
  lockoutCount: number;
  lockedUntilMs: number;
  updatedAt: number;
}

export interface PinCheckResult {
  ok: boolean;
  locked: boolean;
  remainingLockSec: number;
  attemptsLeft: number;
  error?: string;
}

function getSubtle(): SubtleCrypto {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle) {
    return globalThis.crypto.subtle;
  }
  throw new Error('Web Crypto API no disponible.');
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function isValidPinFormat(pin: string): boolean {
  return /^\d{4}$/.test(pin.trim());
}

/**
 * Computes progressive lockout duration in ms after 5 failed attempts:
 * 1st lockout: 30s, 2nd: 2m, 3rd: 5m, 4th+: 15m.
 */
export function computeLockoutDurationMs(lockoutCount: number): number {
  const schedule = [30_000, 120_000, 300_000, 900_000];
  const idx = Math.min(Math.max(0, lockoutCount - 1), schedule.length - 1);
  return schedule[idx];
}

export async function derivePinHashBytes(
  pin: string,
  saltBytes: Uint8Array,
  iterations = PIN_PBKDF2_ITERATIONS
): Promise<Uint8Array> {
  const subtle = getSubtle();
  const baseKey = await subtle.importKey(
    'raw',
    new TextEncoder().encode(pin),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const bits = await subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes as BufferSource,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    256
  );
  return new Uint8Array(bits);
}

export async function createPinRecord(pin: string, iterations = PIN_PBKDF2_ITERATIONS): Promise<PinLockRecord> {
  if (!isValidPinFormat(pin)) {
    throw new Error('El PIN debe contener exactamente 4 dígitos numéricos.');
  }
  const salt = randomBytes(16);
  const hash = await derivePinHashBytes(pin, salt, iterations);
  return {
    salt: bytesToBase64(salt),
    hash: bytesToBase64(hash),
    iterations,
    failedAttempts: 0,
    lockoutCount: 0,
    lockedUntilMs: 0,
    updatedAt: Date.now(),
  };
}

export async function evaluatePinAttempt(
  record: PinLockRecord,
  pin: string,
  nowMs = Date.now()
): Promise<{ result: PinCheckResult; nextRecord: PinLockRecord }> {
  if (record.lockedUntilMs > nowMs) {
    const remainingLockSec = Math.ceil((record.lockedUntilMs - nowMs) / 1000);
    return {
      result: {
        ok: false,
        locked: true,
        remainingLockSec,
        attemptsLeft: 0,
        error: `PIN bloqueado temporalmente. Inténtalo de nuevo en ${remainingLockSec}s.`,
      },
      nextRecord: record,
    };
  }

  if (!isValidPinFormat(pin)) {
    return {
      result: {
        ok: false,
        locked: false,
        remainingLockSec: 0,
        attemptsLeft: Math.max(0, MAX_FAILED_ATTEMPTS - record.failedAttempts),
        error: 'Introduce un PIN de 4 dígitos.',
      },
      nextRecord: record,
    };
  }

  const saltBytes = base64ToBytes(record.salt);
  const expectedBytes = base64ToBytes(record.hash);
  const candidateBytes = await derivePinHashBytes(pin, saltBytes, record.iterations || PIN_PBKDF2_ITERATIONS);
  const matched = constantTimeEqual(candidateBytes, expectedBytes);

  if (matched) {
    const resetRecord: PinLockRecord = {
      ...record,
      failedAttempts: 0,
      lockoutCount: 0,
      lockedUntilMs: 0,
      updatedAt: nowMs,
    };
    return {
      result: {
        ok: true,
        locked: false,
        remainingLockSec: 0,
        attemptsLeft: MAX_FAILED_ATTEMPTS,
      },
      nextRecord: resetRecord,
    };
  }

  const nextFailures = record.failedAttempts + 1;
  if (nextFailures >= MAX_FAILED_ATTEMPTS) {
    const nextLockoutCount = record.lockoutCount + 1;
    const durationMs = computeLockoutDurationMs(nextLockoutCount);
    const lockedUntilMs = nowMs + durationMs;
    const remainingLockSec = Math.ceil(durationMs / 1000);
    return {
      result: {
        ok: false,
        locked: true,
        remainingLockSec,
        attemptsLeft: 0,
        error: `Demasiados intentos fallidos. Bloqueo temporal de ${remainingLockSec}s.`,
      },
      nextRecord: {
        ...record,
        failedAttempts: 0,
        lockoutCount: nextLockoutCount,
        lockedUntilMs,
        updatedAt: nowMs,
      },
    };
  }

  const attemptsLeft = MAX_FAILED_ATTEMPTS - nextFailures;
  return {
    result: {
      ok: false,
      locked: false,
      remainingLockSec: 0,
      attemptsLeft,
      error: `PIN incorrecto. Te quedan ${attemptsLeft} intento${attemptsLeft === 1 ? '' : 's'}.`,
    },
    nextRecord: {
      ...record,
      failedAttempts: nextFailures,
      updatedAt: nowMs,
    },
  };
}

// ===================== BROWSER PERSISTENCE HELPERS =====================

export function getStoredPinRecord(): PinLockRecord | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(PIN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PinLockRecord;
    if (!parsed || typeof parsed.salt !== 'string' || typeof parsed.hash !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function isPinEnabled(): boolean {
  return Boolean(getStoredPinRecord());
}

export async function enablePinLock(pin: string): Promise<void> {
  const record = await createPinRecord(pin);
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(PIN_STORAGE_KEY, JSON.stringify(record));
  }
}

export function disablePinLock(): void {
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem(PIN_STORAGE_KEY);
  }
}

export async function verifyStoredPin(pin: string): Promise<PinCheckResult> {
  const record = getStoredPinRecord();
  if (!record) {
    return { ok: true, locked: false, remainingLockSec: 0, attemptsLeft: MAX_FAILED_ATTEMPTS };
  }
  const { result, nextRecord } = await evaluatePinAttempt(record, pin);
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(PIN_STORAGE_KEY, JSON.stringify(nextRecord));
  }
  return result;
}
