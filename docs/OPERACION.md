# Receptor móvil y distribución

## Actualización a 0.16.1

Desplegar el receptor antes de publicar la web y Android (código 23).
La base privada conserva el esquema de `mobile_events` y el índice
`event_history(session, revision)`. En cuentas nuevas se crean al recibir
el primer lote. La existencia de la tabla vacía no acredita sincronización.
Verificar también el recuento y la última recepción tras usar el cliente.

Las acciones `skip` y `remote_next` admiten `position_ms` y `duration_ms`
juntas dentro de `payload`. La web consulta el SDK, Android usa el estado
de Spotify con permiso de lectura y para archivos locales se usa el reloj
del reproductor. Si la posición no corresponde a la pista o falta, se
omiten ambos campos. Cero es una posición válida. En `seek`, en cambio,
`position_ms` es el destino elegido al mover el control de reproducción.

El apartado `skips` de `scripts/audit_mobile.py` resume órdenes aplicadas
o enviadas y acciones antiguas sin fase ni resultado. Excluye intenciones,
fallos y resultados parciales. Para cada salto medido, el porcentaje es
100 × posición / duración. Se informa la media de esos porcentajes,
cuántos saltos quedan sin medir y dos recuentos independientes, hasta
cinco segundos desde el inicio y hasta cinco segundos antes del final.
En pistas de diez segundos o menos los intervalos pueden solaparse.
Tras adelantar o reanudar, la posición puede diferir del tiempo escuchado.
Estas medidas no modifican el algoritmo ni sustituyen las valoraciones
de satisfacción y esfuerzo.

## Actualización a 0.16.0

Actualizar el receptor antes de la web y Android (código 22). Los clientes
anteriores siguen admitidos. La API anterior rechaza los campos nuevos.
Antes de cambiar el proceso, respaldar SQLite y el secreto de cuenta por
separado y ensayar restauración. El reinicio requiere renovar las sesiones.
En una reversión conservar el receptor compatible mientras haya envíos pendientes.

Con cuenta conectada, el cliente registra primero la intención de los mandos
de reproducción y edición en DQueue. El resultado comparte `attempt` con
la intención y tiene su propio ID. La entrega puede llegar en cualquier orden.
Contar las intenciones una vez, separar los eventos sin fase y no atribuir éxito
a un resultado ausente. Las posiciones y las huellas privadas disponibles
permiten comparar la decisión con la ventana sugerida. No guardan títulos ni
audio. `scripts/audit_mobile.py` informa solo agregados por base, incluidos
los resultados de satisfacción y esfuerzo de la última valoración de cada pasada.

El contexto musical privado es opcional. `scripts/genre_context.py` filtra
un corte de investigación local y escribe un mapa de géneros y un archivo
de procedencia separado en `data/private`. Verificar identidad de la cuenta,
origen, condiciones de uso y correspondencia de grabación antes de instalar
el mapa junto a la base de esa cuenta, cambiando la extensión `.sqlite3` por
`.genres.json`. Mantener ambos archivos privados y conservar la procedencia
fuera del servidor público. La siguiente consulta autenticada de investigación
entrega los cambios por huella de versión. Retirar el archivo vacía el mapa
en la siguiente consulta con versión. El género solo suaviza la distancia
cuando coincide. Las etiquetas del lanzamiento pesan menos. No modifica
emociones, respuestas personales ni el catálogo compartido.

El paquete y la huella de Android quedaron registrados en Spotify el 28 de
diciembre. La prueba de arranque nativo sigue pendiente.

## Configuración del homelab

El subdominio sirve los recursos estáticos de [download](../download/) y dirige
`/api/mobile/*` al [receptor](../dqueue/mobile.py) en loopback. El servicio
de escritorio tiene acceso a archivos e historial local y debe seguir siendo privado.

| Variable del servicio | Uso |
| --- | --- |
| `DQUEUE_DB` | Ruta SQLite en un directorio persistente y escribible. Las bases de cada cuenta y el catálogo común se crean en ese directorio. |
| `DQUEUE_MOBILE_CLIENT_ID` | Client ID público de Spotify. Registra los retornos exactos `dev.dqueue.app.spotify://callback` y `https://dqueue.salguerosantiago.dev/web/` y autoriza las cuentas de prueba. |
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

