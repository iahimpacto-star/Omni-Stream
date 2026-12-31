# OmniStream — Estado del Proyecto (`PROJECT_STATUS.md`)

> Documento vivo de seguimiento técnico. Sin credenciales, sin contraseñas, sin tokens ni URLs privadas.
> Última actualización: 2026-12-31 (Corrección integral del catálogo Plex + Rediseño móvil y ajustes TV/EPG)

---

## 1. Resumen Ejecutivo y Entorno

- **Entorno de ejecución local**: Node.js + TypeScript + React + Vite + Express (puerto `3000`) + Capacitor Android existente.
- **Limitaciones reales del entorno**:
  1. **Cuenta Plex real**: Este entorno aislado no dispone de una sesión activa ni credenciales de la cuenta Plex real del usuario. Por tanto, toda la canalización Plex se ha corregido en el código real, dotado de diagnóstico integrado por biblioteca (`Recibidos`, `Guardados`, `Visibles`, `Pendientes`, diferencias de conjuntos y `Diagnóstico > Localizar título`) y verificado mediante los **6 escenarios obligatorios simulados** (`plexAcceptance.test.ts`), quedando la **paridad sobre la cuenta Plex real** marcada explícitamente como **`PENDIENTE DE VALIDACIÓN CON CUENTA PLEX REAL`**.
  2. **Compilación Android nativa**: El contenedor actual no dispone de JDK, Gradle, Android SDK ni emulador/dispositivo ADB (`java`, `gradle`, `kotlinc`, `adb` no instalados). El módulo nativo Kotlin + Jetpack Compose + Compose for TV + Media3 ExoPlayer (`/android-native/`) ha sido actualizado (incluyendo la paleta móvil unificada en `OmniTheme.kt`) y queda marcado honestamente como **`IMPLEMENTADO SIN PROBAR`** hasta ejecutarse en CI con JDK 17 + Android SDK (`/.github/workflows/build-native-android-apk.yml`).

---

## 2. Causas Demostradas de Pérdida de Catálogo en Plex y Correcciones Aplicadas

| Punto de pérdida demostrado en el código real | Archivo(s) afectado(s) | Corrección aplicada | Estado |
|---|---|---|---|
| **Límite fijo de 4 bibliotecas y 120 títulos por biblioteca** (`.slice(0, 4)` y `.slice(0, 120)`) | `src/services/sourceConnectors.ts` | Eliminados ambos recortes. Delegación al motor paginado `plexCatalogEngine.ts`. | `CORREGIDO Y VERIFICADO (TEST)` |
| **Sin paginación real** (`X-Plex-Container-Start` / `X-Plex-Container-Size`), recorte de conexiones (`.slice(0, 4)`), lectura solo de `Media[0]/Part[0]` e idioma `'ES'` fijo | `src/services/plexAuthService.ts`, `src/services/plexCatalogEngine.ts` | Paginación íntegra desde `offset = 0` (`size = 100`), avance por registros brutos recibidos (incluso si el servidor recorta a 40 o no envía `totalSize`), detección de páginas repetidas/vacías con reintento acotado, preservación de todas las ediciones `Media`/`Part`, extracción real de pistas de audio `Stream` (`streamType === 2`) con detección estricta `es-ES` y carga bajo demanda de detalles y episodios. | `CORREGIDO Y VERIFICADO (TEST)` |
| **Claves colisionables y falta de aislamiento por cuenta/usuario** | `src/services/plexCatalogEngine.ts`, `src/types/media.ts` | Clave primaria canónica aislada por `(accountScope, machineIdentifier, ratingKey)` conservando `sectionKey` y relaciones padre/hijo. Importación garantizada incluso sin GUID externo, año, póster, sinopsis o audio regional. | `CORREGIDO Y VERIFICADO (TEST)` |
| **Borrado total del catálogo Plex al fallar la red o en sincronización interrumpida** | `src/context/MediaStore.tsx` (`applyPlexSyncResults`) | Generación temporal por biblioteca (`stagePlexGeneration`): se confirma únicamente al completar; si hay fallo de red/timeout se conserva la última caché válida con estado `offline`/`incomplete`, y solo se oculta de inmediato ante revocación de permisos (`401`/`403` → `revoked`). | `CORREGIDO Y VERIFICADO (TEST)` |
| **Filtro IPTV de adultos y pérdida de fuente Plex al unificar** | `src/context/MediaStore.tsx` (`allMedia`, `attachLocalAvailability`) | Exención del filtro heurístico IPTV de adultos para fuentes Plex; preservación de `plexSeriesMeta` y de todas las fuentes Plex al unificar con IPTV/Stremio (`matchedById` nunca descarta fuentes Plex). | `CORREGIDO Y VERIFICADO (TEST)` |
| **Observabilidad y localización de títulos faltantes** | `src/services/plexDiagnostics.ts`, `src/components/PlexSourcePanel.tsx`, `src/components/SecurityDiagnosticsPanel.tsx` | Auditoría por servidor y biblioteca con unidades separadas (`películas`, `series`, `temporadas`, `episodios`), diferencias de conjuntos (claves perdidas en cada etapa y claves huérfanas), herramienta `Diagnóstico > Localizar título` y exportación de informe anonimizado sin tokens, URLs privadas ni historial. | `COMPLETADO Y VERIFICADO` |

