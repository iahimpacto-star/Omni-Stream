# Integración de Referencias Visuales (`NUVIO_INTEGRATION.md`)

> Documento de transparencia técnica y licencias. Última actualización: 2026-12-31.

## 1. Origen real del código y licencias

- **Código fuente procedente de NuvioTV / NuvioMobile**: **0 líneas**.
  - `NuvioTV` y `NuvioMobile` están publicados bajo licencia **GPL-3.0**.
  - Este proyecto (**OmniStream**) **no reutiliza ni copia** código fuente, recursos gráficos, iconos propietarios ni capturas de pantalla de Nuvio, Netflix, Disney+, Google TV, Plex ni TiviMate.
- **Implementación 100 % original**:
  - **Web / PWA / Capacitor**: React 19 + TypeScript + Tailwind CSS + Lucide Icons (licencias MIT / ISC).
  - **Módulo nativo Android (`/android-native/`)**: Kotlin + Jetpack Compose + Compose for TV + AndroidX Media3 ExoPlayer + Room + DataStore + OkHttp + Coil + WorkManager (licencia Apache-2.0).

## 2. Patrones de composición aplicados

| Ámbito | Referencia visual utilizada | Implementación original en OmniStream |
|---|---|---|
| **Android TV / Desktop (Catálogo)** | NuvioTV Modern | Fondo `#0D0D0D`, hero panorámico con degradado lateral, barra lateral flotante (`TopNav.tsx`), carruseles 2:3 (`MediaRow.tsx`), foco con anillo claro de `3px` y escala `1.04`, restauración de fila/columna y desplazamiento. |
| **Móvil — Sistema visual** | Propuesta unificada (`Referencias_Android.pdf`) | Tokens centralizados en `src/styles/nuvioTokens.ts`, `src/index.css` y `OmniTheme.kt`: fondo `#090B10`, superficie `#141821`, panel `#202632`, separador `#303846`, texto `#F7F9FC` / `#BCC5D2`, CTA `#F7F9FC` sobre `#10141C`, progreso/activo `#8CCAFF`, EPG `#FFBE45`, estados `#65D6A3` / `#FFD080` / `#FF9292` siempre acompañados de icono y texto. |
| **Móvil — Inicio** | Netflix + Disney+ + Nuvio | Filtros superiores `Todo · Películas · Series · Géneros`, hero ≤45 % de altura útil con botón claro de `48px` (radio `12px`) y sin tráiler automático, fila compacta de proveedores (`Todos · Plex · IPTV · Stremio`) con bibliotecas Plex y acceso a `Plex · Biblioteca completa`, carruseles Nuvio (`112px` en móvil, radio `8px`, siguiente portada asomando) y barra inferior única (`Inicio · Buscar · TV · Mi lista · Ajustes`). |
| **Ficha de detalle** | Google TV + Nuvio | Cabecera 16:9 con sinopsis expandible, fila `Disponible en` diferenciando `Recomendada`, `Pendiente`, `Sin conexión` y `Sin castellano`, hidratación bajo demanda de pistas y episodios Plex, selector de temporadas y `Corregir identificación` en `Más`. |
| **TV en directo y Guía EPG** | Plex Live TV + TiviMate | Parrilla horizontal proporcional por intervalos de 30 minutos, línea de hora actual y foco ámbar `#FFBE45`, cabecera compacta desplegable en móvil y tercio superior en TV, botón `Ir a ahora`, navegación sin abrir streams extra y vista `Canales` de TiviMate intacta. |

## 3. Verificación de activos

- Ninguna captura de `Referencias_Android.pdf` ha sido empaquetada ni referenciada como fondo o recurso de la aplicación.
- La marca, nombre, icono e identificador de aplicación de **OmniStream** se mantienen sin cambios.