Los permisos temporales de sincronización y las conexiones de eventos viven
en un único proceso. Al reiniciar, el cliente renueva esos permisos desde
la sesión web persistente o el almacén de Android. Configura HTTPS y permite el flujo SSE
sin caché ni almacenamiento intermedio. Mantén `/internal/catalog-published`
exclusivo de loopback. La herramienta de investigación espera el servicio en
el puerto 4190, el código en `/srv/apps/dqueue/current`, el entorno en
`/srv/apps/dqueue/venv` y las bases en `/srv/apps/dqueue/data`.

## Web pública

Sirve el `index.html` exportado por Expo en `/web/` y conserva las rutas
absolutas `/_expo/`, `/assets/` y `/catalog.bin` de la web.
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

### Separación de datos y sesiones

| Lugar | Datos y duración |
| --- | --- |
| Homelab | SQLite privada por cuenta para cola, eventos, respuestas, cobertura y mapas cifrados de biblioteca. El catálogo común va aparte. Las listas completas compartidas caducan en memoria. |
| Android | Almacén cifrado mediante Keystore para la renovación de Spotify. IndexedDB por cuenta para uso sin conexión, datos de la cola, cachés y cambios pendientes. Los audios locales permanecen en el teléfono. |
| Web pública | Cookie opaca de sesión. Las listas completas, los permisos temporales de Spotify y DQueue y la clave de biblioteca viven en memoria. IndexedDB por cuenta conserva datos para calcular la cola, preferencias y envíos pendientes. |

En la versión anterior, cerrar la pestaña eliminaba la renovación de Spotify
porque `androidSpotify.ts` la guardaba en `sessionStorage`. Al actualizar se
elimina esa entrada y se pide conectar una vez. Ahora solo el estado y el
verificador de PKCE duran hasta diez minutos para completar el retorno.
El servidor exige el origen HTTPS de DQueue y `X-DQueue-Web: 1` en el canje,
la recuperación con `{"platform":"web"}` y el cierre web. Conserva esos
encabezados y `Set-Cookie` en el proxy. No registres cookies ni cuerpos.

`web-sessions.sqlite3` guarda el resumen SHA-256 de la cookie aleatoria,
su vencimiento y la renovación vinculada a la cuenta mediante AES-GCM.
La clave deriva del secreto externo con un propósito propio. La cookie
`__Host-dqueue` usa Secure, HttpOnly y SameSite=Strict. Caduca a los 30 días
desde el acceso inicial, incluso si hay actividad. Las filas vencidas se
purgan al acceder al almacén. Excluye esta base de restauraciones de datos
de usuario para evitar reactivar sesiones revocadas. Perderla solo obliga
a reconectar la web. Si Spotify rota la renovación antes de un fallo temporal
de perfil, el siguiente intento usa el nuevo valor y vuelve a verificar la cuenta.

**Desconectar** requiere conexión. Revoca el permiso web y los accesos de
sincronización asociados, avisa a las otras pestañas y limpia listas,
estadísticas personales, correcciones y cursores recuperables. Conserva
preferencias y envíos sin confirmar. No cierra Android ni la sesión en
spotify.com. Las pruebas en `tests/test_mobile_auth.py` y `scripts/check_web.py`
cubren reinicio, reapertura, cambio de identidad, caducidad y cierre entre
pestañas con Spotify simulado. Para medir lecturas de biblioteca, deja terminar
la primera sincronización antes de cerrar la pestaña. Cerrar durante la descarga
interrumpe la lectura y puede repetir páginas porque solo se guarda la lista
completa. Comprueba aparte el consentimiento con una cuenta real autorizada.