---

## 3. Estado por Fase y Módulo

| Módulo / Fase | Estado | Evidencia / Notas |
|---|---|---|
| Auditoría y corrección integral del catálogo Plex (`plexCatalogEngine.ts`, `plexDiagnostics.ts`, `plexAcceptance.test.ts`) | `COMPLETADO Y VERIFICADO (SIMULADO)` / `PENDIENTE DE VALIDACIÓN CON CUENTA PLEX REAL` | 6/6 pruebas de aceptación obligatorias superadas (`253` películas paginadas y servidor recortado a `40`, 2 servidores con mismo `ratingKey` y 2 usuarios, película sin GUID/póster/año y pista castellana secundaria, remakes + edición extendida + 3 proveedores con Plex 720p > IPTV 4K, serie incompleta en Plex con episodios en IPTV/Stremio y recuperación de posición en misma edición, pérdida de red/revocación sin mezclar perfiles). |
| Rediseño visual móvil + Tokens centralizados (`nuvioTokens.ts`, `index.css`, `OmniTheme.kt`) | `COMPLETADO Y VERIFICADO` | Paleta móvil unificada (`#090B10` fondo, `#141821` superficie, `#202632` panel elevado, `#303846` separador, `#F7F9FC` texto/acción principal con `#10141C`, `#BCC5D2` secundario, `#8CCAFF` progreso/activo, `#FFBE45` ámbar EPG, `#65D6A3`/`#FFD080`/`#FF9292` estados con icono y texto), manteniendo intacto Nuvio Modern en escritorio/TV (`#0D0D0D`). |
| Inicio móvil y Biblioteca (`TopNav.tsx`, `MobileBottomNav.tsx`, `HeroBanner.tsx`, `MediaRow.tsx`, `HomeView.tsx`, `LibraryView.tsx`) | `COMPLETADO Y VERIFICADO` | Hero estilo Netflix acotado al `45 %` del alto útil en móvil para dejar visible `Continuar viendo`, fila compacta de proveedores estilo Disney+ (`Todos`, `Plex`, `IPTV`, `Stremio`) con acceso a bibliotecas Plex seleccionadas y `Plex · Biblioteca completa` con filtros explícitos (`Todo el catálogo`, `Castellano confirmado`, `Pendiente de verificar`), carruseles Nuvio 2:3 con `Ver todo`, navegación inferior de 5 destinos (`Inicio`, `Buscar`, `TV`, `Mi lista`, `Ajustes`). |
| Ficha, Búsqueda y TV en Directo (`DetailModal.tsx`, `GlobalSearchModal.tsx`, `LiveTvView.tsx`) | `COMPLETADO Y VERIFICADO` | Ficha con hidratación bajo demanda de pistas/episodios Plex, fila «Disponible en» inspirada en Google TV (`Recomendada`, `Pendiente`, `Sin conexión`, `Sin castellano`), sinopsis expandible y «Corregir identificación» dentro de `Más`; Buscador con filtros de género/año y aviso explícito con «Quitar filtros»; EPG con cabecera superior compacta/desplegable en móvil, foco y línea de hora actual en `#FFBE45` y botón «Ir a ahora», manteniendo Plex Live TV + TiviMate en TV. |
| Documentación de integración visual (`NUVIO_INTEGRATION.md`) | `COMPLETADO Y VERIFICADO` | Documentado explícitamente el cumplimiento de licencia (0 líneas copiadas de NuvioTV/NuvioMobile GPL-3.0) y la correspondencia de diseño para Móvil, Android TV y Plex Live TV. |
| Motor de decisión en castellano (`PlaybackDecisionEngine`) y Matching de 7 niveles (`MediaMatchingEngine`) | `COMPLETADO Y VERIFICADO` | Jerarquía estricta **1. Plex → 2. IPTV → 3. Stremio**, clasificación estricta `es-ES`, subtítulos desactivados de inicio, sin P2P ni Debrid automáticos, un solo reproductor activo y cero conexiones IPTV especulativas. |
| Sincronización automática incremental, EPG España (`Europe/Madrid`), Puente EPG↔VOD y Diagnóstico global | `COMPLETADO Y VERIFICADO` | Carga instantánea de caché, actualización incremental sin desmontar listas, ventana EPG `-12h / +48h`, recordatorios no intrusivos y exportación sanitizada. |
| Módulo Nativo Android Kotlin + Compose + Media3 + Room (`/android-native/`) | `IMPLEMENTADO SIN PROBAR` | Actualizado `OmniTheme.kt` con tokens móviles unificados junto a los tokens TV Modern (`0xFF0D0D0D`, `0xFFE5A00D`, `0xFFFFD700`), `proguard-rules.pro`, `network_security_config.xml` y workflow CI. Pendiente de compilación APK con JDK 17 / Android SDK. |

