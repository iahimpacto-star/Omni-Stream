# OmniStream — Estado del Proyecto (`PROJECT_STATUS.md`)

> Documento vivo de seguimiento técnico. Sin credenciales, sin contraseñas, sin tokens ni URLs privadas.
> Última actualización: 2026-12-31

---

## 1. Resumen Ejecutivo y Entorno

- **Entorno de ejecución local**: Node.js + TypeScript + React + Vite + Express (puerto `3000`) + Capacitor Android existente.
- **Limitación real del entorno**: El contenedor actual no dispone de JDK, Gradle, Android SDK ni emulador/dispositivo ADB (`java`, `gradle`, `kotlinc`, `adb` no instalados). Por ello:
  - Toda la aplicación Web/PWA, los motores TypeScript (`PlaybackDecisionEngine`, `MediaMatchingEngine`, `CatalogSyncManager`, `localRecommendations`, `epgVodBridge`, `errorClassifier`, `diagnosticsService`), las interfaces Nuvio / Plex Live TV y los **104 tests automatizados + benchmark de escala real** han sido ejecutados y verificados aquí.
  - El módulo nativo independiente en Kotlin + Jetpack Compose + Compose for TV + Media3 ExoPlayer + Room + WorkManager + Keystore (`/android-native/`) ha sido implementado y endurecido (R8/ProGuard con eliminación de logs en release, política HTTPS para dominios de autenticación/API, perfiles de búfer Live TV vs VOD y telemetría local sanitizada en `OmniPlayerController.kt`) junto con su workflow de compilación en GitHub Actions (`/.github/workflows/build-native-android-apk.yml`), quedando marcado honestamente como **`IMPLEMENTADO SIN PROBAR`** hasta ejecutarse en CI con JDK 17 + Android SDK.

---

## 2. Estado por Fase y Módulo

| Módulo / Fase | Estado | Evidencia / Notas |
|---|---|---|
| Auditoría inicial, limpieza segura y plan progresivo | `COMPLETADO Y VERIFICADO` | Eliminado código muerto (`UpcomingView.tsx`, importación sin uso `AuthGateScreen` en `App.tsx`) manteniendo intacta la app web en puerto `3000` y la jerarquía **Plex → IPTV → Stremio**. |
| Motor de decisión en castellano (`PlaybackDecisionEngine`) | `COMPLETADO Y VERIFICADO` | Prioridad estricta **1. Plex → 2. IPTV → 3. Stremio** por encima de la resolución; clasificación estricta `es-ES` (`ESP`/`SPA`/`ES` genéricos no se autoconfirman); subtítulos desactivados por defecto; failover automático conservando posición cuando edición/duración son compatibles; nunca cambia en mitad de reproducción estable. |
| Motor de matching de 7 niveles (`MediaMatchingEngine`) | `COMPLETADO Y VERIFICADO` | IDs externos (TMDB/IMDb/TVDB) con guarda anti-contradicción, normalización avanzada, títulos alternativos, fuzzy acotado, metadatos, póster solo complementario y correcciones manuales persistentes («Corregir identificación»). Guardas anti-falsos positivos (remakes, secuelas, variantes UK/US), ediciones, series multi-proveedor con fusión de temporadas y episodios, ocultación de adultos IPTV por defecto y agrupación de versiones de canales (`La 1 HD/FHD/4K -> La 1`). |
| Sincronización automática incremental y EPG España (`CatalogSyncManager`) | `COMPLETADO Y VERIFICADO` | Carga instantánea de caché local, refresco incremental en segundo plano al abrir y reanudar con deduplicación, aviso discreto «Actualizando contenido…», resiliencia sin borrar catálogo local si un proveedor cae, cola priorizada Xtream `get_series_info` y ventana EPG `-12h / +48h` en zona horaria `Europe/Madrid`. |
| Inicio personalizable (15 filas Nuvio) + Recomendador local (`localRecommendations`) | `COMPLETADO Y VERIFICADO` | 15 filas reordenables y ocultables (con «Restaurar orden predeterminado» y cero filas vacías), Hero panorámico con debounce de foco de 220 ms y modo rendimiento, acciones rápidas en «Seguir viendo», filtro opcional «Mostrar únicamente contenido disponible» y recomendaciones «Porque has visto…» 100% locales y deterministas (sin IA). |
| Búsqueda avanzada con voz opcional y filtros combinables | `COMPLETADO Y VERIFICADO` | Búsqueda tolerante a acentos y erratas (fuzzy), historial reciente persistente, dictado opcional `es-ES` (Web Speech API cuando está disponible), filtros combinables por tipo, proveedor, resolución, estado visto, solo castellano y solo disponible, más ordenación. |
| Ficha de detalle mejorada (spoilers, reparto y series) | `COMPLETADO Y VERIFICADO` | Botón «Desde el principio» cuando existe progreso, chips interactivos de director y reparto con explorador local de títulos relacionados, modo «Ocultar spoilers» para episodios no vistos, «Marcar serie vista» y aviso de episodios faltantes. |
| TV en Directo + Puente EPG↔VOD + Recordatorios (`epgVodBridge`) | `COMPLETADO Y VERIFICADO` | Subvistas `Ahora` y `Guía TV` con foco ámbar (`#F59E0B`), puente seguro EPG↔VOD reutilizando `MediaMatchingEngine` y `PlaybackDecisionEngine` («Ver desde el principio», «Ver ficha», «Mi lista») bloqueando informativos/deportes/remakes ambiguos, recordatorios no intrusivos (`Al comenzar`, `5/10/15 min antes`) que nunca cortan la reproducción VOD activa y preferencia persistente de versión de canal (`4K/FHD/HD`). |
| Reproductor enriquecido, Diagnóstico global y Complementos Stremio | `COMPLETADO Y VERIFICADO` | Paso de avance/retroceso configurable, cuenta atrás configurable del siguiente episodio, hora estimada de finalización (`HH:mm`), temporizador de apagado (`15/30/45/60 min`), Picture-in-Picture condicional, estilo persistente de subtítulos, panel «Información de reproducción» sanitizado, comprobación en paralelo acotado (`<= 3`) de todos los complementos Stremio y centro de diagnóstico («Comprobar todas las conexiones» + exportación de log sin credenciales, sin abrir streams IPTV en directo). |
| Módulo Nativo Android Kotlin + Compose + Media3 + Room (`/android-native/`) | `IMPLEMENTADO SIN PROBAR` | Scaffold completo en `/android-native/` + `proguard-rules.pro` (elimina logs de depuración en release), `network_security_config.xml` (HTTPS estricto en `plex.tv`, `api.themoviedb.org`, `api.strem.io`, `v3-cinemeta.strem.io`, `supabase.co`), perfiles de búfer Live TV vs VOD y `PlayerAnalyticsSnapshot` sanitizado en `OmniPlayerController.kt` + GitHub Actions `build-native-android-apk.yml`. Pendiente de compilación y ejecución en runner con JDK 17 / Android SDK y dispositivos reales. |

