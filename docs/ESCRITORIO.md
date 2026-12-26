# DQueue Web

La web se conecta exclusivamente a Spotify. El navegador calcula la cola con
el mismo motor que Android. El [Web Playback SDK de Spotify](https://developer.spotify.com/documentation/web-playback-sdk/)
convierte la pestaña en el reproductor **DQueue Web**. Spotify Desktop puede
estar abierto o cerrado.

## Abrir desde cualquier PC

Entra en [DQueue Web](https://dqueue.salguerosantiago.dev/web/).

1. Entra con **Conectar Spotify** y autoriza el acceso a tu biblioteca y la
   reproducción en el navegador. Usa una cuenta autorizada con Premium.
   La autorización se abre en una ventana aparte. Si el navegador la bloquea,
   DQueue usa la misma pestaña. Spotify puede pedirte confirmación.
2. Abre **Mis me gusta** o una playlist. Pulsa una pista o el botón de
   reproducción de una lista para escucharla aquí. Abrir la web o consultar
   la biblioteca deja intacto lo que ya suene en otro dispositivo.
3. Añade pistas con **+** o cambia la dirección con **Más calma** y
   **Más energía**. DQueue aplica el nuevo orden al avanzar. La canción
   actual mantiene su posición y, si está en pausa, se queda en pausa.
4. Usa **Desconectar** para cerrar la conexión de DQueue. Para cambiar de
   cuenta, cierra también la sesión del sitio de Spotify.

Mantén abierta la pestaña. DQueue pide una pista a la vez al identificador
del reproductor de esa pestaña. Al finalizar, consulta la cola actual y da
prioridad a las canciones añadidas por ti. Puede haber una breve pausa
entre pistas mientras Spotify inicia la siguiente. La barra espaciadora
reproduce o pausa cuando el foco está fuera de un campo o botón.

### Controles y cola

La barra inferior muestra el tiempo transcurrido y la duración. Arrastra el
indicador o pulsa un punto de la barra para ir a ese momento. Con la barra
enfocada, las flechas mueven cinco segundos. El altavoz silencia y recupera
el volumen anterior. Los controles se mantienen al volver a la biblioteca.

Al pulsar una pista, DQueue la usa como referencia para ordenar las siguientes.
Si faltan datos musicales comparables, favorece las colaboraciones que
comparten intérpretes. Para los empates usa los identificadores de la canción
elegida y de cada candidata. Ese desempate por sí solo no indica afinidad
musical. La llegada de más canciones o datos del catálogo actualiza la parte
automática sin reiniciar el audio. La cola de Spotify no interviene en la selección.

- Pulsa una canción de **A continuación** para reproducirla ahora. Usa **×**
  para quitar una prioridad manual. La canción sigue en la playlist.
- **Aleatorio** mezcla la parte automática. Desactívalo o elige una dirección
  para volver al orden calculado. Se respetan las prioridades manuales.
- **Repetir** alterna entre repetir la lista, repetir la canción y desactivar
  la repetición. Estos modos se controlan en la pestaña.
- **Anterior** vuelve a la pista anterior o al inicio si aún no hay historial.
  **Siguiente** avanza en el orden que muestra DQueue.

Al actualizar desde la versión anterior, vuelve a conectar tu cuenta para
autorizar los [permisos del reproductor](https://developer.spotify.com/documentation/web-playback-sdk/howtos/web-app-player).
Si el navegador bloquea el sonido, permite el audio y el contenido protegido
para este sitio y pulsa reproducir. Si se pierde la conexión, vuelve a pulsar
reproducir para conectar esta pestaña de nuevo.

## Bibliotecas grandes

La web abre la biblioteca mientras consulta las playlists y **Mis me gusta**.
Puedes reproducir desde la primera página. La búsqueda y la selección automática
usan las canciones disponibles hasta que llegue el resto. La cola se comparte
cuando está definido el orden completo. El índice de audio se carga en paralelo.
La sincronización puede continuar con la pestaña oculta mientras el navegador
la mantenga activa. **Actualizar biblioteca** vuelve a consultar Spotify.
Para ver la lista actualizada, vuelve a abrirla desde la biblioteca.

Si una pista tiene un ID de Spotify válido, DQueue puede construir su URI aunque
no venga en la respuesta. El detalle de entradas omitidas distingue archivos
locales, episodios, datos incompletos y restricciones comunicadas por Spotify.
Cuando se conoce el ID, puedes abrir la versión en Spotify para comprobarla.

## Pasar del teléfono al PC

Usa la misma cuenta y Android 0.15.0 o posterior. Pulsa **Retomar cola**
para recuperar pista, historial, dirección y orden. Si la lista de Spotify
cambió, ábrela de nuevo para iniciar otra cola. **Tomar el control** permite
editar la cola y controlar la reproducción desde aquí. El otro dispositivo
puede consultarla y conserva su sesión. El traspaso por sí solo no reproduce
música ni cambia el dispositivo de salida de Spotify.

En la misma cuenta, ambas aplicaciones pueden reutilizar hasta 24 horas
los datos de las listas leídas por completo. Para playlists se comprueba el
identificador de versión de Spotify. Cada cliente comprime y cifra los datos
antes de enviarlos a la caché privada en memoria del servidor. Los archivos
locales nunca participan. La caché puede perderse al reiniciar el servicio.

### Consultar los cambios

El reloj junto a cada lista muestra hasta 100 cambios desde la primera lectura
completa. Se cuentan canciones únicas de Spotify. Reordenar pistas o borrar una
de dos copias no cambia el mapa. Una canción restringida con identificador sigue
contando. La fecha de alta procede de Spotify cuando está disponible. Las bajas
llevan la hora a la que DQueue confirmó la ausencia. Si caducó el título temporal,
aparece una huella corta. La web registra las playlists que abres y revisa
**Mis me gusta** en segundo plano.

Tras seis horas, si se conserva la lista, la revisión de favoritos compara
el total y la primera página. Si coinciden, la lectura completa se aplaza
hasta la siguiente revisión una vez cumplidas 24 horas desde la última completa.
Un cambio fuera de la primera página que conserve el total puede tardar hasta
esa revisión. Puedes adelantarla con **Actualizar biblioteca**. Las lecturas
interrumpidas o con pistas sin identificar dejan intacto el mapa anterior.

La web guarda la renovación de Spotify en la sesión de la pestaña. Una
recarga conserva el acceso. Al desconectar se retiran las credenciales y la
caché de listas de esa cuenta. El navegador puede conservar valoraciones y
datos de catálogo por cuenta. Usa una ventana privada si compartes el PC.

## Desarrollo local en Windows

La variante local permite probar Spotify de forma aislada, sin sincronizar con
Android. Si ya preparaste el proyecto, abre [DQueue.cmd](../DQueue.cmd) para
iniciar [el servidor local](http://127.0.0.1:8000/). Detén el proceso con Ctrl+C.

El servidor local conserva la renovación en memoria. El SDK recibe un token de
acceso temporal mediante una petición del mismo origen sin caché. Recargar
la pestaña vuelve a la biblioteca. Reiniciar el servidor requiere conectar
de nuevo. El servidor web solo publica el cliente, el índice musical y las
rutas de Spotify. No solicita una carpeta, importa JSON ni abre sesiones
anteriores de la API privada.

## Preparar el proyecto por primera vez

Necesitas Python 3.11 o posterior, uv, Node.js 24 y npm. Desde la raíz del
repositorio, ejecuta los siguientes comandos en PowerShell.

```powershell
uv sync --locked
npm.cmd --prefix client ci
npm.cmd --prefix client run build:web
uv run --locked python -m scripts.web
```

El último comando equivale al acceso de Windows. Admite `--no-browser` para
arrancar sin abrir una pestaña. Repite la compilación después de cambiar el
cliente. Si el índice de Android ya está construido, la web lo utiliza
directamente desde `client/apk/out/catalog-va.bin`. Para generarlo, sigue la
[guía del catálogo](CATALOGO.md) y la [preparación del índice](OPERACION.md).
Sin índice puedes abrir playlists y reproducirlas, con menos información para
ordenarlas. Los archivos generados quedan fuera de Git.

### Conexión de Spotify

Al arrancar, el lanzador consulta el identificador público de la aplicación
en el servicio de DQueue. También puedes definir `DQUEUE_SPOTIFY_CLIENT_ID`
antes de iniciar la web para usar tu propia aplicación. En el panel de esa
aplicación debe figurar exactamente esta URI de retorno.

```text
http://127.0.0.1:8000/api/spotify/callback
```

Configura la Web API y el Web Playback SDK para la aplicación de Spotify.
La aplicación necesita el flujo PKCE. No introduzcas un Client Secret.
Usa la dirección con `127.0.0.1` y mantén el servidor en loopback.

## API privada para desarrollo

El [servicio de escritorio](../dqueue/main.py) es independiente. Ofrece
sesiones experimentales, análisis del catálogo, SQLite y pruebas con una
carpeta propia por medio de `DQUEUE_MUSIC_DIR`. Solo para desarrollo, puedes
iniciarlo en otro puerto y consultar su [API](http://127.0.0.1:8001/docs).

```powershell
uv run --locked uvicorn dqueue.main:app --host 127.0.0.1 --port 8001
```

`DQUEUE_DB` cambia la ruta predeterminada `data/dqueue.sqlite3`. Las
sesiones independientes admiten valoraciones de satisfacción y esfuerzo,
etiquetas, ambientes y comparación de colas. Consulta las
[notas de diseño](DESIGN-NOTES.md) para interpretar los resultados.

## Verificar

```powershell
uv run --locked ruff check dqueue scripts tests
uv run --locked pytest -q
uv run --locked python -m scripts.compare
uv run --locked python -m scripts.compare data/acousticbrainz-example-enriched.json
node scripts/check_emotion.mjs
npm.cmd --prefix client run typecheck
npm.cmd --prefix client run build:web
uv run --locked --with playwright==1.66.0 python -m scripts.check_web
```

La última comprobación abre Chrome a 1280 y 375 píxeles y simula Spotify
en el límite de red y del SDK. Recorre autorización, selección del dispositivo
web, pausa, edición de cola, fin de pista, reconexión y desconexión.
También comprueba el traspaso de
control, la lectura progresiva de 2.500 entradas y su recuperación sin repetir
las consultas de canciones a Spotify. También verifica que no estén
disponibles la demo, los archivos del PC ni las sesiones de escritorio.
El comparador utiliza muestras de investigación independientes de la biblioteca.
