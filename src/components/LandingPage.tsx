import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Download,
  ExternalLink,
  Layers,
  Play,
  Radio,
  Smartphone,
  Tv,
} from 'lucide-react';
import heroVisual from '../assets/images/omnistream_tv_mobile_hero_1798625183255.jpg';
import {
  AndroidApkModal,
  checkServerBundledApk,
  getSavedAndroidApkUrl,
} from './AndroidApkModal';

interface LandingPageProps {
  onEnterWebPreview: () => void;
}

export const LandingPage: React.FC<LandingPageProps> = ({ onEnterWebPreview }) => {
  const [apkModalOpen, setApkModalOpen] = useState(false);
  const [directApkUrl, setDirectApkUrl] = useState<string>(() => getSavedAndroidApkUrl());

  useEffect(() => {
    let active = true;
    void checkServerBundledApk().then((serverUrl) => {
      if (!active) return;
      setDirectApkUrl(serverUrl || getSavedAndroidApkUrl());
    });
    return () => {
      active = false;
    };
  }, [apkModalOpen]);

  return (
    <div className="min-h-screen bg-[#090B10] text-slate-100 selection:bg-sky-500/30 selection:text-white">
      {/* Subtle top obsidian illumination */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-x-0 top-0 h-[520px] z-0"
        style={{
          background:
            'radial-gradient(ellipse 70% 50% at 50% -15%, rgba(56, 189, 248, 0.16) 0%, rgba(15, 23, 42, 0.08) 52%, transparent 80%)',
        }}
      />

      {/* Top Navigation — 3 balanced zones */}
      <header className="sticky top-0 z-40 border-b border-white/[0.07] bg-[#090B10]/85 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-8">
          <a
            href="#inicio"
            className="inline-flex items-center gap-2.5 text-white hover:opacity-90 transition-opacity shrink-0"
          >
            <span className="w-7 h-7 rounded-lg bg-white text-[#090B10] flex items-center justify-center">
              <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
            </span>
            <span className="font-display text-base font-bold tracking-tight">OmniStream</span>
          </a>

          <nav aria-label="Navegación principal" className="hidden md:flex items-center gap-7 text-sm text-slate-300">
            <a href="#inicio" className="hover:text-white transition-colors whitespace-nowrap">
              Qué es
            </a>
            <a href="#iptv" className="hover:text-white transition-colors whitespace-nowrap">
              IPTV tipo TiviMate
            </a>
            <a href="#instalacion" className="hover:text-white transition-colors whitespace-nowrap">
              Instalación
            </a>
            <a href="#preguntas" className="hover:text-white transition-colors whitespace-nowrap">
              Preguntas
            </a>
          </nav>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onEnterWebPreview}
              data-testid="landing-nav-open-web"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-white/15 hover:border-white/30 bg-white/[0.04] hover:bg-white/[0.08] text-slate-200 hover:text-white text-xs sm:text-sm font-medium transition-colors whitespace-nowrap cursor-pointer"
            >
              <span>Abrir Web</span>
            </button>
            <a
              href={directApkUrl}
              download="OmniStream-Universal-TV-Mobile.apk"
              target="_blank"
              rel="noopener noreferrer"
              data-testid="landing-nav-download-apk"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-white hover:bg-slate-200 text-[#090B10] text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>Descargar APK</span>
            </a>
          </div>
        </div>
      </header>

      <main className="relative z-10">
        {/* Hero Section */}
        <section id="inicio" className="max-w-6xl mx-auto px-5 sm:px-8 pt-12 sm:pt-16 pb-16 sm:pb-24">
          <div className="max-w-3xl space-y-6">
            <p className="text-xs font-medium tracking-wide uppercase text-sky-400">
              Web · Android Móvil · Android TV y Google TV
            </p>

            <h1 className="font-display text-[clamp(2.25rem,4.4vw,3.75rem)] font-bold tracking-tight leading-[1.06] text-white">
              Plex, IPTV y Stremio unificados en la web y en tu app Android.
            </h1>

            <p className="text-base sm:text-lg text-slate-300 leading-relaxed max-w-2xl">
              Usa OmniStream directamente desde esta web o descarga el APK para móvil Android y
              Google TV con conexión IPTV directa tipo TiviMate, guía EPG estilo Plex Live TV y
              reproducción automática en castellano priorizando Plex → IPTV → Stremio.
            </p>

            <div className="flex flex-wrap items-center gap-3.5 pt-2">
              <a
                href={directApkUrl}
                download="OmniStream-Universal-TV-Mobile.apk"
                target="_blank"
                rel="noopener noreferrer"
                data-testid="landing-hero-download-apk"
                className="inline-flex items-center gap-2.5 px-6 py-3.5 rounded-xl bg-white hover:bg-slate-200 text-[#090B10] text-sm font-bold transition-colors cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>Descargar APK para Android</span>
                <ExternalLink className="w-3.5 h-3.5 opacity-70" />
              </a>

              <button
                type="button"
                onClick={onEnterWebPreview}
                data-testid="landing-open-web-preview"
                className="inline-flex items-center gap-2 px-5 py-3.5 rounded-xl text-sm font-semibold text-white bg-white/[0.06] hover:bg-white/[0.12] border border-white/15 hover:border-white/30 transition-colors cursor-pointer"
              >
                <span>Abrir OmniStream Web</span>
                <ArrowRight className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => setApkModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-3 text-xs font-medium text-slate-400 hover:text-white transition-colors cursor-pointer"
              >
                <span>Opciones de descarga</span>
              </button>
            </div>

            <p className="text-xs text-slate-400 pt-1">
              Descarga directa desde la web: OmniStream-Universal-TV-Mobile.apk · Compatible con Android 8.0+, Android TV y Google TV
            </p>
          </div>

          {/* Dominant 16:9 Showcase Visual */}
          <div className="mt-10 sm:mt-14 rounded-2xl overflow-hidden border border-white/[0.08] bg-[#121620]">
            <img
              src={heroVisual}
              alt="OmniStream ejecutándose en un televisor OLED Google TV y en un teléfono Android"
              className="w-full aspect-video object-cover block"
            />
          </div>
        </section>

        {/* Asymmetric Bento Grid — Core Capabilities */}
        <section id="iptv" className="max-w-6xl mx-auto px-5 sm:px-8 py-16 sm:py-24 border-t border-white/[0.07]">
          <div className="max-w-2xl mb-12 space-y-3">
            <p className="text-xs font-medium tracking-wide uppercase text-sky-400">
              Motor nativo Android
            </p>
            <h2 className="font-display text-2xl sm:text-4xl font-bold tracking-tight text-white">
              Todo lo necesario para IPTV ya viene integrado dentro del APK.
            </h2>
            <p className="text-sm sm:text-base text-slate-400 leading-relaxed">
              Sin descargas manuales de archivos ni servidores intermedios. Instalas la aplicación,
              pegas tu enlace y empiezas a ver tus canales.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* 01 — Marquee capability (7 cols) */}
            <article className="lg:col-span-7 p-7 sm:p-8 rounded-2xl bg-[#10141F] border border-white/[0.08] flex flex-col justify-between gap-6">
              <div className="space-y-4">
                <div className="flex items-center justify-between text-xs font-mono text-slate-400">
                  <span>01</span>
                  <Radio className="w-4 h-4 text-sky-400" />
                </div>
                <h3 className="font-display text-xl sm:text-2xl font-bold text-white tracking-tight">
                  Conexión directa con tu IP, igual que TiviMate
                </h3>
                <p className="text-sm text-slate-300 leading-relaxed">
                  El APK utiliza red nativa de Android y un relay local interno en{' '}
                  <span className="font-mono text-slate-200">127.0.0.1</span> para abrir listas y
                  emisiones <span className="font-mono text-slate-200">http://</span> y{' '}
                  <span className="font-mono text-slate-200">https://</span> directamente con la
                  conexión de tu casa o datos móviles.
                </p>
              </div>
              <p className="text-xs text-slate-400 border-t border-white/[0.07] pt-4">
                MPEG-TS (.ts) · HLS (.m3u8) · Xtream Codes · Rotación automática de User-Agent
              </p>
            </article>

            {/* 02 — Auto EPG & Real Categories (5 cols) */}
            <article className="lg:col-span-5 p-7 sm:p-8 rounded-2xl bg-[#10141F] border border-white/[0.08] flex flex-col justify-between gap-6">
              <div className="space-y-4">
                <div className="flex items-center justify-between text-xs font-mono text-slate-400">
                  <span>02</span>
                  <Layers className="w-4 h-4 text-sky-400" />
                </div>
                <h3 className="font-display text-xl font-bold text-white tracking-tight">
                  Guía EPG automática y grupos reales
                </h3>
                <p className="text-sm text-slate-300 leading-relaxed">
                  Detecta automáticamente la guía de programación desde la cabecera{' '}
                  <span className="font-mono text-slate-200">url-tvg</span> de tu M3U o desde{' '}
                  <span className="font-mono text-slate-200">xmltv.php</span> en servidores Xtream,
                  resolviendo los nombres reales de cada categoría y canal.
                </p>
              </div>
              <p className="text-xs text-slate-400 border-t border-white/[0.07] pt-4">
                Zapping rápido · Agrupación 4K/FHD/HD · Puente EPG ↔ VOD · Recordatorios
              </p>
            </article>

            {/* 03 — Unified Cinema & Series (5 cols) */}
            <article className="lg:col-span-5 p-7 sm:p-8 rounded-2xl bg-[#10141F] border border-white/[0.08] flex flex-col justify-between gap-6">
              <div className="space-y-4">
                <div className="flex items-center justify-between text-xs font-mono text-slate-400">
                  <span>03</span>
                  <Smartphone className="w-4 h-4 text-sky-400" />
                </div>
                <h3 className="font-display text-xl font-bold text-white tracking-tight">
                  Prioridad Plex → IPTV → Stremio en castellano
                </h3>
                <p className="text-sm text-slate-300 leading-relaxed">
                  Unifica tus películas y series en una sola ficha sin duplicados, selecciona
                  automáticamente el audio en castellano de España con subtítulos desactivados por
                  defecto y hace cambio automático de fuente conservando el minuto exacto si una falla.
                </p>
              </div>
              <p className="text-xs text-slate-400 border-t border-white/[0.07] pt-4">
                Inicio personalizable (15 filas) · Sin IA · Cifrado local de credenciales
              </p>
            </article>

            {/* 04 — Universal Mobile + Google TV (7 cols) */}
            <article className="lg:col-span-7 p-7 sm:p-8 rounded-2xl bg-[#10141F] border border-white/[0.08] flex flex-col justify-between gap-6">
              <div className="space-y-4">
                <div className="flex items-center justify-between text-xs font-mono text-slate-400">
                  <span>04</span>
                  <Tv className="w-4 h-4 text-sky-400" />
                </div>
                <h3 className="font-display text-xl sm:text-2xl font-bold text-white tracking-tight">
                  Una única APK para teléfono Android y Google TV
                </h3>
                <p className="text-sm text-slate-300 leading-relaxed">
                  El mismo instalador adapta la interfaz automáticamente al dispositivo: navegación
                  táctil en móvil y control completo con mando D-Pad (subir/bajar canal, foco visible
                  y pantalla siempre activa durante el vídeo) en Android TV y Google TV.
                </p>
              </div>
              <p className="text-xs text-slate-400 border-t border-white/[0.07] pt-4">
                Memoria ampliada para listas grandes · Aceleración por hardware · Sin anuncios
              </p>
            </article>
          </div>
        </section>

        {/* Installation Steps */}
        <section id="instalacion" className="max-w-6xl mx-auto px-5 sm:px-8 py-16 sm:py-24 border-t border-white/[0.07]">
          <div className="max-w-2xl mb-12 space-y-3">
            <p className="text-xs font-medium tracking-wide uppercase text-sky-400">
              Instalación
            </p>
            <h2 className="font-display text-2xl sm:text-4xl font-bold tracking-tight text-white">
              Empieza a ver tus canales en tres pasos.
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            <div className="border-t border-white/15 pt-5 space-y-3">
              <div className="font-mono text-xs text-sky-400">01</div>
              <h3 className="font-display text-lg font-bold text-white">Descarga el APK</h3>
              <p className="text-sm text-slate-400 leading-relaxed">
                Descarga <span className="text-slate-200">OmniStream-Universal-TV-Mobile.apk</span>{' '}
                directamente en tu teléfono Android o pásalo a tu Google TV.
              </p>
            </div>

            <div className="border-t border-white/15 pt-5 space-y-3">
              <div className="font-mono text-xs text-sky-400">02</div>
              <h3 className="font-display text-lg font-bold text-white">Instala y abre</h3>
              <p className="text-sm text-slate-400 leading-relaxed">
                Permite la instalación de apps desconocidas la primera vez y abre OmniStream. Entras
                directamente en la app sin crear cuentas ni configurar proxies.
              </p>
            </div>

            <div className="border-t border-white/15 pt-5 space-y-3">
              <div className="font-mono text-xs text-sky-400">03</div>
              <h3 className="font-display text-lg font-bold text-white">Pega tu URL IPTV</h3>
              <p className="text-sm text-slate-400 leading-relaxed">
                Ve a <span className="text-slate-200">TV en Directo → Añadir lista IPTV</span>, pega
                tu enlace M3U o credenciales Xtream y pulsa Importar.
              </p>
            </div>
          </div>
        </section>

        {/* Concise FAQ */}
        <section id="preguntas" className="max-w-6xl mx-auto px-5 sm:px-8 py-16 sm:py-24 border-t border-white/[0.07]">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10">
            <div className="lg:col-span-4 space-y-3">
              <p className="text-xs font-medium tracking-wide uppercase text-sky-400">
                Preguntas frecuentes
              </p>
              <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white">
                Dudas habituales sobre el APK
              </h2>
            </div>

            <div className="lg:col-span-8 divide-y divide-white/[0.08] border-t border-b border-white/[0.08]">
              <div className="py-6 space-y-2">
                <h3 className="font-display text-base font-bold text-white">
                  ¿Por qué necesito el APK en lugar de usarlo desde el navegador web?
                </h3>
                <p className="text-sm text-slate-400 leading-relaxed">
                  Los navegadores modernos bloquean enlaces IPTV <span className="font-mono text-slate-300">http://</span>{' '}
                  y la mayoría de proveedores cortan las conexiones desde servidores proxy en la nube.
                  El APK nativo conecta con la IP real de tu móvil o televisor, exactamente igual que TiviMate.
                </p>
              </div>

              <div className="py-6 space-y-2">
                <h3 className="font-display text-base font-bold text-white">
                  ¿Hace falta configurar algo extra después de instalar la app?
                </h3>
                <p className="text-sm text-slate-400 leading-relaxed">
                  No. El motor de descarga directa, el relay local para canales MPEG-TS/HLS, la detección
                  de guía EPG y el soporte para Google TV vienen activados de serie al instalar el APK.
                </p>
              </div>

              <div className="py-6 space-y-2">
                <h3 className="font-display text-base font-bold text-white">
                  ¿Sirve la misma descarga para móvil Android y para Google TV?
                </h3>
                <p className="text-sm text-slate-400 leading-relaxed">
                  Sí. Es una sola aplicación universal compatible con pantallas táctiles y con mando a
                  distancia Leanback para Android TV y Google TV.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Final Conversion Block */}
        <section className="max-w-6xl mx-auto px-5 sm:px-8 pb-20">
          <div className="p-8 sm:p-12 rounded-2xl bg-[#10141F] border border-white/[0.08] flex flex-col md:flex-row md:items-center md:justify-between gap-8">
            <div className="space-y-2 max-w-xl">
              <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white">
                Instala OmniStream en tu Android
              </h2>
              <p className="text-sm text-slate-400 leading-relaxed">
                Descarga el paquete APK universal con IPTV directo tipo TiviMate, guía EPG automática,
                Plex y Stremio listos para usar.
              </p>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 shrink-0">
              <a
                href={directApkUrl}
                download="OmniStream-Universal-TV-Mobile.apk"
                target="_blank"
                rel="noopener noreferrer"
                data-testid="landing-footer-download-apk"
                className="inline-flex items-center justify-center gap-2.5 px-6 py-3.5 rounded-xl bg-white hover:bg-slate-200 text-[#090B10] text-sm font-bold transition-colors cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>Descargar APK Android</span>
              </a>
              <button
                type="button"
                onClick={() => setApkModalOpen(true)}
                className="inline-flex items-center justify-center px-4 py-3.5 rounded-xl text-xs font-medium text-slate-300 hover:text-white border border-white/10 hover:border-white/25 transition-colors cursor-pointer"
              >
                Configurar enlace APK
              </button>
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="relative z-10 border-t border-white/[0.07] py-8">
        <div className="max-w-6xl mx-auto px-5 sm:px-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <div className="flex items-center gap-2 text-slate-300 font-display font-semibold">
            <span>OmniStream</span>
            <span className="text-slate-600">·</span>
            <span className="font-sans font-normal text-slate-500">
              Reproductor multimedia para Android y Google TV
            </span>
          </div>

          <div className="flex items-center gap-6">
            <a href="#iptv" className="hover:text-slate-300 transition-colors">
              IPTV
            </a>
            <a href="#instalacion" className="hover:text-slate-300 transition-colors">
              Instalación
            </a>
            <button
              type="button"
              onClick={onEnterWebPreview}
              className="hover:text-slate-300 transition-colors cursor-pointer"
            >
              Vista previa web
            </button>
          </div>
        </div>
      </footer>

      {apkModalOpen && <AndroidApkModal onClose={() => setApkModalOpen(false)} />}
    </div>
  );
};