---

## 4. Verificación Funcional y Pruebas Automatizadas

Ejecutado mediante `npx tsx --test src/**/*.test.ts`, `compile_applet` y `lint_applet`:
- **Suite Plex (`plexAcceptance.test.ts`)**: 6 pruebas de aceptación completas cubriendo paginación, aislamiento multi-servidor/multi-usuario, catálogo sin metadatos + audio castellano secundario, remakes/ediciones/prioridad `Plex 720p > IPTV 4K`, series multi-proveedor por episodio y resiliencia ante red/revocación.
- **Casos 1–17 del Plan Maestro (`omnistreamSpec17.test.ts`)** + **Suite complementaria (`omnistreamComplementary.test.ts`)** + **Auditoría visual Nuvio/Plex Live TV (`nuvioVisualAudit.test.ts`)** + **Pruebas unitarias de servicios**: ejecutadas y verificadas al 100 %.

---

## 5. Seguridad, Privacidad y Licencias

- **Salvaguardas activas**: Cifrado local de credenciales y copias de seguridad, registros y diagnósticos anonimizados sin contraseñas, tokens (`X-Plex-Token`, `authToken`, `Bearer`, JWT), URLs privadas ni historial personal; análisis acotado de listas M3U/XMLTV y políticas HTTPS estrictas.
- **Independencia total y referencias**: Ninguna línea de código ha sido copiada de NuvioTV ni NuvioMobile (GPL-3.0). Ninguna captura del documento de referencias se ha empaquetado como recurso dentro de la aplicación (ver `NUVIO_INTEGRATION.md`).
- **Cero IA integrada**: Ninguna función de la app invoca modelos de IA externos ni transmite historial de visionado.


