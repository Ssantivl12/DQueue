# Catálogo independiente e importación

## Descargar, limpiar y cruzar el catálogo

Desde la raíz, elige una de estas ejecuciones. La versión nativa de Windows
usa Python, DuckDB y los descompresores instalados con `uv`.

| Comando | Alcance |
| --- | --- |
| `uv run --locked python -m scripts.catalog_pipeline --scope starter` | Muestra de ánimo, géneros de MediaEval, Jamendo y DEAM |
| `uv run --locked python -m scripts.catalog_pipeline --scope core` | Además ritmo, intensidad, tonalidad e identidad de MusicBrainz |
| `uv run --locked python -m scripts.catalog_pipeline --scope full` | Además los 30 archivos de predicciones de AcousticBrainz |

La descarga completa de metadatos y predicciones ocupa aproximadamente 53 GB
comprimidos para la versión de diciembre de 2026. Reserva espacio adicional
para las tablas temporales, los índices y los resultados. Repite el comando
tras una interrupción. No inicies dos compilaciones sobre la misma carpeta.
Usa `--offline` para exigir que los originales ya estén disponibles.

Los originales, sumas de verificación y versiones se conservan en
`data/catalog/raw`. Los Parquet y los informes se guardan en `data/catalog/built`.
Consulta el [estado del proceso y la cobertura](http://127.0.0.1:8000/api/catalog/stats).
`archive_bytes` incluye archivos parciales. Comprueba `pipeline.status`,
`pipeline.scope` y `pipeline.verified` antes de interpretar los recuentos.

El panel **Datos musicales** actualiza el estado cada 15 segundos mientras
está abierto. La [ejecución completa del 14 de diciembre](research/sources/2026-12-14-catalog-metrics.json)
procesó 45 archivos de entrada (53,13 GB). La barra cuenta los 34 archivos
grandes (52,92 GB). El catálogo contiene 7.564.215 grabaciones con rasgos
musicales y 1.342.861 de ellas también tienen estilos. Para saber cuántas de
tus canciones se pueden caracterizar, consulta `POST /api/coverage` con la
lista concreta. Una pista sin coincidencia sigue siendo reproducible.

Para otra versión de MusicBrainz, usa `--root data/private/catalogo-nuevo`.
Se fija la versión disponible en la primera descarga en esa carpeta. Cuando
termine, configura `DQUEUE_CATALOG` con la ruta de su subcarpeta `built` antes
de iniciar la API. Esto permite conservar el catálogo anterior durante la prueba.

El cruce conserva las anotaciones de Discogs, Last.fm y Tagtraum por fuente
y partición. Se usa la identidad exacta de grabación y se excluyen los ISRC
ambiguos del índice. Los datos de investigación de
[MediaEval](https://zenodo.org/records/2553414), [Jamendo](https://github.com/MTG/mtg-jamendo-dataset)
y [DEAM](https://zenodo.org/records/11400122) tienen condiciones propias.
Jamendo y DEAM conservan sus identificadores en tablas aparte. Consulta
`built/references/report.json` antes de reutilizar sus anotaciones.

## Datos propios

El [catálogo musical](research/2026-12-03-catalogo-musical.md) documenta las fuentes,
los cruces por grabación y cómo reproducirlos. Consulta la
[cobertura del catálogo local](http://127.0.0.1:8000/api/catalog/stats).

El importador acepta un CSV independiente con columnas `title,artist`.
La columna opcional `styles` acepta varios estilos separados por `|`.
Con `--offline` solo consulta el catálogo local. Se activa también si hay
alguna URI de Spotify en el archivo. Consulta `coverage` y `summary` para ver
filas rechazadas, identificadores en conflicto y cobertura real.
Añade `mbid` o `isrc` para identificar la grabación. Para poder reutilizar
tus etiquetas con Spotify, incluye el ISRC verificado y omite `spotify_uri`.
El siguiente comando prepara un JSON e incluye
un informe de cobertura por fila. Para consultar MusicBrainz por ISRC o con
`--match-titles`, configura `DQUEUE_DATA_CONTACT` con un correo o URL de
contacto del cliente.

```bash
uv run --locked python -m scripts.enrich_playlist data/acousticbrainz-example.csv data/private/muestra.json --complete-local
uv run --locked python -m scripts.enrich_playlist mi-playlist.csv data/private/local.json --offline
uv run --locked python -m scripts.enrich_playlist mi-playlist.csv data/private/enriched.json --title "Mi playlist"
```

Las consultas externas envían identificadores a AcousticBrainz y, según las
opciones, a MusicBrainz. Usa solo datos independientes. `--match-titles`
envía también el título y el artista para buscar candidatos. Una coincidencia
por texto no se usa para compartir etiquetas. `--complete-local` completa
filas del catálogo que carecen de etiquetas. Para cada consulta a AcousticBrainz
se usa la mediana de hasta cuatro análisis. El informe indica discrepancias
en `disputed` y fallos parciales en `partial_failure`.

Pega el JSON en **Importar JSON**. Si lo guardas en `data/private/enriched.json`,
la importación de Spotify también lo consulta para coincidencias exactas por
ISRC. Las grabaciones ambiguas y las pistas sin características permanecen en
la lista. Los MBID e ISRC pueden consultarse en
[MusicBrainz](https://musicbrainz.org/doc/MusicBrainz_API).

El [manifiesto de Contrastes](../data/demo.json) identifica las 16 grabaciones,
sus fuentes individuales, el enlace de descarga y el hash del original.
Los extractos de Kevin MacLeod son fragmentos recortados y recodificados bajo
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). El volumen medio se
mide sobre los extractos, mientras que las etiquetas y los BPM vienen del autor.
La segunda muestra usa datos [CC0 de AcousticBrainz](https://acousticbrainz.org/).
