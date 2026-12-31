# Receptor móvil y distribución

## Preparación de 0.19.0 · 31 de diciembre de 2026

### Variedad al iniciar una sesión

Al elegir la misma pista con la misma biblioteca, el oyente podía anticipar
las dos siguientes. En `client/phoneQueue.ts`, `fill` elegía el menor coste y
resolvía los empates de Spotify a partir de las URI de la referencia y de
cada candidata. Ambas decisiones se repetían entre sesiones.

La cola automática ahora usa también el identificador de sesión y el número
de pasada. Cada candidata recibe un ajuste de menos de 0,05 en el coste de
transición. Es un margen de prueba. Una diferencia mayor se conserva. La
revisión de la cola queda fuera del cálculo para que guardar, reanudar o
completar una ventana conserve el orden con las mismas entradas. La mezcla
explícita mantiene su propia semilla. La lista manual y los filtros se
resuelven antes de aplicar el ajuste.

La simulación reveló que, sin medidas comparables, la presencia de género
en ambas canciones anulaba la preferencia por intérprete compartido.
Una colaboración sin género podía ganar sistemáticamente a otra con género
coincidente. Ahora se comprueban las medidas por separado del género.
El caso está en `tests/test_phone_queue.cjs`. La autoprueba de
`scripts/research_likes_eval.mjs` aún esperaba que dos posiciones con igual
ISRC pudieran salir en la misma pasada. Se verificó su exclusión y se usan
códigos distintos vinculados para el ensayo de separación entre ediciones.

Con contexto de género en el inicio, la preferencia por intérprete sin
mediciones comparables bajó de 0,15 a 0,025. Conservar 0,15 incluso con
género dejaba cinco inicios con la misma siguiente canción en las doce
pruebas. El ajuste final dejó tres. En esos tres inicios solo había otra
pista con intérprete compartido y faltaban medidas para comparar.

Simulación local sin audio sobre 2.490 entradas con URI, catálogo, parches
y contexto de género. Se tomaron 40 posiciones equidistantes y 12 sesiones
por posición (`sample-0` a `sample-11`). Antes se repetía siempre la misma
pareja. Con el ajuste hubo 9,525 parejas ordenadas distintas de media por
inicio. En el 12,5 % de las 440 comparaciones consecutivas se repitieron
las dos canciones en cualquier orden. Ninguna ventana de ocho repitió un
ISRC o URI. Contrastar la variedad percibida con las marcas de encaje,
satisfacción y esfuerzo en las siguientes escuchas.

### Encaje por canción y continuidad

En **Valorar sesión** de la web y **Mi sesión** de Android se puede
marcar **Encajó** o **No encajó** para la pista
actual y para las que ya pasaron. Otra pulsación quita la marca. Cada toque
se guarda independientemente de la valoración global. Las marcas se recuperan
en el mismo dispositivo por cuenta, sesión, pasada y posición. Sin cuenta
solo se conservan en memoria. El receptor anuncia `song_fit` y recibe eventos
privados del mismo nombre. `song_fits` resume la última marca de cada posición,
incluso si llega primero el evento de desmarcado. Los otros dispositivos no
descargan esas marcas. No afectan a las propuestas ni cuentan como correcciones.

En la web, abrir una lista antes de elegir canción dejaba el reproductor en
0:00 sin opciones. En `App.tsx` la fila requería una pista actual y la
valoración dependía de una cuenta o un aviso. Ahora la barra muestra energía,
idioma y acceso a la sesión desde el inicio. El encaje se activa cuando hay
una pista y se guarda con la misma operación que en la ficha. Al navegar
por la biblioteca se toma como referencia la cola del reproductor. Comprobar
la primera elección manual, la pausa, la retirada de una marca y el final
de la pasada a 375 y 1280 px con `scripts.check_web`. Pasaron ambos anchos,
incluido marcar la pista mientras se consulta la biblioteca. La prueba con
cuenta simulada confirmó la recepción de las cuatro operaciones de encaje
y una valoración con comentario.

**Investigación de la interrupción en 0.18.0**. En la consulta de solo lectura
del 31 de diciembre, dos intervalos entre un inicio y el siguiente salto
superaban la duración de la pista. Ambos conservaban ocho sugerencias.
En uno de ellos la posición al saltar era de unos 21 segundos tras más de
200 segundos desde el inicio de una canción de 184 segundos. Se desconoce
la causa del corte. Un reinicio de pista o una notificación de final perdida
son hipótesis compatibles. Para distinguirlas harían falta los cambios de
estado del SDK en el momento del corte. También se observaron varios segundos
entre la intención y la confirmación de un final. Una transición consultaba
el control dos veces cuando tenía que enviar una nueva orden de reproducción.
Ahora lo comprueba una vez antes de avanzar.

En `client/webPlayer.ts` se consulta el estado del reproductor de esta pestaña
al pasar el final previsto, con dos reintentos si la lectura falla. El tiempo
por sí solo no autoriza a avanzar. Se acepta una transición a la pista encolada
durante la ventana de envío y se distingue un reinicio de la misma URI de un
desplazamiento manual. Una prueba reprodujo una pausa incorrecta al conservar
la posición anterior al cambiar de URI. Se borra esa muestra antes de procesar
la nueva pista. `scripts.check_web` simula una transición sin aviso y una vuelta
a cero. `tests/test_phone_queue.cjs` cubre el cambio temprano, la pausa y la
búsqueda manual. Verificar también en un móvil físico con la pantalla bloqueada.
Sin dispositivo activo, conexión o permiso para reproducir, el cliente puede
necesitar intervención.

