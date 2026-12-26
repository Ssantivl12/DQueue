# DQueue en el navegador

## Ejecutar

Necesitas Python 3.11 o posterior, uv, Node.js 24, npm y ffmpeg. Ejecuta
desde la raíz del proyecto. La preparación de la demo requiere conexión.

```bash
uv sync --locked
uv run --locked python scripts/prepare_demo.py
npm --prefix client ci
npm --prefix client run build:web
uv run --locked uvicorn dqueue.main:app --host 127.0.0.1 --port 8000
```

Abre [DQueue](http://127.0.0.1:8000/) o la [documentación de la API](http://127.0.0.1:8000/docs).
Pulsa una pista de **Contrastes**, añade otra con **+** o cambia la dirección
desde el reproductor. La sesión de prueba se guarda localmente en SQLite.
Las valoraciones de pista y de transición se guardan por separado.

Usa esta API en loopback para una sola persona. `DQUEUE_DB` cambia la ruta
predeterminada `data/dqueue.sqlite3`. `DQUEUE_CORS_ORIGINS` admite orígenes
separados por comas. `DQUEUE_SPOTIFY_REDIRECT` permite configurar un retorno
distinto si también lo registras en Spotify. Las variables se leen del entorno
del proceso. Las opciones `EXPO_PUBLIC_*` aparecen en el cliente compilado.

Para desarrollar el cliente, ejecuta `npm --prefix client run web`. El código
también apunta al emulador Android mediante `10.0.2.2:8000`. Configura
`EXPO_PUBLIC_API_URL` si necesitas otra URL de la API en desarrollo.

Para probar la web desde el navegador de un Android conectado por USB, puedes
usar `./scripts/android_usb.ps1` con ADB autorizado. La APK ejecuta su propia
cola y funciona independientemente de este servidor.

## Cómo aprende DQueue

Elige cualquier canción. El grafo busca entre las que quedan y respeta tu
cola manual. En **Similares** puedes ver hasta cinco vecinas de la actual.
La barra mide cercanía musical según los datos disponibles. Una transición
que te gusta puede unir dos canciones muy distintas.

En **Contrastes** o en una lista independiente sin URI de Spotify puedes hacer lo siguiente.

- En **Similares**, marca **Tranquila** o **Intensa**. La cola automática se
  actualiza. **Automática** quita tu corrección. Se reutiliza la etiqueta
  cuando coincide el identificador de la grabación.
- En **Mis ambientes** puedes poner varios nombres separados por comas, como
  «fiesta latina, carretera». Dos temas igual de bailables pueden encajar en
  sesiones distintas. El grafo combina el estilo musical con los ambientes
  que asignaste. Vacía el campo y guarda para quitar esa corrección.
- En **Valorar**, indica si encajó en ese punto. DQueue distingue A → B
  de B → A y recuerda la dirección musical. Saltar significa «ahora no».
  Dos saltos seguidos suavizan la continuidad por un rato. Ninguno resta
  puntos a la canción en sesiones futuras.
- **Usar franja horaria** es opcional y viene apagado. El dispositivo comunica
  madrugada, mañana, tarde o noche a la API local. Tras completar tres
  grabaciones distintas que elegiste o encolaste en esa franja, DQueue puede
  ajustar ligeramente **Seguir** en otra pasada. Puedes desactivarlo.

Consulta los datos locales con `GET /api/sessions/{id}/evidence` en la
[API](http://127.0.0.1:8000/docs). Desactivar la franja detiene la nueva
recogida y su uso en los próximos cálculos. `DELETE /api/sessions/{id}`
borra esa sesión, sus escuchas, valoraciones y las etiquetas que le pertenecen.
Usa la API en tu equipo de confianza. El historial local es de un solo usuario.

## Mi sesión

En una playlist independiente abre **Mi sesión** (icono de barras en pantallas
estrechas). Puedes consultar los datos musicales antes de reproducir. Dos pistas
son comparables si comparten al menos un tipo de dato, como tempo o estilo.
El recuento excluye tus etiquetas. Tener identificador no asegura tener datos
musicales. Cuando no hay evidencia para la intensidad solicitada, el reproductor
te avisa y continúa con las pistas disponibles.

Durante la pasada o al terminar, puedes puntuar **satisfacción** y **esfuerzo**
del 1 al 5. Un resultado favorable combina satisfacción alta y esfuerzo bajo.
Indica opcionalmente cuántas selecciones automáticas necesitaste corregir.
Deja el campo vacío si no lo sabes. El cero significa que ninguna necesitó
corrección. DQueue no deduce correcciones a partir de saltos o cambios de pista.
Puedes actualizar la valoración hasta iniciar
otra pasada. Se conserva una por pasada, junto con el número de elecciones
automáticas al guardar.

El historial independiente también registra la última posición disponible del
audio local al salir de una pista. Puede faltar y no mide el tiempo escuchado.
Un reinicio durante la reproducción marca la escucha como interrumpida.
Eliminar la sesión borra también sus valoraciones por pasada.

Dos reglas experimentales ajustan ligeramente la cola automática independiente.

- Si una grabación se completó varias veces entre las últimas 50 selecciones
  identificadas y completadas fuera de esta pasada, cede un poco de prioridad.
  Las selecciones manuales conservan su orden.
- Si valoraste tres o más pares distintos entre dos ambientes en la misma
  dirección musical, DQueue puede usar ese patrón para pares sin valoración.
  Solo se aplica cuando cada grabación tiene un único ambiente personal.
  La valoración del par concreto tiene prioridad.

La API ofrece `GET` y `POST /api/sessions/{id}/review` para consultar y guardar
valoraciones. Con una pista activa, `GET /api/sessions/{id}/comparison` calcula
tres colas automáticas desde la misma posición, sin usar la franja horaria ni
modificar el orden en reproducción. Devuelve los identificadores de aparición
para el orden base, con etiquetas y con personalización completa salvo la franja.
Las sesiones con URI de Spotify quedan fuera de estos dos recursos.

## Escuchar archivos locales

En PowerShell, indica una carpeta con archivos propios antes de arrancar la API.

```powershell
$env:DQUEUE_MUSIC_DIR = [Environment]::GetFolderPath('MyMusic')
uv run --locked uvicorn dqueue.main:app --host 127.0.0.1 --port 8000
```

En **Música local** pulsa **Abrir archivos**. La aplicación recorre esa carpeta
y sus subcarpetas al abrirlas, en modo de lectura. Admite MP3, FLAC, M4A, WAV,
OGG y OPUS según los códecs del navegador. Las descargas internas de Spotify
se reproducen desde su aplicación. La biblioteca local requiere archivos de
audio accesibles y un navegador en el equipo donde corre la API.

Al abrir una sesión, un ISRC con coincidencia única y un identificador de
MusicBrainz que lleven a la misma grabación del catálogo comparten las
etiquetas personales. Cada aparición conserva su propio reproductor.

## Playlists y canciones guardadas de Spotify

1. Registra una aplicación de Spotify en modo Personal y añade
   `http://127.0.0.1:8000/api/spotify/callback` como URI de retorno. La cuenta
   debe reunir los requisitos de Spotify para desarrollo y reproducción.
2. Inicia FastAPI con `DQUEUE_SPOTIFY_CLIENT_ID` configurado en tu entorno local.
   El flujo de autorización usa PKCE y necesita el Client ID de la app.
3. Abre DQueue en `http://127.0.0.1:8000/`, entra en **Spotify**, conecta tu cuenta
   y elige **Canciones que te gustan** o una playlist. Si tenías una sesión
   antigua, vuelve a conectar para conceder `user-library-read`. Abre Spotify
   en un dispositivo activo antes de elegir la primera pista.

Para usar ambas bibliotecas, abre una y en el panel de la otra elige
**Combinar con esta playlist**. Se crea una sesión nueva con las apariciones
originales, incluidos duplicados, hasta 10.000. También puedes abrir cada
biblioteca por separado. En la cola combinada DQueue manda una pista por vez
a Spotify. Avanza desde DQueue y pulsa **Reproducir** al cambiar de reproductor.
Esta modalidad experimental aún requiere validar el comportamiento de un
dispositivo real y las condiciones de la integración.

En una lista exclusiva de Spotify, **Reproducir en Spotify** envía la selección
y las siguientes pistas disponibles, hasta 40 URI por envío. Los controles
de Spotify permiten pausar, reanudar, retroceder, avanzar y encolar la selección.
La cola local y el reproductor externo avanzan por separado. Para enviar un
orden nuevo, vuelve a pulsar **Reproducir en Spotify**. Aún falta sincronizar
los cambios externos y reponer la cola al llegar al final del envío.

Las sesiones con URI de Spotify viven en memoria y se descartan al desconectar.
Pueden consultar etiquetas independientes por identidad exacta. No alimentan
el historial personal ni recogen valoraciones o franjas. Los controles se
probaron con respuestas simuladas. Queda pendiente la prueba en un dispositivo
Premium y la revisión del flujo combinado según las
[condiciones de Spotify](https://developer.spotify.com/terms).

Consulta los [cambios de acceso](https://developer.spotify.com/personal/documentation/web-api/references/changes/december-2026),
[playlists](https://developer.spotify.com/personal/documentation/web-api/reference/get-playlists-items),
[canciones guardadas](https://developer.spotify.com/personal/documentation/web-api/reference/get-users-saved-tracks),
[PKCE](https://developer.spotify.com/documentation/web-api/tutorials/code-pkce-flow),
[reproducción](https://developer.spotify.com/personal/documentation/web-api/reference/start-a-users-playback)
y [cola](https://developer.spotify.com/personal/documentation/web-api/reference/add-to-queue).

## Verificar y retomar

```bash
uv run --locked ruff check dqueue scripts tests
uv run --locked pytest -q
uv run --locked python -m scripts.compare
uv run --locked python -m scripts.compare data/acousticbrainz-example-enriched.json
node scripts/check_emotion.mjs
npm --prefix client run typecheck
npm --prefix client run build:web
uv run --locked --with playwright==1.66.0 python -m scripts.check_web
```

El último comando usa Chrome instalado, una base temporal y tres WAV silenciosos.
Comprueba el avance automático y la valoración en dos anchos de pantalla. No
requiere tu biblioteca, cuenta ni servidor en ejecución. El comparador está
pensado para muestras independientes pequeñas. Recorre todos los inicios, indica
el hash del manifiesto y compara orden original circular, azar, vecino más
cercano, anticipación de dos pasos y DQueue sin historial. La distancia musical
es un diagnóstico técnico. Solo la escucha permite valorar satisfacción y esfuerzo.