La caché de listas de siete días se usaba también en la web. Ahora
`phoneStore.ts` la limpia al abrir la base de cada cuenta web. Una cuenta
antigua que no vuelva a entrar puede conservar datos hasta que se borren
los datos del sitio. Al reabrir se vuelve a consultar el índice de playlists
y se reutilizan las pistas completas mientras sigan en la caché del receptor.
Al desconectar con varias pestañas, una petición de sincronización ya enviada
puede recibir 401 después de la revocación. La prueba de navegador distingue
esas peticiones por su permiso revocado y verifica el cierre en ambas pestañas.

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
| `POST /queue` | Lee o actualiza la cola por versión. Cada cliente presenta un identificador aleatorio. Solo el que tiene el control puede escribir. Las acciones son `read`, `claim`, `take` y `release`. |
| `POST /library` | Comparte temporalmente listas completas por cuenta y versión. La caché en memoria admite hasta 48 MiB y 2.048 entradas en total. Caduca en 24 horas para 0.15 y en seis horas para 0.14. |
| `POST /feelings` | Sincroniza observaciones privadas, borrados y recuentos de cobertura. |
| `POST /research` | Recibe faltantes y devuelve correcciones posteriores al cursor del cliente. |
| `GET /changes` | Emite avisos SSE para que los clientes consulten los cambios. |

El receptor deriva la clave de caché por cuenta al verificar Spotify. La
entrega durante el intercambio de sesión sobre HTTPS. El cliente usa AES-GCM
con un IV aleatorio y la huella de la lista como dato asociado. El servidor
también puede derivar la clave. Los nombres y las carátulas quedan fuera de
SQLite. La tabla privada `library_maps` guarda por lista la versión y un mapa
cifrado con huellas, fechas y hasta 100 cambios. Se incluye en la copia de la
base de cada cuenta. Conserva el secreto de cuenta junto con el procedimiento
de restauración. No registres cuerpos de solicitudes ni respuestas.

En `/library`, `mapped: true` usa una clave estable por lista. Si `known` coincide,
solo se devuelve la versión. Una escritura requiere `base` y `mapping`. La
transacción rechaza una base obsoleta con `stored: false`. El cliente recupera
la versión más reciente. Tras un reinicio la caché en memoria desaparece,
pero el mapa permite comparar la próxima lectura completa.

