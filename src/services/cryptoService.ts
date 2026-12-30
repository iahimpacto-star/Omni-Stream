/**
 * Zero-Knowledge E2EE Cryptography Service (Web Crypto API)
 * - Sync encryption: PBKDF2 (SHA-256, 310,000 iterations, 16-byte random salt) -> AES-GCM-256
 * - Key persistence: Non-extractable CryptoKey (`extractable: false`) inside dedicated IndexedDB store
 * - TV QR Pairing: Ephemeral ECDH P-256 + HKDF-SHA256 -> AES-GCM-256
 * - Encrypted Backups: PBKDF2 (310,000 iterations) + AES-GCM-256 JSON envelope
 */

export const E2EE_PBKDF2_ITERATIONS = 310_000;
const KEYSTORE_DB_NAME = 'omnistream_e2ee_keystore';
const KEYSTORE_DB_VERSION = 1;
const KEYSTORE_STORE = 'sync_keys';
const ACTIVE_KEY_RECORD_ID = 'active_sync_key';
const DEVICE_ID_STORAGE_KEY = 'omnistream_device_id_v1';

export interface EncryptedEnvelope {
  version: 1;
  salt: string; // base64 (16 bytes)
  iv: string; // base64 (12 bytes)
  ciphertext: string; // base64
  updated_at: string;
  device_id: string;
}

export interface EncryptedBackupEnvelope {
  format: 'omnistream-encrypted-backup';
  version: 1;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
  exportedAt: string;
}

export interface StoredKeyRecord {
  id: string;
  key: CryptoKey; // extractable: false
  salt: string; // base64
  userId?: string;
  createdAt: number;
}

export interface TvPairingKeyPair {
  privateKey: CryptoKey;
  publicKeyJwk: JsonWebKey;
}

interface EcdhSealedPayload {
  v: 1;
  epk: JsonWebKey;
  iv: string;
  ct: string;
}

// In-memory reference for fast encryption/decryption; cleared on signOut()
let memoryKeyRecord: StoredKeyRecord | null = null;

function getWebCrypto(): Crypto {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle) {
    return globalThis.crypto;
  }
  throw new Error('Web Crypto API no está disponible en este entorno.');
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = (b64 || '').replace(/\s+/g, '');
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(clean, 'base64'));
  }
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function randomBytes(length: number): Uint8Array {
  const buf = new Uint8Array(length);
  getWebCrypto().getRandomValues(buf);
  return buf;
}

export function getOrCreateDeviceId(): string {
  if (typeof localStorage === 'undefined') {
    return `dev-${bytesToBase64(randomBytes(9)).replace(/[^a-zA-Z0-9]/g, '').slice(0, 12)}`;
  }
  const existing = localStorage.getItem(DEVICE_ID_STORAGE_KEY);
  if (existing && existing.length >= 8) return existing;
  const created = `dev-${bytesToBase64(randomBytes(12)).replace(/[^a-zA-Z0-9]/g, '').slice(0, 16)}`;
  localStorage.setItem(DEVICE_ID_STORAGE_KEY, created);
  return created;
}

// ===================== INDEXEDDB KEYSTORE =====================

function isIdbAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openKeystoreDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(KEYSTORE_DB_NAME, KEYSTORE_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(KEYSTORE_STORE)) {
        db.createObjectStore(KEYSTORE_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('No se pudo abrir el almacén seguro IndexedDB.'));
  });
}

export async function saveNonExtractableKeyRecord(record: Omit<StoredKeyRecord, 'id'>): Promise<void> {
  const fullRecord: StoredKeyRecord = { ...record, id: ACTIVE_KEY_RECORD_ID };
  memoryKeyRecord = fullRecord;
  if (!isIdbAvailable()) return;
  try {
    const db = await openKeystoreDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(KEYSTORE_STORE, 'readwrite');
      tx.objectStore(KEYSTORE_STORE).put(fullRecord);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Keep memoryKeyRecord active if private mode restricts IDB
  }
}

export async function loadNonExtractableKeyRecord(expectedUserId?: string): Promise<StoredKeyRecord | null> {
  if (memoryKeyRecord) {
    if (!expectedUserId || !memoryKeyRecord.userId || memoryKeyRecord.userId === expectedUserId) {
      return memoryKeyRecord;
    }
  }
  if (!isIdbAvailable()) return null;
  try {
    const db = await openKeystoreDb();
    const stored = await new Promise<StoredKeyRecord | null>((resolve) => {
      const tx = db.transaction(KEYSTORE_STORE, 'readonly');
      const req = tx.objectStore(KEYSTORE_STORE).get(ACTIVE_KEY_RECORD_ID);
      req.onsuccess = () => resolve((req.result as StoredKeyRecord) || null);
      req.onerror = () => resolve(null);
    });
    if (!stored || !stored.key) return null;
    if (expectedUserId && stored.userId && stored.userId !== expectedUserId) {
      return null;
    }
    memoryKeyRecord = stored;
    return stored;
  } catch {
    return null;
  }
}

