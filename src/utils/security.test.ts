import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCredentialFreeBackup,
  mergeContinueWatchingProgress,
} from '../services/cloudSyncService';
import {
  bytesToBase64,
  decryptBackupWithPassword,
  decryptWithSyncKey,
  deriveSyncKeyFromPassphrase,
  encryptBackupWithPassword,
  encryptWithSyncKey,
  generateTvPairingKeyPair,
  isEncryptedBackupPayload,
  openSealedPayloadWithTvPrivateKey,
  randomBytes,
  sealPayloadForTvPublicKey,
} from '../services/cryptoService';
import {
  disablePinLock,
  enablePinLock,
  getStoredPinRecord,
  isPinEnabled,
  verifyStoredPin,
} from '../services/pinLockService';
import { detectPlatformMode } from './platformDetector';
import {
  MAX_M3U_BYTES,
  MAX_XMLTV_BYTES,
  sanitizeExternalUrl,
  validateM3uPayloadSize,
  validateXmltvPayload,
} from './sanitizer';
import {
  buildSafeProxiedUrl,
  getSourceUnencryptedHttpWarning,
  isUnencryptedHttpUrl,
  validateCorsProxyUrl,
  validateUrlForContext,
} from './urlPolicy';
import type { PersistedState, WatchProgress } from '../types/media';

// Minimal localStorage shim for Node tests
const memoryStorage = new Map<string, string>();
if (typeof globalThis.localStorage === 'undefined') {
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (k: string) => (memoryStorage.has(k) ? memoryStorage.get(k)! : null),
      setItem: (k: string, v: string) => memoryStorage.set(k, String(v)),
      removeItem: (k: string) => memoryStorage.delete(k),
      clear: () => memoryStorage.clear(),
    },
    configurable: true,
  });
}

test('urlPolicy enforces HTTPS for Supabase, TMDB, Cinemeta, and Stremio, while allowing HTTP only on IPTV media', () => {
  assert.equal(validateUrlForContext('https://abc.supabase.co', 'supabase').allowed, true);
  assert.equal(validateUrlForContext('http://abc.supabase.co', 'supabase').allowed, false);
  assert.equal(validateUrlForContext('http://addon.example.com/manifest.json', 'stremio').allowed, false);
  assert.equal(validateUrlForContext('https://addon.example.com/manifest.json', 'stremio').allowed, true);
  assert.equal(validateUrlForContext('http://iptv.provider.net:8080/live/ch1.m3u8', 'iptv_stream').allowed, true);
  assert.equal(isUnencryptedHttpUrl('http://iptv.provider.net:8080/live/ch1.m3u8'), true);
  assert.equal(isUnencryptedHttpUrl('https://iptv.provider.net/live/ch1.m3u8'), false);
});

test('urlPolicy blocks public CORS proxies on credentialed requests and forbids HTTP proxies', () => {
  const pubWithCreds = validateCorsProxyUrl('https://corsproxy.io/?url=', { hasCredentials: true });
  assert.equal(pubWithCreds.allowed, false);

  const httpProxy = validateCorsProxyUrl('http://my-proxy.local/?url=', { hasCredentials: false });
  assert.equal(httpProxy.allowed, false);

  const privateHttpsProxy = validateCorsProxyUrl('https://proxy.my-domain.com/?url=', { hasCredentials: true });
  assert.equal(privateHttpsProxy.allowed, true);

  const built = buildSafeProxiedUrl(
    'https://plex.my-domain.com:32400/library/sections',
    'https://api.allorigins.win/raw?url=',
    { hasCredentials: true }
  );
  assert.ok(built.blockedReason);
});

test('getSourceUnencryptedHttpWarning flags HTTP IPTV and Xtream sources', () => {
  assert.equal(
    getSourceUnencryptedHttpWarning({
      type: 'iptv',
      xtreamServer: 'http://server.example:8080',
    }),
    true
  );
  assert.equal(
    getSourceUnencryptedHttpWarning({
      type: 'plex',
      serverUrl: 'https://plex.example.com:32400',
    }),
    false
  );
});