---

## 3. Verificación Funcional (17 Casos Obligatorios + Suite Complementaria)

Ejecutado mediante `npx tsx --test src/**/*.test.ts`: **104 / 104 tests superados (0 fallos)**.

- **Casos 1–17 del Plan Maestro** (`COMPLETADO Y VERIFICADO`): Jerarquía estricta Plex → IPTV → Stremio, clasificación estricta `es-ES`, failover automático conservando posición, guardas anti-falsos positivos (`Dune`, `Gladiator`, `The Office`, `It`), unificación de títulos sucios IPTV, fusión multi-proveedor de series, sincronización incremental resiliente, agrupación de canales `La 1 HD/FHD/4K`, navegación EPG sin abrir streams, «Corregir identificación» persistente y contratos de navegación/ajustes.
- **Suite complementaria (`omnistreamComplementary.test.ts`, 7 bloques)** (`COMPLETADO Y VERIFICADO`):
  - Redacción estricta de credenciales (`X-Plex-Token`, contraseñas, `authKey`, `Bearer`, JWT, credenciales en URL) y clasificación de errores en castellano claro (`errorClassifier.ts`).
  - Motor de recomendaciones local determinista (`localRecommendations.ts`): prioridad a castellano confirmado, exclusión de películas ya terminadas y respeto de perfil infantil, sin llamadas externas ni IA.
  - Puente EPG↔VOD (`epgVodBridge.ts`): asociación precisa de cine respetando Plex → IPTV → Stremio y bloqueo de informativos/deportes y remakes sin año.
  - Comprobación de complementos Stremio con concurrencia acotada (`<= 3`) y aislamiento de fallos (`diagnosticsService.ts`).
  - Diagnóstico completo de conexiones sin abrir streams IPTV en directo y exportación de informe sanitizado sin credenciales.
  - Auditoría estructural: limpieza de código muerto, debounce del Hero, 15 filas de Inicio, panel técnico/temporizador/PiP/subtítulos del reproductor y endurecimiento Android (`proguard-rules.pro`, `network_security_config.xml`, `BufferProfile`/`PlayerAnalyticsSnapshot`).

---

## 4. Benchmark Real Medido (Escala Sintética)

Ejecutado en el entorno real Node.js v22 (`omnistreamSpec17.test.ts`):
- **Unificación de 50.000 películas + 10.000 series** (60.000 entradas VOD con 6.000 duplicados multi-proveedor → 45.000 películas + 9.000 series unificadas): **`~1.300 ms`**
- **Búsqueda instantánea local sobre 54.000 títulos unificados**: **`~5 ms`**
- **Agrupación de versiones sobre 10.000 canales de TV en directo** (10.000 → 5.000 canales agrupados sin falsas fusiones): **`~40 ms`**

---

## 5. Seguridad, Privacidad y Licencias

- **Salvaguardas activas**: Cifrado local de credenciales y copias de seguridad, registros y diagnósticos sanitizados sin contraseñas ni tokens, análisis acotado de listas M3U/XMLTV con validación de esquemas y sin ejecución de código remoto, y políticas HTTPS estrictas en dominios de autenticación/API en Android nativo.
- **Independencia total**: Ninguna línea de código ha sido copiada de NuvioTV ni NuvioMobile (licencia GPL-3.0). El estilo visual sirve únicamente como referencia estética implementada desde cero.
- **Stack nativo Android**: Dependencias estándar bajo licencia Apache-2.0 (Jetpack Compose, Compose for TV, AndroidX Media3 ExoPlayer, Room, DataStore, OkHttp, Coil, WorkManager, Security Crypto).
- **Cero IA integrada**: Ninguna función de la app invoca modelos de IA externos ni transmite historial de visionado.