export async function clearStoredE2eeKey(): Promise<void> {
  memoryKeyRecord = null;
  if (!isIdbAvailable()) return;
  try {
    const db = await openKeystoreDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(KEYSTORE_STORE, 'readwrite');
      tx.objectStore(KEYSTORE_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

export function getInMemorySyncKeyStatus(): { hasKey: boolean; salt?: string } {
  return {
    hasKey: Boolean(memoryKeyRecord?.key),
    salt: memoryKeyRecord?.salt,
  };
}

// ===================== PBKDF2 + AES-GCM SYNC CRYPTO =====================

/**
 * Derives an AES-GCM-256 CryptoKey from a user master passphrase and 16-byte salt
 * using PBKDF2-HMAC-SHA256 with 310,000 iterations.
 */
export async function deriveSyncKeyFromPassphrase(
  passphrase: string,
  saltBytes: Uint8Array,
  options: { extractable?: boolean; iterations?: number } = {}
): Promise<CryptoKey> {
  const { subtle } = getWebCrypto();
  const encoder = new TextEncoder();
  const baseKey = await subtle.importKey(
    'raw',
    encoder.encode(passphrase),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );

  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes as BufferSource,
      iterations: options.iterations ?? E2EE_PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    Boolean(options.extractable),
    ['encrypt', 'decrypt']
  );
}

/**
 * Initializes or unlocks E2EE sync key from passphrase and persists it as
 * a non-extractable CryptoKey (`extractable: false`) in IndexedDB.
 */
export async function setupMasterPassphraseKey(
  passphrase: string,
  options: { existingSaltB64?: string; userId?: string } = {}
): Promise<StoredKeyRecord> {
  const saltBytes = options.existingSaltB64 ? base64ToBytes(options.existingSaltB64) : randomBytes(16);
  const saltB64 = bytesToBase64(saltBytes);
  const key = await deriveSyncKeyFromPassphrase(passphrase, saltBytes, { extractable: false });
  const record: StoredKeyRecord = {
    id: ACTIVE_KEY_RECORD_ID,
    key,
    salt: saltB64,
    userId: options.userId,
    createdAt: Date.now(),
  };
  await saveNonExtractableKeyRecord(record);
  return record;
}

/**
 * Derives raw 32-byte key material ephemerally in RAM solely for sealing with the TV's
 * ECDH public key during QR pairing approval, without making the stored key extractable.
 */
export async function deriveRawSyncKeyForTvTransfer(
  passphrase: string,
  saltB64: string
): Promise<{ rawKeyB64: string; saltB64: string }> {
  const { subtle } = getWebCrypto();
  const saltBytes = base64ToBytes(saltB64);
  const extractableKey = await deriveSyncKeyFromPassphrase(passphrase, saltBytes, { extractable: true });
  const rawBuffer = await subtle.exportKey('raw', extractableKey);
  const rawBytes = new Uint8Array(rawBuffer);
  const rawKeyB64 = bytesToBase64(rawBytes);
  // Zero temporary buffer
  rawBytes.fill(0);
  return { rawKeyB64, saltB64 };
}

/**
 * Imports raw 32-byte AES-GCM key received from TV QR pairing and stores it
 * strictly with `extractable: false` in IndexedDB.
 */
export async function importReceivedSyncKeyNonExtractable(
  rawKeyB64: string,
  saltB64: string,
  userId?: string
): Promise<StoredKeyRecord> {
  const { subtle } = getWebCrypto();
  const rawBytes = base64ToBytes(rawKeyB64);
  try {
    const key = await subtle.importKey(
      'raw',
      rawBytes as BufferSource,
      { name: 'AES-GCM', length: 256 },
      false, // non-extractable
      ['encrypt', 'decrypt']
    );
    const record: StoredKeyRecord = {
      id: ACTIVE_KEY_RECORD_ID,
      key,
      salt: saltB64,
      userId,
      createdAt: Date.now(),
    };
    await saveNonExtractableKeyRecord(record);
    return record;
  } finally {
    rawBytes.fill(0);
  }
}

export async function encryptWithSyncKey<T>(
  payload: T,
  key: CryptoKey,
  saltB64: string,
  deviceId = getOrCreateDeviceId()
): Promise<EncryptedEnvelope> {
  const { subtle } = getWebCrypto();
  const iv = randomBytes(12);
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const cipherBuffer = await subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, plaintext);

  return {
    version: 1,
    salt: saltB64,
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(cipherBuffer)),
    updated_at: new Date().toISOString(),
    device_id: deviceId,
  };
}

export async function decryptWithSyncKey<T>(envelope: EncryptedEnvelope, key: CryptoKey): Promise<T> {
  const { subtle } = getWebCrypto();
  const iv = base64ToBytes(envelope.iv);
  const ciphertext = base64ToBytes(envelope.ciphertext);
  const plainBuffer = await subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    ciphertext as BufferSource
  );
  const jsonText = new TextDecoder().decode(plainBuffer);
  return JSON.parse(jsonText) as T;
}

// ===================== ECDH P-256 TV QR PAIRING CRYPTO =====================

const PAIRING_HKDF_INFO = new TextEncoder().encode('omnistream-tv-pair-v1');
const PAIRING_HKDF_SALT = new TextEncoder().encode('omnistream-ecdh-p256-salt');