test('sanitizer enforces protocol allowlist, M3U/XMLTV size caps, and rejects XML DOCTYPE/ENTITY', () => {
  assert.equal(sanitizeExternalUrl('javascript:alert(1)'), undefined);
  assert.equal(sanitizeExternalUrl('data:text/html,<script>alert(1)</script>'), undefined);
  assert.equal(sanitizeExternalUrl('https://www.youtube.com/watch?v=123'), 'https://www.youtube.com/watch?v=123');

  assert.equal(validateM3uPayloadSize('#EXTM3U\n').ok, true);
  assert.equal(MAX_M3U_BYTES, 200 * 1024 * 1024);
  assert.equal(MAX_XMLTV_BYTES, 120 * 1024 * 1024);

  const xxeXml = '<?xml version="1.0"?><!DOCTYPE tv [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><tv></tv>';
  assert.equal(validateXmltvPayload(xxeXml).ok, false);
  assert.equal(
    validateXmltvPayload(
      '<tv><programme start="20260101000000" stop="20260101010000" channel="1"><title>OK</title></programme></tv>'
    ).ok,
    true
  );
});

test('platformDetector accurately distinguishes Google TV, Android Mobile, Desktop, and manual overrides', () => {
  const nativeTv = detectPlatformMode({
    isNativeCapacitor: true,
    nativeIsTvSignal: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 12; Chromecast)',
    viewportWidth: 1920,
    viewportHeight: 1080,
    hasCoarsePointer: false,
    maxTouchPoints: 0,
    override: 'auto',
  });
  assert.equal(nativeTv.mode, 'tv');

  const mobile = detectPlatformMode({
    isNativeCapacitor: false,
    nativeIsTvSignal: false,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile',
    viewportWidth: 390,
    viewportHeight: 844,
    hasCoarsePointer: true,
    maxTouchPoints: 5,
    override: 'auto',
  });
  assert.equal(mobile.mode, 'mobile');

  const desktopOverriddenToTv = detectPlatformMode({
    isNativeCapacitor: false,
    nativeIsTvSignal: false,
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0',
    viewportWidth: 1440,
    viewportHeight: 900,
    hasCoarsePointer: false,
    maxTouchPoints: 0,
    override: 'tv',
  });
  assert.equal(desktopOverriddenToTv.mode, 'tv');
  assert.equal(desktopOverriddenToTv.detectedMode, 'desktop');
});

test('cryptoService PBKDF2 + AES-GCM-256 round-trips vault data and rejects wrong passphrase', async () => {
  const saltBytes = randomBytes(16);
  const saltB64 = bytesToBase64(saltBytes);
  const key = await deriveSyncKeyFromPassphrase('MiFraseMaestraSegura2026!', saltBytes, {
    extractable: false,
  });
  const sample = { profiles: [{ id: 'p1', name: 'Principal' }], secret: 'plex-token-xyz' };
  const envelope = await encryptWithSyncKey(sample, key, saltB64, 'dev-1');

  assert.equal(envelope.version, 1);
  assert.notEqual(envelope.ciphertext, JSON.stringify(sample));

  const decrypted = await decryptWithSyncKey<typeof sample>(envelope, key);
  assert.deepEqual(decrypted, sample);

  const wrongKey = await deriveSyncKeyFromPassphrase('OtraFraseIncorrecta!', saltBytes, {
    extractable: false,
  });
  await assert.rejects(() => decryptWithSyncKey(envelope, wrongKey));
});

test('cryptoService ECDH P-256 + HKDF-SHA256 + AES-GCM TV pairing seals and opens payloads', async () => {
  const tvKeys = await generateTvPairingKeyPair();
  const payload = { token_hash: 'tv_magic_hash_123', email: 'user@example.com' };

  const sealed = await sealPayloadForTvPublicKey(payload, tvKeys.publicKeyJwk);
  const opened = await openSealedPayloadWithTvPrivateKey<typeof payload>(sealed, tvKeys.privateKey);
  assert.deepEqual(opened, payload);

  // Another TV keypair must NOT be able to decrypt it
  const otherTv = await generateTvPairingKeyPair();
  await assert.rejects(() => openSealedPayloadWithTvPrivateKey(sealed, otherTv.privateKey));
});

test('cryptoService password-protected backup round-trips cleanly', async () => {
  const backupData = { settings: { appName: 'OmniStream' }, sources: [{ id: 's1', plexToken: 'secret' }] };
  const doc = await encryptBackupWithPassword(backupData, 'BackupSecret99', 10_000);
  assert.equal(isEncryptedBackupPayload(doc), true);

  const restored = await decryptBackupWithPassword<typeof backupData>(doc, 'BackupSecret99');
  assert.deepEqual(restored, backupData);

  await assert.rejects(() => decryptBackupWithPassword(doc, 'WrongPass'));
});