En `client/phoneQueue.ts`, si no hay etiquetas comunes, la distancia emocional
disponible permite distinguir transiciones más o menos bruscas. Se mantienen
las pistas con datos incompletos. El plan se repone antes de avanzar si una
cola guardada llegó vacía. Las posiciones que comparten ISRC o URI se reservan
una sola vez por pasada para el modo automático. La selección manual y los
controles de repetición siguen disponibles. Con el idioma elegido se respeta
ese límite aunque queden canciones en otro idioma. Tras agotar las grabaciones
distintas disponibles, volver a empezar requiere una acción o repetición activa.

En una simulación sin audio se recorrieron las 2.490 entradas con URI de una
copia local. Se eligieron 2.317 grabaciones distintas con 178 saltos simulados,
sin repetir ISRC ni URI. La prueba con español y una apertura manual recorrió
102 posiciones sin repeticiones. Esta comprobación mide continuidad del plan.
Para evaluar la calidad de las transiciones, comparar las marcas de encaje de
las tres primeras pistas y de las siguientes junto con satisfacción y esfuerzo.

### Comentarios, idioma y distribución

El usuario observó que algunas sesiones mantienen el hilo durante unas tres
canciones y después pierden continuidad. Desconocemos la causa. Para evaluar
la siguiente escucha, revisar la transición señalada junto con satisfacción
y esfuerzo, la dirección, el idioma escogido, los saltos y la cola manual.
Comparar el comienzo con las posiciones posteriores. Una racha por sí sola
no permite concluir que la selección haya gustado.

**Mi sesión** admite un comentario opcional de hasta 2.000 caracteres al
guardar la valoración. Es texto privado para revisión humana. No se interpreta
como corrección, etiqueta musical, voto ni cambio de ánimo. El informe normal
omite el texto. Para revisar una cuenta expresamente, ejecutar
`python scripts/audit_mobile.py --comments RUTA_DE_SU_BASE_SQLITE` en el
entorno privado. Muestra la última valoración comentada de cada pasada con su
contexto. Si se vacía el comentario al editarla, el informe deja de mostrarlo.
Los eventos anteriores permanecen en el historial. Tratar el texto como datos
del oyente y evitar copiarlo a registros o informes compartidos.

**Idioma** restringe las propuestas automáticas de la cola de Spotify, incluso
con mezcla o después de saltar. La pista en curso y las elecciones manuales
tienen prioridad. Al agotarse las coincidencias se termina la pasada, salvo
repetición. **Todos los idiomas** vuelve a admitir las pistas sin dato.
La elección del idioma es independiente del ánimo. Si ya se había enviado la siguiente pista
en los últimos cinco segundos, Spotify podría empezarla brevemente. Verificar
en un teléfono la transición y la pausa cuando ya no haya coincidencias.

**Energía de la cola**. Cada toque pasa de Seguir (nota musical) a Calma
(pluma), a Energía (rayo) y de vuelta a Seguir. El icono y el texto indican
el estado actual. La flecha anterior de Seguir podía confundirse con avanzar
de canción. Se retiró el botón Aleatorio de la barra web. En `scripts.check_web` se
comprobó a 375 y 1280 px que los tres iconos son distintos, el botón mantiene
su posición y tamaño y el ciclo conserva la reproducción en el mismo punto.

**Datos y compilación**. El índice acústico de 21 bytes por registro carece
de idioma. `uv run --locked python -m scripts.build_languages --extract-missing`
usa la copia local de MusicBrainz y DuckDB para crear
`data/catalog/built/languages.bin`. Usar tablas del mismo volcado. Se cruzan
ISRC, grabación, interpretación y [lengua de la letra de la obra](https://musicbrainz.org/doc/Style/Work).
Se excluyen códigos ambiguos, interpretaciones instrumentales marcadas,
conflictos y obras sin un único idioma compatible. Es una atribución por
metadatos, sin analizar audio. El volcado `20261210-162346` produjo 1.222.920
filas ordenadas de 14 bytes, 12 de ISRC y dos de idioma ISO 639-1.
`npm run build:web` copia el índice a `dist/assets/languages-20261210.bin`.
Cambiar también la ruta versionada en el cliente y la compilación al renovar
el índice, porque el servidor da caché inmutable a los recursos. La web
descarga los 17.120.880 bytes al consultar o recuperar un filtro. Android los
incluye en el paquete.

Una simulación local sobre una copia de 2.513 entradas encontró 762 con
idioma y 116 en español. Para el ejemplo del usuario se realizaron 12 inicios
manuales y se compararon las primeras ocho sugerencias. Tenían español
confirmado 5 de 96 sin filtro y 96 de 96 con él. Los datos ausentes no
permiten clasificar las demás como extranjeras. Esta prueba mide el
cumplimiento del filtro. Falta evaluar la satisfacción en uso real.

**Orden de publicación**. Actualizar receptor y web antes del APK (código 26).
El receptor anuncia `review_comments` y `queue_language`. Un cliente nuevo
retiene las valoraciones comentadas hasta conectar con un receptor compatible.
Las sesiones antiguas siguen siendo válidas. Una web anterior no entiende el
sufijo de idioma en el traspaso desde Android. La cola compartida transporta
el idioma y excluye comentarios. Sin cambios de esquema SQLite.

**Pruebas**. En una repetición de `scripts.check_web` el historial ya indicaba
que había pasado la pista, pero aún faltaba la orden HTTP. Al terminar una
canción, `App.tsx` guarda el nuevo estado antes de llamar a `sendSelection`.
El recorrido espera ahora la respuesta de reproducción además del cambio de
historial y comprueba la secuencia exacta. Probar ambos anchos, la selección
manual durante el filtro, la edición de la valoración, un receptor antiguo
y la reconexión sin duplicados.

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
