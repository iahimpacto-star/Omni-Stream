# OmniStream — Centro Multimedia Unificado (Web, PWA, Google TV y Móvil Android)

OmniStream es un centro multimedia híbrido estilo Google TV / Apple TV+ con guía Live TV / EPG estilo TiviMate, catálogo real en castellano (TMDB + Cinemeta), conexión automática con cuentas de **Plex** y **Stremio**, importador IPTV a prueba de bloqueos, autenticación persistente con **Supabase Auth (Correo + Google)**, emparejamiento de Google TV mediante código QR / 6 dígitos, sincronización cifrada **E2EE AES-GCM-256** y despliegue 100% en la nube con **GitHub Actions** (sin instalar CLI ni Android Studio).

---

## Guía rápida sin consola (100% desde GitHub y tu navegador)

### 1. Crear proyecto en Supabase y añadir secretos en GitHub
1. Crea un proyecto gratuito en [Supabase](https://supabase.com) y copia:
   - **Project URL** (`VITE_SUPABASE_URL`)
   - **Anon public key** (`VITE_SUPABASE_ANON_KEY`) — *nunca uses `service_role` en el frontend*
   - **Project Ref** (`SUPABASE_PROJECT_REF`, los caracteres del subdominio `https://<project-ref>.supabase.co`)
   - **Access Token personal** (`SUPABASE_ACCESS_TOKEN` desde `supabase.com/dashboard/account/tokens`)
2. En tu repositorio de GitHub ve a **Settings → Secrets and variables → Actions** y crea:
   - Para desplegar Supabase en la nube:
     - `SUPABASE_ACCESS_TOKEN`
     - `SUPABASE_PROJECT_REF`
     - `SUPABASE_DB_PASSWORD` *(opcional: si lo añades, GitHub aplica `supabase/schema.sql` automáticamente; si no, pégalo 1 vez en Supabase → SQL Editor)*
   - Para compilar la app / APK:
     - `VITE_SUPABASE_URL`
     - `VITE_SUPABASE_ANON_KEY`
     - `VITE_TMDB_API_KEY` *(opcional, para fichas 100% en castellano `es-ES`)*
     - `VITE_PUBLIC_APP_URL` *(opcional, URL web usada en el QR de Google TV)*

### 2. Desplegar todas las Edge Functions en 1 clic (GitHub Actions)
1. En GitHub ve a **Actions → Deploy Supabase Edge Functions & Schema → Run workflow**.
2. Esto despliega automáticamente las 5 funciones con su política JWT configurada en `supabase/config.toml`:
   - `m3u-proxy` (`verify_jwt = true`, anti-SSRF, límite 25 MB M3U / 50 MB XMLTV, timeout 15 s)
   - `external-auth-bridge` (`verify_jwt = true`, lista blanca estricta `https://plex.tv/` y `https://api.strem.io/`)
   - `tv-pair-approve` (`verify_jwt = true`)
   - `tv-pair-init` y `tv-pair-poll` (`verify_jwt = false`, protegidas por clave efímera ECDH P-256 + `session_secret_hash`)
3. Dentro de OmniStream abre **Ajustes → Diagnóstico → Verificar Edge Functions** (o el **Asistente de conexión Supabase y Google**) para ver el semáforo en tiempo real (`Online` / `No desplegada` / `Error de red`).

### 3. Activar el botón «Continuar con Google» (Web + Android APK)
Abre en OmniStream el **Asistente de conexión Supabase y Google** (desde Ajustes o la pantalla de acceso) para copiar en 1 clic las URLs exactas de tu entorno:
1. En **Google Cloud Console → APIs & Services → Credentials → OAuth 2.0 Client → Authorized redirect URIs**:
   ```text
   https://<tu-project-ref>.supabase.co/auth/v1/callback
   ```
2. En **Supabase → Authentication → Providers → Google**: activa Google y pega tu Client ID y Client Secret.
3. En **Supabase → Authentication → URL Configuration → Redirect URLs**, añade:
   ```text
   https://tu-dominio-web/**
   com.omnistream.app://auth/callback
   ```
> **Nota sobre vistas previas embebidas (iframe):** Google bloquea OAuth dentro de iframes. Si abres la app en un iframe de vista previa, usa el botón **«Abrir en pestaña nueva para entrar con Google»** o entra directamente con correo y contraseña.

### 4. Generar el APK Universal (Google TV + Móvil Android) desde GitHub
1. Ve a **Actions → Build Universal Android APK (Google TV + Mobile) → Run workflow**.
2. Al finalizar, descarga el artefacto **`OmniStream-Universal-TV-Mobile.apk`**.
   - *(Opcional para APK Release firmado)*: añade `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` y `ANDROID_KEY_PASSWORD`. Si se omiten, se genera un APK universal Debug listo para instalar.

---

## Fuentes conectadas y cómo funcionan

- **Plex (1 clic):** conecta mediante el flujo oficial **Plex OAuth/PIN v2** (compatible con Google, Apple, correo y 2FA, sin tocar tu contraseña), descubre todos tus servidores propios y compartidos con su `accessToken` individual, permite cambiar entre perfiles de **Plex Home** y sincroniza bibliotecas de películas y series con IDs de IMDb/TMDB y calidad 4K/HDR/DV.
- **Stremio:** conecta con tu correo y contraseña (descartando la contraseña en memoria al instante y guardando solo tu `authKey` cifrado) para importar automáticamente todos tus addons y tu biblioteca (`Mi Lista`, `Continuar viendo` y `Vistos`). Separa los streams reproducibles directos de los torrents P2P (`infoHash`), ofreciendo **«Abrir en Stremio»** y **«Magnet»** para estos últimos.
- **IPTV (M3U / Xtream) a prueba de bloqueos:**
  - En **APK Android / Google TV**, usa `CapacitorHttp` directo desde tu IP doméstica (sin proxy, soporta `http://` y `https://`).
  - En **Web**, intenta descarga directa `https://` y recurre automáticamente a la función autenticada `m3u-proxy` para `http://` o bloqueos CORS.
  - Si el proveedor IPTV bloquea IPs de nube o `m3u-proxy` aún no está desplegada, aparece automáticamente el **Plan B** en el mismo modal sin perder tu URL: **Descargar lista con tu propia IP**, **Arrastrar y soltar el `.m3u` en local (IndexedDB)** o **Pegar contenido `#EXTM3U`**.

---

## Seguridad y privacidad

- **Cero secretos en el cliente:** el código cliente solo utiliza variables públicas (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`). Ninguna clave privada ni contraseña de Plex/Stremio se almacena jamás en `localStorage`, `sessionStorage`, `IndexedDB` ni en la nube.
- **Zero-Knowledge E2EE:** tokens, perfiles y progreso se cifran localmente con `PBKDF2 (SHA-256, 310.000 iteraciones)` + `AES-GCM-256` antes de subirse a Supabase, con clave criptográfica no extraíble (`extractable: false`) en IndexedDB.
- **Proxy seguro anti-SSRF:** `m3u-proxy` exige sesión autenticada, bloquea IPs locales/privadas/metadatos IPv4/IPv6 y resolución DNS interna, valida redirecciones paso a paso y limita tamaño y tiempo de respuesta.
- **Control parental con PIN y backups en 2 modos:** PIN de 4 dígitos con bloqueo progresivo + exportación cifrada con contraseña o backup limpio sin credenciales.