test('pinLockService hashes 4-digit PIN with PBKDF2 and enforces progressive lockout after 5 failures', async () => {
  memoryStorage.clear();
  assert.equal(isPinEnabled(), false);

  await enablePinLock('2580');
  assert.equal(isPinEnabled(), true);

  const ok = await verifyStoredPin('2580');
  assert.equal(ok.ok, true);

  // 5 wrong attempts trigger progressive lockout
  for (let i = 0; i < 5; i++) {
    const fail = await verifyStoredPin('9999');
    assert.equal(fail.ok, false);
  }
  const stored = getStoredPinRecord();
  assert.ok(stored && stored.lockedUntilMs > Date.now());

  const blockedEvenIfCorrect = await verifyStoredPin('2580');
  assert.equal(blockedEvenIfCorrect.ok, false);
  assert.equal(blockedEvenIfCorrect.locked, true);

  disablePinLock();
  assert.equal(isPinEnabled(), false);
});

test('cloudSyncService merges Continue Watching conflicts intelligently and strips credentials in layout-only backup', () => {
  const local: Record<string, WatchProgress> = {
    tt1: { mediaId: 'tt1', sourceId: 'plex-1', currentTimeSec: 1200, durationSec: 3600, updatedAt: 1000 },
    tt2: {
      mediaId: 'tt2',
      sourceId: 'plex-1',
      episodeId: 's1e2',
      currentTimeSec: 200,
      durationSec: 2400,
      updatedAt: 5000,
    },
  };
  const remote: Record<string, WatchProgress> = {
    tt1: { mediaId: 'tt1', sourceId: 'plex-1', currentTimeSec: 900, durationSec: 3600, updatedAt: 2000 },
    tt2: {
      mediaId: 'tt2',
      sourceId: 'plex-1',
      episodeId: 's1e1',
      currentTimeSec: 2200,
      durationSec: 2400,
      updatedAt: 3000,
    },
    tt3: { mediaId: 'tt3', sourceId: 'plex-1', currentTimeSec: 600, durationSec: 3000, updatedAt: 4000 },
  };

  const merged = mergeContinueWatchingProgress(local, remote);
  assert.equal(merged.tt1.currentTimeSec, 1200); // furthest progress on same movie
  assert.equal(merged.tt2.episodeId, 's1e2'); // newer episode wins
  assert.equal(merged.tt3.currentTimeSec, 600); // remote-only entry preserved

  const fakeState = {
    version: 3,
    settings: {
      appName: 'OmniStream',
      corsProxyUrl: 'https://private-proxy.example/?url=',
      tmdbApiKey: 'SUPER_SECRET_TMDB_KEY',
      region: 'ES',
      language: 'es-ES',
      showDemoCatalog: true,
      hideEmptyGroups: false,
      hideDuplicateChannels: false,
      channelSortMode: 'default',
      groupSortMode: 'default',
      sourcePriority: ['plex', 'catalog', 'stremio', 'iptv'],
      preferredStreamFormat: 'auto',
      defaultEpgOffsetHours: 0,
    },
    activeProfileId: 'p1',
    profiles: [],
    sources: [
      {
        id: 'plex-1',
        type: 'plex',
        name: 'Plex Casa',
        enabled: true,
        createdAt: 1,
        serverUrl: 'https://plex.secret.com',
        plexToken: 'SECRET_PLEX_TOKEN',
      },
      {
        id: 'iptv-1',
        type: 'iptv',
        name: 'Mi IPTV',
        enabled: true,
        createdAt: 2,
        xtreamServer: 'http://secret.iptv:8080',
        xtreamUser: 'secret_user',
        xtreamPass: 'secret_pass',
      },
    ],
    customMedia: [],
    customChannels: [],
    customEpg: [],
    channelOrder: ['ch-1'],
    groupOrder: ['Cine'],
    channelCustomizations: {},
    groupCustomizations: {},
    favoriteChannelLists: [],
  } as unknown as PersistedState;

  const safeBackup = JSON.stringify(buildCredentialFreeBackup(fakeState));
  assert.equal(safeBackup.includes('SUPER_SECRET_TMDB_KEY'), false);
  assert.equal(safeBackup.includes('SECRET_PLEX_TOKEN'), false);
  assert.equal(safeBackup.includes('secret_user'), false);
  assert.equal(safeBackup.includes('secret_pass'), false);
  assert.equal(safeBackup.includes('Plex Casa'), true);
});
