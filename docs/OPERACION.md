# Receptor móvil y distribución

## Configuración del homelab

El subdominio sirve los recursos estáticos de [download](../download/) y dirige
`/api/mobile/*` al [receptor](../dqueue/mobile.py) en loopback. El servicio
de escritorio tiene acceso a archivos e historial local y debe seguir siendo privado.

| Variable del servicio | Uso |
| --- | --- |
| `DQUEUE_DB` | Ruta SQLite en un directorio persistente y escribible. Las bases de cada cuenta y el catálogo común se crean en ese directorio. |
| `DQUEUE_MOBILE_CLIENT_ID` | Client ID público de Spotify. Registra el retorno exacto `dev.dqueue.app.spotify://callback` y autoriza las cuentas de prueba. |
| `DQUEUE_MOBILE_PEPPER_FILE` | Ruta a un archivo privado estable con al menos 32 bytes aleatorios. Se usa para derivar el identificador de almacenamiento de cada cuenta. |

El administrador del servicio inyecta las variables. El flujo PKCE no requiere
un Client Secret. Guarda las credenciales fuera del repositorio y del directorio
público. Respalda por separado el archivo privado y las bases con una copia
consistente de SQLite. Si cambia el archivo, una misma cuenta derivará otra ruta.
Los parámetros antiguos `DQUEUE_SYNC_TOKEN` y `DQUEUE_SYNC_USERS` corresponden
al receptor de eventos anterior y no se usan con el Client ID móvil configurado.

Sobre un entorno con las variables definidas, desde la raíz del código publicado
se puede iniciar el receptor de esta forma.

```bash
uv run --locked uvicorn dqueue.mobile:create_app --factory --host 127.0.0.1 --port 4190 --workers 1
```

Las sesiones y las conexiones de eventos viven en el proceso. Al reiniciar,
el cliente debe renovar la sesión. Configura HTTPS y permite el flujo SSE
sin caché ni almacenamiento intermedio. Mantén `/internal/catalog-published`
exclusivo de loopback. La herramienta de investigación espera el servicio en
el puerto 4190, el código en `/srv/apps/dqueue/current`, el entorno en
`/srv/apps/dqueue/venv` y las bases en `/srv/apps/dqueue/data`.

## Web pública

Sirve el `index.html` exportado por Expo en `/web/` y conserva las rutas
absolutas `/_expo/`, `/assets/` y `/catalog.bin` del mismo build de Android.
El índice musical es el de `assets/catalog.bin` de la APK. No publiques el
directorio del proyecto. Desactiva los registros de consultas en el retorno
OAuth y usa `Referrer-Policy: no-referrer`. Autoriza conexiones al propio origen
y a `https://api.spotify.com`. Permite las imágenes de `https://i.scdn.co`.
En el HTML de la web añade `https://sdk.scdn.co/spotify-player.js` a
`script-src` y `frame-src https://sdk.scdn.co/embedded/` a la política
de contenido. El reproductor de Spotify necesita contenido protegido y audio
en su marco. Conserva el resto de las restricciones y verifica que Chrome
cargue el script y el marco sin errores de política. La página de descarga
y la APK mantienen sus políticas independientes.
Usa caché inmutable solo para los archivos con huella en `/_expo/` y `/assets/`.
La ruta `/api/mobile/library` requiere POST y OPTIONS con un límite de 6 MiB.
Mantén las respuestas autenticadas fuera de la caché HTTP. El cliente reconoce el origen de producción.
Para el canje web envía `platform: "web"` con el código y el verificador.
El servidor elige el retorno desde una lista fija. Conserva el Client ID y
el archivo privado para que Android y web identifiquen la misma cuenta.

## Contrato móvil

Las rutas de la tabla son relativas a `/api/mobile`. La configuración y el
intercambio de sesión permiten iniciar el acceso. Para sincronizar, usa el
token temporal del receptor en el encabezado `Authorization: Bearer …`.

| Ruta | Función |
| --- | --- |
| `GET /config` | Devuelve el Client ID público. |
| `POST /session` | Intercambia el código PKCE o renueva credenciales y comprueba la identidad con Spotify. |
| `POST /logout` | Revoca la sesión del receptor. |
| `POST /events` | Confirma eventos por identificador. Reutilizar un identificador con otro contenido genera un conflicto. |
| `POST /feelings` | Sincroniza observaciones privadas, borrados y recuentos de cobertura. |
| `POST /research` | Recibe faltantes y devuelve correcciones posteriores al cursor del cliente. |
| `GET /changes` | Emite avisos SSE para que el teléfono consulte los cambios. |

Verifica el estado desde el servidor con `GET http://127.0.0.1:4190/`.
Comprueba después la versión pública en [version.json](https://dqueue.salguerosantiago.dev/version.json)
y el inicio de sesión en Android. Para actualizar características de canciones
consulta [Investigación](INVESTIGACION.md).

## Generar y comprobar la APK

Usa PowerShell 7.4+, Node 24, npm, JDK 17, Android SDK 37 y Build Tools 37.0.0.
Configura `JAVA_HOME` y `ANDROID_HOME` o usa las herramientas locales en
`%LOCALAPPDATA%\DQueueBuild`. La clave personal de actualización queda en
`%LOCALAPPDATA%\DQueue\signing`, protegida con la cuenta de Windows.
Conserva la clave original y el acceso a la cuenta de Windows. Una clave nueva
no pasa la comprobación del certificado de esta distribución. La primera compilación
necesita uv y el catálogo local completo. El índice de esta versión contiene
1.779.292 ISRC, con tempo, nivel, ataques y cinco puntuaciones de ánimo cuantizadas.
Para actualizarlo después de renovar los Parquet, ejecuta
`uv run --locked python -m scripts.mobile_catalog client/apk/out/catalog-va.bin`
antes de compilar.

```powershell
npm.cmd --prefix client ci
.\client\apk\build.ps1
node.exe scripts/check_emotion.mjs
uv run --locked --with playwright==1.66.0 python -m scripts.check_apk
```

El script empaqueta los recursos con AAPT, comprueba las rutas y verifica la
alineación, el nombre del paquete y el certificado de la distribución.
La prueba abre los recursos de la APK en Chrome, simula Spotify, comprueba la reproducción
local sin red y reintenta una sincronización con la API real después de perder
la respuesta. Quedan por comprobar la instalación, el selector de archivos,
el retorno del navegador y la reproducción en un Android con cuenta autorizada.

## Publicar una nueva versión

1. Incrementa `versionCode` y actualiza `versionName` en el
   [manifiesto](../client/apk/AndroidManifest.xml). Ajusta el nombre y la
   comparación de versión en [androidSpotify.ts](../client/androidSpotify.ts).
2. Compila y prueba la APK. Verifica también una actualización sobre la
   versión anterior en el dispositivo, sin borrar su almacenamiento.
3. Calcula `Get-FileHash client/apk/out/DQueue.apk -Algorithm SHA256`.
   Actualiza el tamaño, el enlace versionado y el resumen de la descarga en
   la página y en `download/DQueue.apk.sha256`.
4. Publica la APK firmada fuera de Git con el nombre del enlace. Verifica la
   descarga y su SHA-256 antes de anunciar el nuevo código y la versión en
   `download/version.json`. Comprueba **Buscar actualización** desde la versión previa.
