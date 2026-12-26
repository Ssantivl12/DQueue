# DQueue hoy y la prueba que falta

13 de diciembre de 2026 · Revisión de `6ca77f6` en Windows · Investigación y propuestas, sin cambios de producto.

> Esta revisión describe el código anterior a la implementación del grafo.
> Los resultados posteriores, las decisiones del usuario y los límites vigentes
> están en el [registro de diseño](../DESIGN-NOTES.md#personal-graph-and-evidence-december-13).
> Para reproducir las cifras históricas hace falta la revisión `6ca77f6`.

La [línea base](../BASELINE.md) describe el punto de partida. Para evaluar la versión actual usé las [respuestas de la entrevista](../INTERVIEW-QUESTIONS.md#answer-status), el [registro posterior de implementación](../DESIGN-NOTES.md#first-implementation), el código y las pruebas. Esta nota amplía las [investigaciones previas](2026-11-16-music-sequencing.md) sin cambiar las decisiones del usuario.

**Objetivo observable.** Elegir una canción o reanudar una playlist propia, dejarla sonar y necesitar menos correcciones para mantener o cambiar de ambiente. Conservar cada aparición reproducible, incluidos duplicados y versiones. Respetar lo que ya sonó y lo que se saltó en esa pasada. Evitar descubrimiento automático, mezcla de audio y configuración obligatoria. La experiencia de uso prevista incluye Spotify.

**Diagnóstico.** Ya se puede investigar el orden. Falta demostrar que el repertorio real tiene señales útiles, que el reproductor sigue la sesión y que el oyente prefiere el resultado. La inversión con mayor valor inmediato es separar y medir esas tres incertidumbres antes de entrenar un modelo.

## Qué existe y qué aprende

| Capa | Evidencia y límites |
|---|---|
| [Secuenciador](../../dqueue/sequence.py#L71) | Algoritmo determinista. En cada paso escoge el menor coste entre las apariciones pendientes. Compara etiquetas, BPM, volumen o intensidad y, cuando existe, densidad de ataques. Penaliza información ausente. Combina 75 % de cercanía a la anterior y 25 % a la referencia cuando difieren. Mantiene ocho propuestas automáticas. La separación por artista se desactiva en comparaciones con URI de Spotify. |
| [Interacción](../../dqueue/sequence.py#L168) | Elegir otra pista cambia la referencia. Un salto pasa la aparición. Dos consecutivos introducen una penalización temporal a las parecidas a la última saltada. La cola manual va primero. Estas reglas son provisionales. Quedan por confirmar filtros iniciales, final de pasada y protección del orden manual (Q23, Q35 y Q36). |
| [Valoraciones](../../dqueue/main.py#L146) | SQLite separa canción y colocación para sesiones independientes. La clave es sesión y aparición. Reiniciar borra el historial y reutiliza los identificadores, por lo que falta conservar el contexto de cada transición si se quiere aprender de varias pasadas. Las sesiones con URI de Spotify son transitorias y rechazan valoraciones. |
| Modelos | En esta copia no encontré pesos, entrenamiento, inferencia de un modelo propio, ni un mecanismo que ajuste el orden a partir de las valoraciones. Los parámetros son manuales. [El catálogo](../../dqueue/catalog.py#L38) puede consumir predicciones ya hechas por terceros. Una probabilidad estimada de ánimo no identifica lo que el oyente quiere ahora. |

**Un detalle sobre los saltos.** En una sesión que empieza por selección directa, sin cola manual, tras saltar las dos primeras pistas el primer recálculo aún toma la segunda como anterior. El coste que depende de su distancia queda en `0,75d + 0,20(1 − d) = 0,55d + 0,20`. A igualdad de las demás señales todavía favorece la cercanía a esa canción. El ajuste atenúa la continuidad. Para estudiar cambios intencionales conviene comparar con una referencia basada en la última elección aceptada y medir también los giros no deseados.

## Qué se pudo reproducir

En Windows nativo, Python 3.12.16 y `uv` con el archivo de bloqueo, `uv run --locked pytest -q` pasó las nueve pruebas con un aviso de obsolescencia de Starlette sobre httpx. `uv run --locked ruff check dqueue scripts tests` y `uv run --locked python -m scripts.compare` terminaron con código 0. El cálculo inicial sobre 2.500 apariciones repetidas tardó 222,2 ms en una ejecución. Ese tiempo excluye importación, red, interfaz y reproducción.

### ¿Mejora el orden?

Repetí la comparación de [Contrastes](../../data/demo.json) con cada una de sus 16 pistas como inicio, sin intervención. Añadí dos reglas de comparación. Usé la distancia interna entre vecinas, donde menos significa mayor similitud. La última columna promedia la peor transición de cada recorrido.

| Método | Media | Primeras 3 | Últimas 3 | Media del máximo |
|---|---:|---:|---:|---:|
| Azar, 30 semillas por inicio | 0,6389 | 0,6373 | 0,6577 | 0,8545 |
| Ordenar por cercanía a la primera | 0,5694 | 0,4718 | 0,6464 | 0,7963 |
| Elegir la más cercana a la anterior | 0,4408 | 0,3580 | 0,5022 | 0,6792 |
| DQueue | 0,4443 | 0,3684 | 0,5207 | 0,6689 |

La distancia media de DQueue fue un 30,5 % menor que al azar. Frente al vecino más cercano, DQueue tuvo menor media en 5 inicios, empató en 3 y tuvo mayor media en 8. Su peor transición media fue algo menos distante. En las cinco pistas de AcousticBrainz ambos dieron 0,3854 de media. Estas diferencias pequeñas en muestras seleccionadas no establecen superioridad perceptiva. Los 16 inicios reutilizan las mismas canciones de un solo artista. La propia distancia favorece las reglas que la minimizan y puede penalizar un cambio deseado.

### ¿Responden los controles?

Probé con FastAPI `/api/coverage` y `/api/sessions`, cambiando de «Calma» a «Energía» sin avanzar y repitiendo desde cada inicio. En una sesión nueva en modo «Seguir» comparé el siguiente tema tras dos saltos con el que estaba previsto en tercer lugar. Descarté una medición que mezclaba saltos con un cambio de dirección. Los recuentos describen cambios de orden, sin juzgar si fueron acertados.

| Entrada | Pistas con algún dato | Siguiente distinta entre direcciones | Cambia algún puesto de la ventana | Dos saltos cambian la tercera |
|---|---:|---:|---:|---:|
| Contrastes | 16/16 | 12/16 | 16/16 | 2/16 |
| Mismas pistas sin etiquetas, con BPM y volumen | 16/16 | 0/16 | 0/16 | 0/16 |
| [Ejemplo AcousticBrainz](../../data/acousticbrainz-example.json) | 5/5 | 0/5 | 0/5 | 0/5 |

El [indicador del cliente](../../client/App.tsx#L152) cuenta cualquier dato musical. El [control de dirección](../../dqueue/sequence.py#L90) solo bonifica etiquetas concretas. Entre las siete salidas del catálogo reconoce directamente `mood_relaxed` y `mood_party`. Por ejemplo, `mood_aggressive` participa en la similitud pero no activa la etiqueta literal `aggressive`. En la muestra hay tres candidatas con `mood_relaxed` y ninguna con `mood_party`. Incluso una etiqueta compatible puede no cambiar el orden. Si todas las pistas importadas carecen de rasgos, las comparaciones empatan y el desempate por identificador tiende a reproducir el orden de entrada.

## Datos y modelos recuperables

El [informe del 3 de diciembre](2026-12-03-catalogo-musical.md) registra 7.564.215 grabaciones con rasgos, 1.656.497 accesibles por ISRC directo o redirigido, 88.812 con probabilidades y 80.161 con al menos una etiqueta al umbral de 0,75. Son, respectivamente, el 21,90 %, 1,17 % y 1,06 % del catálogo acústico para los últimos tres grupos. **Se desconoce la intersección de ISRC y etiquetas útiles en tus playlists.** La prueba anterior de 2.500 códigos los seleccionó entre las coincidencias existentes.

Esas cifras son históricas. Aquí faltan los Parquet, el informe compilado y los audios generados, excluidos de Git. `/api/catalog/stats` devolvió `{}`, la primera URL de audio de la demo devolvió 404 y al consultar solo los cinco identificadores del ejemplo se recuperaron 0/5 localmente. Los datos ya incluidos en el JSON sí funcionan. No había configuración activa del catálogo externo ni del cliente Spotify. No se probó audio real, web compilada ni Android en esta revisión.

| Fuente | Qué permite hacer y qué falta |
|---|---|
| [MusicBrainz](https://data.metabrainz.org/pub/musicbrainz/data/fullexport/) | Resolver ISRC a MBID de grabación, conservando ambigüedades. La ruta de [descarga fijada](../../scripts/download_catalog.sh) para `20261202-002233/SHA256SUMS` respondió HTTP 404. `LATEST` indicó `20261210-162346` y su manifiesto respondió 200 con la entrada de `mbdump.tar.bz2`. Para una reconstrucción, fijar la versión disponible y su hash, verificar el archivo y volver a medir. No descargué el volcado. La verificación completa del antiguo figura pendiente. En este Windows faltan además Bash, zstd y bzip2 en PATH y WSL no está instalado. |
| [AcousticBrainz](https://acousticbrainz.org/download) | El [constructor](../../scripts/build_catalog.py#L112) usa tres archivos de rasgos básicos y solo la muestra de alto nivel de 100.000 envíos. Hay [archivos completos](https://data.metabrainz.org/pub/musicbrainz/acousticbrainz/dumps/acousticbrainz-highlevel-json-20220623/) y una [API por lotes](https://acousticbrainz.readthedocs.io/api.html). Tras un primer intento que agotó 10 s, la consulta por los cinco MBID públicos con mayor margen devolvió HTTP 200 y los cinco registros. Probar primero con MBID de procedencia independiente. [La recogida terminó en 2022](https://acousticbrainz.org/), por lo que ampliar el archivo no resuelve las novedades. |
| [MediaEval Genre](https://zenodo.org/records/2553414) | El [cruce de investigación](../../scripts/build_genre_research.py) documenta 1.342.861 coincidencias con género. El secuenciador no lee ese Parquet. Distinguir las taxonomías y revisar las condiciones de uso. La presencia de anotaciones de Last.fm en MediaEval tampoco implica una integración directa con su API. |
| [MTG-Jamendo](https://github.com/MTG/mtg-jamendo-dataset) y [DEAM](https://zenodo.org/records/11400122) | Jamendo ofrece 18.486 pistas con etiquetas de ánimo o tema en su archivo específico. DEAM proporciona 1.802 piezas o fragmentos anotados en valencia y activación. Sirven para estudiar el carácter de la música. No aportan los juicios personales sobre qué debería sonar después. |
| [Essentia](https://essentia.upf.edu/models.html) | Sí existen pesos externos, entre ellos `mtg_jamendo_moodtheme-discogs-effnet` para etiquetas y `deam-msd-musicnn` para valencia y activación. Requieren audio utilizable y el extractor correspondiente, o representaciones compatibles. Revisar licencias por modelo y grabación. Un ISRC por sí solo no proporciona ese audio. |

Dos obstáculos concretos para aprovechar más datos son que [el enriquecedor CSV](../../scripts/enrich_playlist.py#L141) deja de buscar al encontrar una coincidencia local aunque solo aporte tempo, y que [el importador de Spotify](../../dqueue/spotify.py#L95) deja el identificador vacío si no obtiene rasgos. Después de importar resulta difícil separar «sin ISRC», «ambiguo» y «grabación identificada sin rasgos». En una auditoría independiente separaría esas causas antes de perder la información.

## Quién ha hecho algo parecido

| Antecedente y objetivo | Método y resultados publicados | Relación con DQueue |
|---|---|---|
| [Pampalk, Pohle y Widmer, ISMIR 2005](https://www.cp.jku.at/research/papers/pampalk_pohle_ismir_2005.pdf) · reducir intervenciones | Compararon cuatro heurísticas sobre 2.522 pistas. La D contrasta la distancia a las aceptadas y a las saltadas. En la simulación que solo acepta el género inicial, la mediana de saltos para conseguir 20 canciones bajó de 37 con referencia inicial fija a 11 con D. Para cambiar de guitarra jazz a bossa nova dio 6 y al revés 22. | Muy próximo a las redirecciones. Simularon oyentes con reglas de género, sin demostrar satisfacción real. Un salto por cansancio puede confundir al método. |
| [Smart Shuffle de Daniel Chen](https://github.com/danielchen115/smart-shuffle) · adaptar una cola desde cero | Agrupa canciones con k-means. Cada salto actualiza la puntuación de los grupos según la fracción omitida y la distancia a la pista. Reordena la cola. El repositorio describe un prototipo y no aporta una comparación controlada. | El ejemplo de código más cercano que encontré para saltos. Es distinto del producto homónimo de Spotify. No verifiqué su compatibilidad actual ni garantías sobre duplicados. |
| [Bittner y colaboradores, ISMIR 2017](https://archives.ismir.net/ismir2017/paper/000086.pdf) · suavizar un conjunto fijo | En el piloto usaron vectores acústicos y extendieron el orden por ambos extremos con el vecino disponible más cercano. En seis pares de listas, los curadores marcaron en promedio 2,4 transiciones abruptas de 29 frente a 4,2 al azar. En una lista aumentaron de 2,7 a 3,3. | Muy próximo al orden estático. Extender por el inicio puede desplazar la canción elegida. Un contraste solicitado puede ser correcto. |
| [DJ-MC, Liebman y colaboradores, 2019](https://www.cs.utexas.edu/~pstone/Papers/bib2html-links/MISQ2019-eladlieb.pdf) · aprender preferencias durante la sesión | Aprendizaje en línea y simulación Monte Carlo. En laboratorio, 47 personas evaluaron canción y transición por separado, con 25 escuchas iniciales aleatorias y 25 posteriores. Las transiciones recibieron mejor valoración que con el método que solo optimizaba canciones. Las valoraciones de canciones fueron comparables. | Es la mejor justificación para evaluar por separado «me gusta» y «encaja ahora». Requirió mucha interacción y seleccionaba de un catálogo. |
| [Moor y colaboradores, Spotify, CIKM 2023](https://mounia-lalmas.blog/wp-content/uploads/2023/11/cikmmoor.pdf) · aumentar escuchas completas | Estimaron la probabilidad de completar una pista según su posición y contexto previo y optimizaron el orden. Prueba A/B con 7 millones de usuarios en más de 80 mercados. Frente a un modelo sin contexto secuencial, +2,52 % de canciones terminadas y −2,73 % de saltos por sesión, en términos relativos. | Evidencia a gran escala de que el contexto importa. Usaron datos internos y midieron consumo. No cuantifica tu satisfacción ni la capacidad de atender un giro voluntario. |
| [SmarterPlaylists MOS](https://smarterplaylists.playlistmachinery.com/docs/mos-reference) · controlar varios objetivos | Elige una canción en cada paso ponderando continuidad, separación de artistas y metas por tramo. Puede detenerse por restricciones o por alcanzar un límite. La guía no presenta una prueba con oyentes. | Comparador configurable para arcos de energía. Comprobar que devuelva todas las apariciones antes de comparar. |
| [Smart Reorder](https://newsroom.spotify.com/2026-02-25/smart-reorder-playlist-mixing/), [Fewer Repeats](https://engineering.atspotify.com/2025/11/shuffle-making-random-feel-more-human) y [DJ de Spotify](https://newsroom.spotify.com/2026-11-10/dj-new-voices-controls/) · continuidad, variedad o dirección | Smart Reorder ordena por BPM y tonalidad. Fewer Repeats escoge entre órdenes aleatorios según escucha reciente. DJ permite cambiar de ambiente mediante recomendaciones. Las fuentes describen funciones y no publican una comparación del objetivo combinado de DQueue. | Probar cada función para su objetivo. DJ puede cambiar el repertorio. El azar de la demo tampoco representa Fewer Repeats. |

**Qué queda por demostrar.** Encontré antecedentes tanto de la adaptación por saltos como de la secuenciación de listas cerradas. No pude verificar en estas fuentes una solución que a la vez preserve todas las apariciones, respete decisiones manuales, permita giros intencionales y mantenga sincronizada la sesión de Spotify con menos correcciones. Esto delimita una hipótesis de utilidad personal. No acredita novedad científica.

## El problema de reproducción

[El cliente](../../client/App.tsx#L238) envía la actual, la cola manual y hasta ocho automáticas cuando se pulsa reproducir en Spotify. [El servidor](../../dqueue/spotify.py#L281) acepta hasta 40 URI por petición. No repone la ventana automáticamente en Spotify, ni incorpora el salto hecho en el otro reproductor. Una cola manual larga puede exceder el límite local. La importación cuenta aparte las pistas no reproducibles. Hay que distinguirlas de las canciones sin rasgos, que sí permanecen disponibles.

- **Acceso actualizado.** El [registro oficial de diciembre](https://developer.spotify.com/personal/documentation/web-api/references/changes/december-2026) corrige la restricción que aún aparece en el README. Se pueden leer playlists de usuarios accesibles según visibilidad y autorización, sin exigir ser titular o colaborador. Las [editoriales de Spotify](https://developer.spotify.com/personal/documentation/web-api/reference/get-playlists-items) quedan fuera. Development Mode pasó a Personal, hasta cinco usuarios según el [anuncio del 8 de diciembre](https://developer.spotify.com/blog/2026-12-08-updates-to-spotify-for-developers).
- **Control.** [Start/Resume](https://developer.spotify.com/personal/documentation/web-api/reference/start-a-users-playback) admite URI y requiere Premium. Spotify advierte que combinar comandos no garantiza su orden de ejecución. [Soloist](https://developer.spotify.com/personal/documentation/soloist) ofrece un cliente oficial para Windows x86-64, entre otros. Su [WebSocket](https://developer.spotify.com/personal/documentation/soloist/reference/websocket-api) publica cambios de pista y cola, con identificador por entrada cuando existe. Permite añadir una pista. No encontré reemplazo atómico de la cola en los comandos documentados. Un cambio de pista tampoco revela por sí solo la intención del oyente. Es una opción de prueba en ese dispositivo, sin asumir equivalencia con Android.
- **Condiciones de uso.** La [política de Spotify](https://developer.spotify.com/policy) y los [términos](https://developer.spotify.com/terms) restringen el análisis de contenido, el uso en modelos de IA y la integración con contenido de otros servicios. Incluyen metadatos, playlists y datos de usuario en el alcance y consideran reproducción el control de una app en segundo plano. Revisar también portada, atribución y enlaces, pues el cliente usa una imagen genérica. El [anuncio](https://developer.spotify.com/blog/2026-12-08-updates-to-spotify-for-developers) distingue altas nuevas de desarrolladores existentes, para quienes los cambios rigen el 7 de enero de 2027. El flujo mixto requiere revisión específica. Mantener separados el estudio independiente y las pruebas de control. No asumir que mover el cálculo al equipo local autoriza entrenar con contenido o eventos de Spotify.

## Próxima prueba propuesta

1. **Comprobar primero la viabilidad.** Revisar el flujo permitido y hacer una prueba de control con una lista corta y autorizada de más de nueve pistas. Incluir dos apariciones iguales, dos versiones, una elección manual, un salto externo y un cambio de dirección. Verificar si se puede seguir sonando al agotar la primera ventana sin reinicios, repeticiones involuntarias ni pérdidas. Si falla, resolver primero la reproducción.
2. **Medir cobertura útil.** Recuperar el catálogo anterior si existe o reconstruir la parte necesaria. Con una lista de procedencia autorizada y representativa de las colecciones de 800 y 2.500 pistas, separar por aparición y por grabación los casos sin identidad, ambiguos, con rasgos básicos, con etiquetas útiles para cada control y sin datos. Revisar versiones, temas recientes y distribución por artista. Enriquecer primero las coincidencias incompletas. Si faltan etiquetas, contrastar una regla simple de intensidad y densidad de ataques con los juicios del oyente.
3. **Aislar el valor de la adaptación.** Como piloto personal, propongo 12 pares de fragmentos de sesión independientes, tres por situación. Probar continuidad, salto aislado sin cambio de intención, cambio deliberado y agotamiento de un ambiente. Mantener repertorio, inicio y señal idénticos, alternar al azar qué método se oye primero y ocultar su nombre. Comparar DQueue con el vecino más cercano. El azar y una secuencia manual sirven de referencias adicionales.
4. **Decidir con evidencia.** Medir preferencia por sesión, correcciones involuntarias por diez decisiones automáticas, pistas hasta recuperar el rumbo y cambios no solicitados. Separar el gusto por la canción del acierto al colocarla. Como criterio provisional, continuar si se prefiere DQueue en más de la mitad de los pares y requiere menos correcciones, sin pérdidas ni repeticiones indebidas. Es una señal para iterar, sin pretensión de generalizar. Si empatan, conservar la regla más simple. Si hay datos suficientes y errores de colocación repetibles, probar un modelo pequeño de preferencia entre dos candidatas, con sesiones independientes reservadas para evaluación. Compararlo contra las mismas reglas antes de adoptarlo.

## Aprendizaje personal

**Prioridad confirmada el 13 de diciembre.** El oyente usa exclusivamente Spotify. Incluir una canción en una playlist propia indica que le gusta. Saltarla expresa «ahora no». El motivo puede ser cansancio, ánimo, momento o simple falta de ganas. El objetivo es mejorar las sesiones y construir etiquetas personales refinables con el uso. La monetización es secundaria. Las siguientes reglas son propuestas para discutir.

### Qué debería recordar

Que una canción guste ya aporta poca información para ordenar esta lista. La pregunta útil es qué canción de las pendientes encaja ahora, dada la dirección deseada. Propongo separar cuatro cosas.

| Señal | Efecto inmediato propuesto | Evidencia para futuras escuchas independientes |
|---|---|---|
| Saltar sin dar motivo | Pasar solo esa aparición. Si hay varios saltos, aflojar la continuidad, sin deducir un destino. | Sin penalización permanente, sin suponer qué falló. Tampoco tratar una escucha completa como un voto positivo. |
| «La escuché mucho» | Dejarla descansar temporalmente. | Preferencia temporal con caducidad y opción de deshacer. Evitar convertirla en etiqueta musical. |
| Elegir otra pista o pedir «más energía» | Dar prioridad al rumbo explícito y mantener la cola manual. | La elección orienta esta sesión. Solo una valoración de su encaje aporta un ejemplo explícito de transición. |
| «Encajó» o «No encajó» | Valorar ese momento. | Conservar la transición y la dirección vigentes en el momento de elegir. Una valoración desfavorable de A → B en calma puede coexistir con una favorable en energía. |
| «Para mí es intensa» | Corregir la interpretación personal de la grabación. | Dar prioridad a esa etiqueta al ordenar para el oyente. Mantener la predicción original, poder editar la etiqueta y distinguir versiones. |

No preguntaría por cada salto. Mantendría reproducción normal y una acción opcional de un toque. Para invertir poco esfuerzo, pediría aclaraciones solo cuando el sistema tenga dudas que afecten una próxima decisión. Por ejemplo, si dos fuentes discrepan, «¿La sientes tranquila o intensa?» con posibilidad de omitir. Energía y tono emocional pueden variar de forma independiente. Una canción melancólica puede resultar muy intensa.

### Cómo hacer que el dataset sirva

- **Grabación.** Identidad y versión, origen de cada rasgo, fecha, uso permitido y valores ausentes. Separar mediciones, predicciones externas y correcciones personales. Si falta identidad fiable, no propagar automáticamente una corrección a otras versiones.
- **Escucha.** Con datos independientes autorizados, distinguir sesión, pasada y aparición. Para una valoración conservar pista previa, pista actual, dirección al decidir, elección manual o automática y versión del método. Corregir una valoración de la misma escucha y valorar otra pasada son operaciones diferentes. Una primera pista puede recibir etiqueta propia, pero carece de transición previa.
- **Comprobación del fallo actual.** En una base temporal, la API aceptó con HTTP 200 «No encajó» para A → B en calma y, tras `restart`, «Encajó» para C → B en energía. Quedó una sola fila positiva para B y el segundo historial. [La clave actual](../../dqueue/main.py#L159) y el [reinicio](../../dqueue/sequence.py#L170) impiden reconstruir ambos ejemplos. Es una prioridad antes de recopilar valoraciones a largo plazo. No recuperar antecedentes perdidos por inferencia.
- **Aprender poco a poco.** Empezar con el orden actual más las correcciones personales. En contextos parecidos, usar como desempate valoraciones explícitas consistentes. Cuando haya pocos ejemplos o se contradigan, mantener el orden base. Evitar una tabla que necesite valorar cada pareja. Una playlist de 2.500 apariciones permite 6.247.500 pares dirigidos distintos entre posiciones. Conviene generalizar por rasgos y dirección si las pruebas lo justifican.
- **Separación de fuentes.** En Spotify mantendría las protecciones de la sesión actual. La vía propuesta para el dataset es un catálogo independiente por grabación, con etiquetas aportadas directamente al identificar la versión en ese catálogo y pruebas de transición de procedencia independiente. Una valoración mezclada con historial, metadatos o contexto de Spotify no queda automáticamente autorizada por haberla pulsado en DQueue. Hasta validar el flujo, no usaría esos datos para entrenar ni enviaría la biblioteca a proveedores externos. Véanse las [condiciones expuestas arriba](#el-problema-de-reproducción).
- **Prueba que decide si conservar el cambio.** Comparar el orden base, el mismo orden con etiquetas personales y, después, el que además usa juicios de colocación. Para cada comparación reservar sesiones posteriores y mantener igual el conjunto y la señal. Contar correcciones por diez elecciones automáticas, giros no pedidos y preferencia del oyente. Excluir los cambios de rumbo voluntarios del recuento de errores. Si la personalización no aporta una mejora consistente, conservar las etiquetas editables sin aumentar el peso del historial.

### Comprobaciones nuevas con datos públicos, sin audio local

**AcousticBrainz.** Guardé [15 mediciones y predicciones](sources/2026-12-13-acousticbrainz-sample.csv) de las cinco grabaciones del ejemplo, obtenidas mediante la [API pública](https://acousticbrainz.readthedocs.io/api.html). Para cada MBID tomé hasta los cuatro primeros envíos, en orden de envío. Las columnas finales son puntuaciones de clasificadores. `available` es el total declarado por grabación, `offset` identifica el envío y `intensity` corresponde a `average_loudness`. El CSV contiene datos de fuente, sin juicios personales.

En «You Look Like I Need a Drink», el primer envío obtuvo 0,809 en `relaxed` y los tres siguientes entre 0,045 y 0,072. Para «Colors And The Kids», `electronic` pasó de 0,979 a valores entre 0,027 y 0,030. Los envíos pueden estar correlacionados o contener errores. La mediana sirve para probar sensibilidad, sin decidir qué versión tiene razón.

Mantuve intacto el motor y probé tres representaciones en memoria, con cada pista como inicio. En las dos variantes agregué por mediana de cada columna dentro del MBID y conservé el umbral de 0,75 para las siete etiquetas. Medí en cuántos inicios cambió la próxima pista respecto a «Seguir».

| Datos de entrada | Calma | Energía | Calma frente a Energía |
|---|---:|---:|---:|
| JSON del repositorio | 0/5 | 0/5 | 0/5 |
| Sustituir solo etiquetas por las derivadas de las medianas | 3/5 | 0/5 | 3/5 |
| Además usar medianas de BPM, intensidad y densidad de ataques | 5/5 | 0/5 | 5/5 |

La diferencia viene íntegramente de «Calma». En esta muestra «Energía» sigue sin candidatas bonificadas. Una prueba posterior útil sería comparar la energía percibida por el oyente con una estimación de intensidad y densidad rítmica. Ni la presencia de una etiqueta de fiesta ni el BPM bastan para definirla de antemano.

**Grabaciones recientes.** Consulté [etiquetas](https://labs.api.listenbrainz.org/bulk-tag-lookup) y [relaciones por sesiones](https://labs.api.listenbrainz.org/similar-recordings) con identificadores públicos. Para similitud usé `session_based_days_7500_session_300_contribution_5_threshold_15_limit_50_skip_30_top_n_listeners_1000`. Solo conté como utilizables las relaciones con otro MBID exacto del mismo conjunto. No incorporé recomendaciones externas.

| Muestra | Etiquetas directas en la consulta por lotes | Con algún vecino devuelto | Con vecino dentro de la misma lista |
|---|---:|---:|---:|
| Cinco temas del ejemplo | 3/5 | 2/5 | 0/5 |
| Siete temas seleccionados de [Billboard 2025 en MusicBrainz](https://musicbrainz.org/series/cfaee72b-2d3e-40a3-a8fd-f4b5846b4be9) | 0/7 | 6/7 | 3/7 |

Las tres grabaciones con conexiones internas fueron [Die With a Smile](https://musicbrainz.org/recording/098ed81a-fa33-4212-ac6d-2cc19dde5fef), [Birds of a Feather](https://musicbrainz.org/recording/3a7e1970-069c-4761-a6b2-9046e54406bc) y [Espresso](https://musicbrainz.org/recording/d3efc8d3-90e7-4696-8eda-2cab5ebc050d). Cada una encontró a las otras dos. [DtMF](https://musicbrainz.org/recording/5098d5cd-7f48-4cd7-8928-43e4f84cae0f), [BAILE INoLVIDABLE](https://musicbrainz.org/recording/587289b2-90f4-4aea-b3c4-8a0aee6bf661), [EoO](https://musicbrainz.org/recording/d57ffa1d-4670-4627-a2ff-b4d39e282a85) y [NUEVAYoL](https://musicbrainz.org/recording/c5eee37f-9f97-48c9-b2e9-ffd20a6bb06e) no encontraron otro miembro de la muestra. Por ejemplo, la ficha directa de BAILE INoLVIDABLE sí muestra géneros donde la consulta por lotes quedó vacía. Es una muestra pequeña y deliberada, ajena a la cuenta del oyente. Una relación comunitaria indica afinidad potencial, sin especificar ánimo o dirección preferida.

**Orden de fuentes recomendado.** Empezar por identidad y géneros directos en MusicBrainz, distinguiendo [datos principales y suplementarios](https://musicbrainz.org/doc/About/Data_License). Complementar con AcousticBrainz y, como señal débil, afinidades públicas de ListenBrainz cuando existan dentro del conjunto. Priorizar etiquetas personales para huecos y discrepancias. Entre opciones externas, [FreqBlog](https://freqblog.com/) permite buscar por ISRC o MBID pero [limita almacenamiento y exportación](https://freqblog.com/terms.html). [SoundStat](https://soundstat.info/terms.html) publica una licencia para conservar resultados y entrenar bajo cuenta de pago. Antes de invertir habría que verificar identificadores admitidos, procedencia, calidad y cobertura adicional con material independiente. No se contrataron servicios ni se enviaron datos privados.

## Reproducción de las comparaciones adicionales

Desde la raíz, ejecutar este bloque en PowerShell con `uv`. Usa los manifiestos incluidos, sin audio, red de datos musicales ni cuenta. Reconstruye las columnas de distancia y los cambios de orden con el motor directamente. Los recuentos se contrastaron además por la API como se describe arriba.

```powershell
$env:PYTHONUTF8 = '1'
@'
import json
from itertools import pairwise
from pathlib import Path
from random import Random
from statistics import mean
from dqueue.sequence import Action, Track, apply, distance, make_session

def check(name, rows):
    tracks = [Track.model_validate(t) for t in rows]
    ids = list(range(1, len(tracks) + 1))
    def d(i, j):
        return distance(tracks[i-1], tracks[j-1])
    def metrics(seq):
        assert sorted(seq) == ids
        ds = [d(i,j) for i,j in pairwise(seq)]
        return mean(ds), mean(ds[:3]), mean(ds[-3:]), max(ds)
    def averages(items):
        return [mean(col) for col in zip(*items)]
    def act(s, kind, **fields):
        apply(s, Action(kind=kind, revision=s.revision, **fields))
    scores = {m: [] for m in ['azar', 'inicial', 'anterior', 'DQueue']}
    changes = []
    for i in ids:
        rest = [j for j in ids if j != i]
        scores['azar'].append(averages(metrics([i]+Random(k).sample(rest,len(rest)))
                                        for k in range(30)))
        scores['inicial'].append(metrics([i]+sorted(rest,key=lambda j: d(i,j))))
        near = [i]
        while rest:
            j = min(rest, key=lambda j: d(near[-1],j))
            near.append(j)
            rest.remove(j)
        scores['anterior'].append(metrics(near))
        s = make_session('test', name, tracks)
        act(s,'play',id=i)
        def window(direction):
            tmp = s.model_copy(deep=True)
            act(tmp,'direction',direction=direction)
            return tmp.upcoming
        a, b = window('calma'), window('energia')
        skipped = s.model_copy(deep=True)
        for _ in range(2):
            act(skipped,'skip',id=skipped.current_id)
        changes.append((a[0]!=b[0], a!=b, skipped.current_id!=s.upcoming[1]))
        while s.current_id is not None:
            act(s,'finish',id=s.current_id)
        scores['DQueue'].append(metrics([e.id for e in s.history]))
    print(name, 'cambios', list(map(sum,zip(*changes))))
    for method, results in scores.items():
        print(method, [round(n,4) for n in averages(results)])

for name in ['demo', 'acousticbrainz-example']:
    rows = json.loads(Path('data',name+'.json').read_text(encoding='utf8'))['tracks']
    check(name, rows)
    if name == 'demo':
        check('sin etiquetas', [dict(t,tags=[]) for t in rows])
'@ | uv run --locked python -
```
