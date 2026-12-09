# Catálogo musical para DQueue

3 de diciembre de 2026. Esta investigación amplía las notas de trabajo de DQueue.

El objetivo es cubrir las pistas de una playlist con evidencia sobre ritmo, intensidad, estilo y ánimo. La unidad del catálogo es la **grabación**. Una versión en vivo, un remix y una edición de estudio pueden compartir título y artista. Las apariciones repetidas de una pista siguen siendo entradas distintas en la playlist.

## Fuentes y criterio de unión

| Fuente | Qué aporta | Uso en DQueue |
| --- | --- | --- |
| [AcousticBrainz, exportación final de 2022](https://acousticbrainz.org/download) | Tres CSV de ritmo, dinámica y tonalidad. Cada uno contiene 29.460.584 envíos, incluidas mediciones repetidas. | Agrupar por MBID, usar el primer envío registrado y conservar valores ausentes. CC0. |
| [AcousticBrainz, muestra de clasificadores](https://acousticbrainz.org/data) | Probabilidades para siete atributos acústicos y de ánimo. | Guardar las probabilidades. La aplicación etiqueta a partir de 0,75, un umbral provisional. El resultado de un clasificador es una estimación. CC0. |
| [MusicBrainz, exportación del 2 de diciembre](https://data.metabrainz.org/pub/musicbrainz/data/fullexport/20261202-002233/) | Identidad, créditos, duración e ISRC de las grabaciones. | Resolver el ISRC a un MBID cuando corresponde a una sola grabación en el catálogo de origen. [Licencia CC0 para el núcleo](https://musicbrainz.org/doc/About/Data_License). |
| [MediaEval AcousticBrainz Genre](https://doi.org/10.5281/zenodo.2553414) | Géneros y subgéneros de Discogs, Last.fm y Tagtraum para grabaciones con MBID. | Conservar fuente, partición y etiquetas para evaluar desacuerdos. CC BY-NC-SA 4.0. |

El nombre y el artista sirven para recuperar candidatos cuando falta un identificador. El importador deja esa búsqueda como opción y marca sus resultados como candidatos. Los ISRC extraídos de etiquetas de archivos por AcousticBrainz quedan como dato de origen. La resolución automática usa códigos de MusicBrainz con una sola grabación asociada o un emparejamiento explícito en un archivo local. MusicBrainz y AcousticBrainz cuentan grabaciones, mientras que la aplicación mide la cobertura sobre cada aparición en la playlist.

## Resultados medidos

| Evidencia | Grabaciones únicas |
| --- | ---: |
| Catálogo de identidad de MusicBrainz | 41.212.734 |
| Catálogo acústico unido por MBID | 7.564.215 |
| Rasgos acústicos y registro de identidad con el mismo MBID | 6.764.751 |
| BPM entre 35 y 260 | 7.563.374 |
| Densidad de ataques | 7.564.121 |
| Intensidad relativa | 7.564.118 |
| BPM, densidad de ataques e intensidad disponibles a la vez | 7.563.357 |
| Coincidencia con etiquetas de género | 1.342.861 |
| Coincidencia con dos o más fuentes de género | 714.481 |
| Rasgos acústicos y acceso por ISRC mediante el mismo MBID | 1.617.704 |
| Acceso por ISRC adicional mediante redirección oficial de MBID | 38.793 |
| Acceso total por ISRC | 1.656.497 |
| Probabilidades de ánimo disponibles | 88.812 |
| Al menos una etiqueta de ánimo al umbral de 0,75 | 80.161 |

Incluso con el primer envío seleccionado, los CSV contenían 234 MBID repetidos. El cruce colapsa estas filas y deja como ausentes los atributos cuyos valores discrepan. En MediaEval, el cruce recuperó 1.342.861 de las 1.348.190 grabaciones anotadas. La coincidencia entre fuentes indica que varias anotaron la misma grabación. El grado de acuerdo sobre sus etiquetas requiere evaluación propia.

MusicBrainz aportó 6.364.719 códigos ISRC que identifican una sola grabación en su catálogo. El índice se construyó con las tablas completas de grabaciones, ISRC, créditos y redirecciones, extraídas del volcado oficial. Si faltan datos acústicos para el MBID vigente, DQueue usa una redirección oficial cuando apunta a esa grabación y hay un único MBID anterior con datos. La verificación SHA-256 del volcado entero queda pendiente mientras se descargan las tablas restantes.

La comprobación de ISRC empezó con 48 códigos publicados en las etiquetas de la muestra de AcousticBrainz, con 12 elegidos por tener más de un MBID declarado. De esos códigos, 23 coincidieron de forma unívoca con MusicBrainz, ocho remitieron a un MBID distinto, tres devolvieron varias grabaciones, dos faltaban y 12 consultas no dieron una respuesta utilizable. La muestra está deliberadamente sesgada hacia casos difíciles. Es evidencia del riesgo de usar los códigos declarados por la muestra como fuente de identidad.

DQueue utiliza BPM, densidad de ataques e intensidad relativa cuando están disponibles. La escala de intensidad de AcousticBrainz queda separada de los dB de la demo. La complejidad dinámica y la tonalidad están disponibles para analizar casos. MediaEval incluye taxonomías diferentes y, en Discogs, etiquetas de álbum propagadas a pistas. Las tres fuentes pueden discrepar incluso cuando el MBID coincide. La recolección acústica acabó en 2022, por lo que tendrán menor cobertura las playlists con lanzamientos recientes.

## Qué se puede reutilizar de otros proyectos

| Proyecto | Qué hizo | Qué se puede aplicar |
| --- | --- | --- |
| [GRAIL, ISMIR 2015](https://ismir2015.ismir.net/LBD/LBD35.pdf) | Cruzó identificadores de servicios musicales mediante ISRC, artista, título y contexto de álbum. | Usar identificadores primero. Para revisar una coincidencia ambigua, comparar duración, título, edición y posición en el álbum. |
| [Ortham, Music Streaming Stats](https://github.com/Ortham/music-streaming-stats) | Pasó de Spotify a MBID/ISRC y a AcousticBrainz para enriquecer música escuchada. | Separar referencias de reproducción de descriptores acústicos. DQueue prepara archivos locales para consultar miles de pistas de una vez. |
| [ListenBrainz MBID Mapper](https://listenbrainz.readthedocs.io/en/latest/developers/mapping.html) | Indexa texto de grabación y artista en Typesense e intercambia índices de forma atómica. | Recuperar candidatos por texto y reconstruir el catálogo fuera de la API. DQueue conserva el MBID de grabación específico. |
| [MediaEval AcousticBrainz Genre](https://multimediaeval.github.io/2018-AcousticBrainz-Genre-Task/data/) | Evaluó clasificaciones multietiqueta y separó los álbumes de entrenamiento y prueba. | Conservar las anotaciones por fuente. Separar por álbum o artista al evaluar predicciones para evitar casi duplicados. |
| [Music4All-Onion](https://zenodo.org/records/15394646) | Organizó 26 modalidades adicionales para 109.269 canciones y publicó datos de escucha. | Separar audio, anotaciones y comportamiento. Parte de sus atributos base procede de Spotify. DQueue usa descriptores de fuentes independientes. |
| [DISCO-10M](https://arxiv.org/abs/2306.13512) | Emparejó enlaces de Spotify y YouTube mediante similitud de metadatos y audio. | Usar evidencia de audio y metadatos para verificar pares difíciles si DQueue dispone de audio autorizado. |

## Reproducir y consultar

El [endpoint de catálogo](http://127.0.0.1:8000/api/catalog/stats) publica la cobertura. Los resultados se guardan en `data/catalog/built/report.json` y `genre-research.json`. `features.parquet` conserva una fila por MBID. `genre-research.parquet` contiene el cruce materializado de géneros con ritmo, intensidad y la muestra de ánimo, con fuente y partición por fila. La compilación verifica los hashes publicados antes de ingerir cada archivo completo. El resultado de la auditoría de identidad puede consultarse en `isrc-audit.json` y reproducirse con `DQUEUE_DATA_CONTACT` y `uv run python -m scripts.audit_isrc`.

La descarga usa `curl`. La preparación usa `zstd`, `bzip2` y DuckDB instalado por `uv sync`. Si está disponible, se usa `lbzip2` para descomprimir MusicBrainz en paralelo.

```bash
bash scripts/download_catalog.sh acoustic
uv run python -m scripts.build_catalog --phase all
bash scripts/download_catalog.sh genres
uv run python -m scripts.build_genre_research
bash scripts/download_catalog.sh identity
uv run python -m scripts.build_catalog --phase identity
```

Para evaluar una playlist real importada, compara cuántas pistas tienen BPM, intensidad, etiquetas o cualquier dato. Las métricas del catálogo indican qué se cruzó localmente. La proporción de pistas que coinciden en una playlist depende de su repertorio. La interfaz muestra las pistas con datos y `POST /api/coverage` desglosa la cobertura por señal.

Una prueba del endpoint con 2.500 ISRC tomados del propio cruce completó la consulta en 0,41 segundos. Sirve para probar el tamaño de lista y el camino de importación. La selección de la prueba excluye los códigos sin coincidencia, así que la medición de cobertura para una playlist real sigue pendiente.

**Cita del conjunto de géneros:** Bogdanov, D., Porter, A., Schreiber, H., Urbano, J. y Oramas, S. (2019). *The AcousticBrainz Genre Dataset: Multi-Source, Multi-Level, Multi-Label, and Large-Scale*. ISMIR. [Datos y licencia](https://zenodo.org/records/2553414).