export async function generateTvPairingKeyPair(): Promise<TvPairingKeyPair> {
  const { subtle } = getWebCrypto();
  const kp = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const publicKeyJwk = await subtle.exportKey('jwk', kp.publicKey);
  return {
    privateKey: kp.privateKey,
    publicKeyJwk: {
      kty: publicKeyJwk.kty,
      crv: publicKeyJwk.crv,
      x: publicKeyJwk.x,
      y: publicKeyJwk.y,
    },
  };
}

async function derivePairingAesKey(privateKey: CryptoKey, peerPublicKey: CryptoKey): Promise<CryptoKey> {
  const { subtle } = getWebCrypto();
  const sharedBits = await subtle.deriveBits({ name: 'ECDH', public: peerPublicKey }, privateKey, 256);
  const hkdfKey = await subtle.importKey('raw', sharedBits, { name: 'HKDF' }, false, ['deriveKey']);
  return subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: PAIRING_HKDF_SALT,
      info: PAIRING_HKDF_INFO,
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * Encrypts a JSON object using the TV's ECDH P-256 public JWK (ephemeral sender key + HKDF + AES-GCM-256).
 */
export async function sealPayloadForTvPublicKey<T>(payload: T, tvPublicKeyJwk: JsonWebKey): Promise<string> {
  const { subtle } = getWebCrypto();
  const tvPublicKey = await subtle.importKey(
    'jwk',
    tvPublicKeyJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const ephemeral = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const epk = await subtle.exportKey('jwk', ephemeral.publicKey);
  const aesKey = await derivePairingAesKey(ephemeral.privateKey, tvPublicKey);
  const iv = randomBytes(12);
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const ctBuf = await subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, aesKey, plaintext);

  const sealed: EcdhSealedPayload = {
    v: 1,
    epk: { kty: epk.kty, crv: epk.crv, x: epk.x, y: epk.y },
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(ctBuf)),
  };
  return JSON.stringify(sealed);
}

/**
 * Decrypts an ECDH-sealed payload on the TV using its ephemeral private key held only in RAM.
 */
export async function openSealedPayloadWithTvPrivateKey<T>(
  sealedText: string,
  tvPrivateKey: CryptoKey
): Promise<T> {
  const { subtle } = getWebCrypto();
  const parsed = JSON.parse(sealedText) as EcdhSealedPayload;
  if (!parsed || parsed.v !== 1 || !parsed.epk || !parsed.iv || !parsed.ct) {
    throw new Error('Payload cifrado de emparejamiento inválido.');
  }
  const peerPub = await subtle.importKey(
    'jwk',
    parsed.epk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const aesKey = await derivePairingAesKey(tvPrivateKey, peerPub);
  const iv = base64ToBytes(parsed.iv);
  const ct = base64ToBytes(parsed.ct);
  const plainBuf = await subtle.decrypt({ name: 'AES-GCM', iv: iv as BufferSource }, aesKey, ct as BufferSource);
  return JSON.parse(new TextDecoder().decode(plainBuf)) as T;
}

// ===================== ENCRYPTED JSON BACKUP =====================

export async function encryptBackupWithPassword<T>(
  data: T,
  password: string,
  iterations = E2EE_PBKDF2_ITERATIONS
): Promise<EncryptedBackupEnvelope> {
  if (!password || password.length < 6) {
    throw new Error('La contraseña del backup cifrado debe tener al menos 6 caracteres.');
  }
  const { subtle } = getWebCrypto();
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await deriveSyncKeyFromPassphrase(password, salt, { extractable: false, iterations });
  const plaintext = new TextEncoder().encode(JSON.stringify(data));
  const ctBuf = await subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, plaintext);

  return {
    format: 'omnistream-encrypted-backup',
    version: 1,
    kdf: 'PBKDF2-SHA256',
    iterations,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ctBuf)),
    exportedAt: new Date().toISOString(),
  };
}

export async function decryptBackupWithPassword<T>(
  envelope: EncryptedBackupEnvelope,
  password: string
): Promise<T> {
  if (!envelope || envelope.format !== 'omnistream-encrypted-backup' || envelope.version !== 1) {
    throw new Error('Formato de backup cifrado no reconocido.');
  }
  const { subtle } = getWebCrypto();
  const salt = base64ToBytes(envelope.salt);
  const iv = base64ToBytes(envelope.iv);
  const ct = base64ToBytes(envelope.ciphertext);
  const key = await deriveSyncKeyFromPassphrase(password, salt, {
    extractable: false,
    iterations: envelope.iterations || E2EE_PBKDF2_ITERATIONS,
  });
  const plainBuf = await subtle.decrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, ct as BufferSource);
  return JSON.parse(new TextDecoder().decode(plainBuf)) as T;
}

export function isEncryptedBackupPayload(raw: unknown): raw is EncryptedBackupEnvelope {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  return (
    obj.format === 'omnistream-encrypted-backup' &&
    obj.version === 1 &&
    typeof obj.salt === 'string' &&
    typeof obj.iv === 'string' &&
    typeof obj.ciphertext === 'string'
  );
}
