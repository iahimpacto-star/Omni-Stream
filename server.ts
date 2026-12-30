import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createIptvProxyRouter } from './server/iptvProxy.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);

  const port = Number(process.env.PORT) || 3000;
  const distDir = path.resolve(__dirname, 'dist');
  const distIndex = path.join(distDir, 'index.html');
  const isProd = process.env.NODE_ENV === 'production' || (process.env.NODE_ENV !== 'development' && fs.existsSync(distIndex));

  // Mount server-side IPTV proxy FIRST so it works identically in Dev Preview AND Published/Shared Web
  app.use('/api/iptv', createIptvProxyRouter());

  // All-in-one native Android APK delivery endpoint:
  // Serves a bundled public/OmniStream-Universal-TV-Mobile.apk if present, or redirects to ANDROID_APK_URL / saved GitHub Releases URL.
  const apkConfigPath = path.resolve(__dirname, '.omnistream-apk-config.json');

  const normalizeApkDownloadUrl = (input: string): string | null => {
    const raw = (input || '').trim();
    if (!raw || raw.length > 500) return null;
    if (/^https:\/\/.+\.apk(\?.*)?$/i.test(raw)) {
      return raw;
    }
    const ghUrlMatch = raw.match(/^https?:\/\/github\.com\/([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)(?:\/.*)?$/i);
    if (ghUrlMatch) {
      const owner = ghUrlMatch[1];
      const repo = ghUrlMatch[2].replace(/\.git$/i, '');
      return `https://github.com/${owner}/${repo}/releases/download/latest-apk/OmniStream-Universal-TV-Mobile.apk`;
    }
    const slugMatch = raw.match(/^([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)$/);
    if (slugMatch) {
      return `https://github.com/${slugMatch[1]}/${slugMatch[2]}/releases/download/latest-apk/OmniStream-Universal-TV-Mobile.apk`;
    }
    return null;
  };

  let runtimeApkRedirectUrl: string | null = (() => {
    try {
      if (fs.existsSync(apkConfigPath)) {
        const parsed = JSON.parse(fs.readFileSync(apkConfigPath, 'utf8')) as { url?: string };
        return normalizeApkDownloadUrl(parsed.url || '');
      }
    } catch {
      // ignore malformed local config
    }
    return null;
  })();

  const DEFAULT_GITHUB_APK_URL =
    'https://github.com/iahimpacto-star/Omni-Stream/releases/download/latest-apk/OmniStream-Universal-TV-Mobile.apk';

  const resolveServerApkSource = (): { mode: 'file'; filePath: string } | { mode: 'redirect'; url: string } | null => {
    const candidates = [
      path.resolve(__dirname, 'public', 'OmniStream-Universal-TV-Mobile.apk'),
      path.resolve(distDir, 'OmniStream-Universal-TV-Mobile.apk'),
    ];
    for (const filePath of candidates) {
      if (fs.existsSync(filePath)) {
        return { mode: 'file', filePath };
      }
    }
    const envUrl = normalizeApkDownloadUrl(process.env.ANDROID_APK_URL || process.env.VITE_ANDROID_APK_URL || '');
    if (envUrl) {
      return { mode: 'redirect', url: envUrl };
    }
    if (runtimeApkRedirectUrl) {
      return { mode: 'redirect', url: runtimeApkRedirectUrl };
    }
    return { mode: 'redirect', url: DEFAULT_GITHUB_APK_URL };
  };

  app.get('/api/android-apk/status', (_req, res) => {
    const src = resolveServerApkSource();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      available: Boolean(src),
      mode: src ? src.mode : 'unbuilt',
      downloadUrl: src ? '/api/android-apk' : null,
      resolvedUrl: src && src.mode === 'redirect' ? src.url : null,
    });
  });

  app.post('/api/android-apk/config', express.json({ limit: '4kb' }), (req, res) => {
    const source = typeof req.body?.source === 'string' ? req.body.source : '';
    const normalized = normalizeApkDownloadUrl(source);
    if (!normalized) {
      res.status(400).json({
        ok: false,
        error: 'Introduce un repositorio GitHub válido (usuario/repo) o una URL HTTPS terminada en .apk.',
      });
      return;
    }
    runtimeApkRedirectUrl = normalized;
    try {
      fs.writeFileSync(apkConfigPath, JSON.stringify({ url: normalized, updatedAt: new Date().toISOString() }, null, 2), 'utf8');
    } catch {
      // Keep in-memory config even if filesystem is read-only
    }
    res.json({ ok: true, downloadUrl: '/api/android-apk', resolvedUrl: normalized });
  });

  app.get('/api/android-apk', (_req, res) => {
    const src = resolveServerApkSource();
    if (!src) {
      res.status(404).json({
        ok: false,
        error: 'APK nativo aún no compilado en este servidor. Compílalo con GitHub Actions y enlaza tu repositorio.',
      });
      return;
    }
    if (src.mode === 'file') {
      res.setHeader('Content-Type', 'application/vnd.android.package-archive');
      res.setHeader('Content-Disposition', 'attachment; filename="OmniStream-Universal-TV-Mobile.apk"');
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(src.filePath);
      return;
    }
    res.redirect(302, src.url);
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(
      express.static(distDir, {
        index: false,
        maxAge: '1h',
      })
    );
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(distIndex);
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(
      `[OmniStream Server] Listening on http://0.0.0.0:${port} (${isProd ? 'production' : 'development'} · /api/iptv proxy active)`
    );
  });
}

startServer().catch((err) => {
  console.error('[OmniStream Server] Fatal startup error:', err);
  process.exit(1);
});