Verifica el estado desde el servidor con `GET http://127.0.0.1:4190/`.
Comprueba después la versión pública en [version.json](https://dqueue.salguerosantiago.dev/version.json)
y el inicio de sesión en Android. Para actualizar características de canciones
consulta [Investigación](INVESTIGACION.md).

## Generar y comprobar la APK

Las pruebas del proyecto y la publicación se ejecutan sin ADB, teléfono,
emulador ni Android Studio. Para probar la web local en el PC usa
`uv run --locked python -m scripts.web`. Para el APK, usa la prueba en Chrome
indicada abajo. Las comprobaciones manuales en Android se hacen por separado
desde la descarga pública.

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
node.exe scripts/check_spotify_api.mjs
uv run --locked --with playwright==1.66.0 python -m scripts.check_apk
```

El script empaqueta los recursos con AAPT, comprueba las rutas y verifica la
alineación, el nombre del paquete y el certificado de la distribución.
Para Android 0.15.2, descarga y verifica los SHA-256 fijados de Spotify App
Remote 0.8.0 y Gson 2.11.0. Reutiliza la caché en
`client/apk/out/dependencies/` e incluye los avisos de licencia en el APK.
La prueba de la API compartida cuenta páginas de Spotify con dos lecturas
simultáneas, comprueba la cancelación y simula la cuota agotada. Para probar
también el reproductor y el traspaso de cola en la web exportada, ejecuta
`uv run --locked --with playwright==1.66.0 python -m scripts.check_web`.
`scripts.check_apk` abre los recursos de la APK en Chrome, simula Spotify, comprueba la reproducción
local sin red y reintenta una sincronización con la API real después de perder
la respuesta. También compara las rutas solicitadas con el filtro de red
compilado en `classes.dex`. Quedan por comprobar la instalación, el selector de archivos,
el retorno del navegador y la reproducción en un Android con cuenta autorizada.

Para App Remote, registra el paquete `dev.dqueue.app`, el retorno
`dev.dqueue.app.spotify://callback` y la huella SHA-1 del certificado original
`C7:98:0C:95:3C:35:B0:50:87:72:A6:BF:92:7F:CD:35:04:81:E6:8B`
en la aplicación de DQueue del Spotify Developer Dashboard. Spotify pide
el permiso `app-remote-control` cuando hace falta. Comprueba en un teléfono
que **Reproducir** inicia la primera pista con Spotify instalado y sin otro
dispositivo activo. Repite con el permiso ya concedido y comprueba que la
segunda pista sigue el orden de DQueue. [Configuración del SDK de Android](https://developer.spotify.com/documentation/android/tutorials/getting-started)

### Evaluar errores de conexión en Android

Cuando una acción falla con red disponible, identifica la primera solicitud
que no se completó. Una sesión válida solo confirma el acceso a las rutas de
autenticación. Cada operación puede depender de otras rutas y servicios.
Por ejemplo, antes de enviar una orden de reproducción a Spotify, DQueue
comprueba el control de la cola.

Al añadir o cambiar rutas, revisa el filtro de `MainActivity.java`, el origen
permitido por la API y el proxy público. Si WebView rechaza una ruta antes de
salir del teléfono, el servidor no recibe la petición y `fetch` puede fallar
igual que ante una interrupción de red. Chrome por sí solo no ejecuta el
filtro nativo. Comprueba la APK firmada y prueba en el teléfono tanto el
recorrido normal como la caída de cada servicio por separado. Verifica qué
servicio identifica el mensaje y si llegó a enviarse la orden.

## Publicar una nueva versión

1. Incrementa `versionCode` y `versionName` en el
   [manifiesto](../client/apk/AndroidManifest.xml) y actualiza la versión y la
   comparación de código en [androidSpotify.ts](../client/androidSpotify.ts).
   Conserva `download/version.json` y `download/DQueue.apk.sha256` con los
   datos de la versión que está en producción hasta ejecutar el publicador.
2. Usa la cuenta de Windows que conserva `android.p12` y `password.dpapi` en
   `%LOCALAPPDATA%\DQueue\signing`. Prepara las herramientas de compilación,
   Chrome y las dependencias del cliente. Verifica el acceso SSH y SCP a
   `homelab` y que su clave de host ya esté registrada en `known_hosts`.
   Si falla el acceso a la clave de firma, revisa la cuenta y los permisos.
   El publicador exige los archivos originales y comprueba el certificado.
3. Ejecuta `.\PublicarAndroid.cmd` desde la raíz. El lanzador usa PowerShell
   7.4 o posterior con `RemoteSigned` para ese proceso. También puedes ejecutar
   `.\scripts\publish_android.ps1` directamente desde PowerShell 7.
4. Verifica que la [página pública](https://dqueue.salguerosantiago.dev/)
   y `/version.json` anuncian la nueva versión y que tanto el enlace versionado
   como `/DQueue.apk` coinciden con la suma publicada.

Cuando haya un teléfono disponible, comprueba **Buscar actualización** en la
versión anterior. Instala encima con **Actualizar** y verifica que se conservan
la sesión y el almacenamiento. Esta prueba manual es posterior a la publicación.

El [publicador](../scripts/publish_android.ps1) comprueba el paquete, el código,
el nombre y el certificado del APK firmado. Ejecuta las pruebas de ánimo y de
la API compartida de Spotify, la suite de Python y la prueba de los recursos del APK. El
[paso remoto](../scripts/publish_android_remote.sh) usa un bloqueo para las
publicaciones Android y comprueba que el APK anterior y los metadatos siguen
teniendo las huellas esperadas. Publica el binario versionado y valida su SHA-256
por HTTPS. Después actualiza el alias, la suma, la página y por último
`version.json`. Comprueba los cuatro por HTTPS antes de guardar los metadatos
en `download/` en Windows. Para una comprobación independiente, descarga el APK
desde la página y compara `Get-FileHash -Algorithm SHA256 <APK>` con la [suma pública](https://dqueue.salguerosantiago.dev/DQueue.apk.sha256).

### Distribución en homelab

| Recurso | Ruta real |
| --- | --- |
| APK versionados y alias `DQueue.apk` | `/srv/apps/dqueue/public/` |
| Página, suma y versión | Directorio `download/` del release al que apunta el alias de `/version.json` en el Nginx activo |
| Configuración activa de Nginx | `/srv/apps/dqueue/scripts/nginx.conf` |
| Carga temporal | `/srv/apps/dqueue/run/android-publish-<id>/`, en el mismo sistema de archivos que los dos destinos |

El bloque `server` incluye `/srv/apps/dqueue/scripts/android-apk.nginx.conf`,
publicado desde [la configuración del repositorio](../scripts/android-apk.nginx.conf).
La regla acepta únicamente `/DQueue-X.Y.Z.apk`; el alias `/DQueue.apk` apunta
a la última versión. Conserva el `include` al desplegar la web y sirve
`/DQueue.apk.sha256` desde el mismo directorio que `/version.json` y la página.
Valida los cambios con `/usr/sbin/nginx -p /srv/apps/dqueue/ -c scripts/nginx.conf -e stderr -t`
y recarga esa instancia con `/usr/sbin/nginx -p /srv/apps/dqueue/ -c scripts/nginx.conf -e stderr -s reload`.
Las siguientes publicaciones Android usan esas rutas sin recargar Nginx.

En 0.15.0, `public/` tenía los binarios y Nginx servía los metadatos desde
`/srv/apps/dqueue/releases/web-0150-7832f5c6f6/download/`. Aunque ese release
también contenía una copia del APK, Nginx solo servía las copias de `public/`
mediante rutas por versión. El buscador anterior exigía `index.html` y
`version.json` junto al APK, así que descartaba ambos directorios. La suma en
texto también devolvía 404. Al validar futuras publicaciones, comprueba esta
separación, los enlaces de versiones anteriores, la suma pública y que una
versión inexistente devuelva 404. Comprueba que una carga alterada se rechace
antes de anunciar su versión.

En Linux, `bash tests/test_publish_android.sh` prueba el publicador con un
despliegue temporal y HTTPS simulado. Comprueba los directorios separados,
la carga alterada, un nombre versionado ya ocupado, la restauración después
de un fallo de verificación y el reintento con el mismo APK.

Si falla después de anunciar metadatos, el script intenta restaurar los
archivos anteriores y conserva la carga temporal para diagnosticar el error.
Comprueba primero las rutas públicas y el estado de `download/`. Si ambas
ubicaciones siguen mostrando la versión anterior, puedes reintentar con
`.\PublicarAndroid.cmd -ReuseBuiltApk` para usar el mismo APK de `client/apk/out/`.
El reintento vuelve a verificar su firma, versión y pruebas. Si el APK
versionado ya existe, se exige el mismo SHA-256. Si HTTPS ya muestra la nueva
versión, reconcilia los metadatos locales con la publicación verificada antes
de preparar otra versión.

### Publicación del 27 de diciembre de 2026

Ese día se publicó [Android 0.15.2](https://dqueue.salguerosantiago.dev/DQueue-0.15.2.apk)
(código 21). Se publicó el APK firmado con `.\PublicarAndroid.cmd -ReuseBuiltApk`.
La descarga versionada y `DQueue.apk` devolvieron 21.005.769 bytes y el mismo
SHA-256 que la [suma pública](https://dqueue.salguerosantiago.dev/DQueue.apk.sha256)
y el archivo local, `e3f7ba0e0248d7d957051d671301b13081ebd5302909d2ac1a772e4979a5d0cc`.
Se verificaron las firmas v2 y v3 con el certificado original, la página,
`version.json`, la descarga histórica de 0.15.1, la web optimizada y `/health`.

Pasaron las 86 pruebas de Python, las comprobaciones de ánimo y de la API
compartida y las pruebas en Chrome del APK y de la web. Se retiró el script
de pruebas por USB. El arranque de Spotify sin dispositivo activo se simuló
en Chrome. El registro de paquete y firma en Spotify y la comprobación de
App Remote en Android siguen pendientes.

Se publicó Android 0.15.1 (código 20) desde el árbol de trabajo de DQueue.
La descarga versionada y `DQueue.apk` devolvieron el mismo binario de
20.858.152 bytes, con SHA-256
`bc3f3b2ec9133babce0987c9c2ef5dfbb016110ab0f4585420a6c3878261dce2`.
`apksigner` verificó las firmas v2 y v3 y el mismo certificado SHA-256 que en
la descarga de 0.15.0. Se verificaron también la página, la suma pública,
`version.json`, el enlace histórico de 0.15.0, `/web/` y `/health`.

Pasaron la comprobación de tipos, la exportación web para el APK, la prueba
de ánimo, las 80 pruebas de Python, la prueba de Android en Chrome y la
regresión aislada del publicador. ADB no detectó un dispositivo conectado.
Queda por verificar la actualización sobre 0.15.0 en un teléfono.
