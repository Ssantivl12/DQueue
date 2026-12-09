# DQueue

DQueue ordena las pistas de una playlist según las canciones que eliges y cómo
cambia la escucha. La API está hecha en FastAPI y el cliente en React Native con
Expo. La demo usa audio licenciado de Incompetech, con Spotify como opción de
importación y reproducción externa.

## Ejecutar

Necesitas uv, Node.js, npm y ffmpeg. Ejecuta desde la raíz del proyecto.

```bash
uv sync
uv run python scripts/prepare_demo.py
npm --prefix client ci
npm --prefix client run build:web
uv run uvicorn dqueue.main:app --host 127.0.0.1 --port 8000
```

Abre [DQueue](http://127.0.0.1:8000/) o la [documentación de la API](http://127.0.0.1:8000/docs).
Pulsa una pista de **Contrastes**, añade otra con **+** o cambia la dirección
desde el reproductor. La sesión de prueba se guarda localmente en SQLite.
Las valoraciones de pista y de transición se guardan por separado.

Para desarrollar el cliente, ejecuta `npm --prefix client run web`. El código
también apunta al emulador Android mediante `10.0.2.2:8000`. Configura
`EXPO_PUBLIC_API_URL` si necesitas otra URL de la API. La compilación y prueba
verificadas aquí corresponden al destino web de React Native.

## Usar una playlist de Spotify

1. Registra una aplicación de Spotify en Development Mode y añade
   `http://127.0.0.1:8000/api/spotify/callback` como URI de retorno. La cuenta
   debe reunir los requisitos de Spotify para desarrollo y reproducción.
2. Inicia FastAPI con `DQUEUE_SPOTIFY_CLIENT_ID` configurado en tu entorno local.
   El flujo de autorización usa PKCE y necesita el Client ID de la app.
3. Abre DQueue en `http://127.0.0.1:8000/`, entra en **Spotify**, conecta tu cuenta
   y elige una playlist propia o en la que colaboras. Abre Spotify en un
   dispositivo activo antes de pulsar **Reproducir en Spotify**.

El botón envía la pista seleccionada y las próximas que muestra DQueue a
Spotify mediante Start/Resume Playback. Puedes cambiar la selección en DQueue y
enviar otro orden deliberadamente. La sincronización automática de los saltos
realizados en el reproductor externo y la edición en vivo de su cola quedan por
validar. Las sesiones importadas se mantienen en memoria y se eliminan al
desconectar. La cobertura depende de cuántos ISRC de la playlist coincidan con
el catálogo independiente disponible localmente.

Fuentes: [acceso a playlists](https://developer.spotify.com/documentation/web-api/reference/get-playlists-items),
[PKCE](https://developer.spotify.com/documentation/web-api/tutorials/code-pkce-flow),
[reproducción](https://developer.spotify.com/documentation/web-api/reference/start-a-users-playback).

## Datos propios

El [catálogo musical](docs/research/2026-12-03-catalogo-musical.md) documenta las fuentes,
los cruces por grabación y cómo reproducirlos. Consulta la
[cobertura del catálogo local](http://127.0.0.1:8000/api/catalog/stats).

El importador acepta CSV con columnas `title,artist`. Para confirmar la
grabación exacta añade `mbid` o `isrc`; puedes añadir `spotify_uri` como
referencia de reproducción. El siguiente comando prepara un JSON e incluye
un informe de cobertura por fila. Para consultar MusicBrainz por ISRC o con
`--match-titles`, configura `DQUEUE_DATA_CONTACT` con un correo o URL de
contacto del cliente.

```bash
uv run python scripts/enrich_playlist.py data/acousticbrainz-example.csv data/acousticbrainz-example.json
uv run python scripts/enrich_playlist.py mi-playlist.csv data/private/enriched.json --title "Mi playlist"
```

Pega el JSON en **Importar JSON**. Si lo guardas en `data/private/enriched.json`,
la importación de Spotify también lo consulta para coincidencias exactas por
ISRC. Las grabaciones ambiguas y las pistas sin características permanecen en
la lista. Los MBID e ISRC pueden consultarse en
[MusicBrainz](https://musicbrainz.org/doc/MusicBrainz_API).

El [manifiesto de Contrastes](data/demo.json) identifica las 16 grabaciones,
sus fuentes individuales, el enlace de descarga y el hash del original.
Los extractos de Kevin MacLeod son fragmentos recortados y recodificados bajo
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). El volumen medio se
mide sobre los extractos, mientras que las etiquetas y los BPM vienen del autor.
La segunda muestra usa datos [CC0 de AcousticBrainz](https://acousticbrainz.org/).

## Verificar y retomar

```bash
uv run ruff check dqueue scripts tests
uv run pytest -q
uv run python -m scripts.compare
npm --prefix client run typecheck
```

El [registro de diseño](docs/DESIGN-NOTES.md) reúne las decisiones, los límites
de esta primera versión y la evidencia. La [línea base](docs/BASELINE.md)
conserva el punto de partida. El [glosario](GLOSSARY.md) define los términos
de la secuenciación.
