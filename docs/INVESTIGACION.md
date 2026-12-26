# Investigación de grabaciones

## De la biblioteca al catálogo común

Al iniciar sesión, volver al primer plano o recuperar una red permitida, DQueue
consulta la fecha de revisión local. Con Wi-Fi o la opción de datos móviles,
la comprobación automática se realiza al vencer el plazo de seis horas.
La comprobación incremental omite
las listas completas cuyo `snapshot_id` no cambió mientras su copia siga vigente.
Se vuelven a contar también las canciones de esas listas. La medición manual y la
primera lectura hacen una comprobación completa. Al abrir listas también se
detectan faltantes. El informe manual y la tarea automática comparten una sola lectura simultánea.
Los fallos transitorios se reintentan. Una playlist sin permiso se marca
como parcial. Los botones de medición y actualización siguen siendo opcionales.

Los teléfonos envían al catálogo común un identificador calculado con
SHA-256 de `recordings-v1|` seguido del ISRC normalizado o, si falta, el
ID de pista. También envían si hay ISRC y los campos que faltan. La huella
permite cruzar grabaciones con un índice independiente. No implica anonimato
frente a quien conoce el identificador de partida. No se guardan usuarios,
playlists, títulos ni eventos de escucha en la base compartida. Cada teléfono
recuerda los envíos por cuenta y conserva los pendientes sin confirmar. La
clave única en SQLite une aportes de distintas cuentas y los reintentos.
Cuando falta el ISRC y los identificadores cambian, dos ediciones pueden
quedar separadas. Las repeticiones intencionales en la cola se conservan.

Las revisiones publicadas se descargan al abrir, al volver al primer plano,
al reconectar y tras el aviso del servidor por SSE. La conexión autenticada
solo recibe avisos de cambio. La app consulta las revisiones pendientes
y mantiene una comprobación de respaldo cada seis horas en primer plano.
No se necesitan tareas cron. Se actualizan
las etiquetas y medidas de la lista abierta sin interrumpir la reproducción
ni modificar posiciones ya planificadas. Repite el informe para recalcular
sus porcentajes. El índice de la APK permanece como base. IndexedDB guarda
las correcciones, el avance y los pendientes en almacenes separados de 0.5.
El catálogo común no importa el historial privado de versiones anteriores.

## 1. Consultar pendientes

Desde la raíz en PowerShell, con acceso SSH al alias `homelab` y los índices
`isrc.parquet` e `identity.parquet` del [catálogo local](CATALOGO.md), ejecuta
[la herramienta](../scripts/research.py). El perfil predeterminado es `shared`.
El selector `--profile` se reserva para el archivo privado de la versión 0.5.

```powershell
uv run --locked python -m scripts.research pending --limit 20
uv run --locked python -m scripts.research pending --days 7 --limit 20
```

La antigüedad del servidor empieza al recibir cada huella. Usa `--days 0` (predeterminado) para
ver las recién llegadas y `--offset 20` para continuar. Se priorizan las que
carecen de ánimo. Un ISRC único tiene prioridad. El índice de la APK sigue
excluyendo los códigos que apuntan a varias grabaciones.

### Ampliar la identificación en el equipo del operador

`uv run --locked python -m scripts.research identify` lee las huellas
compartidas por SSH y cruza los códigos de los archivos locales. No consulta
un perfil ni envía las huellas a los proveedores. Guarda el resultado fuera
de Git en `built/research-identities.json`. Repite el comando después de
actualizar las fuentes. Si cambia la versión de MusicBrainz se ignora el
índice anterior. `pending` muestra los candidatos y las fuentes en `research`.

El proceso de catálogo genera `built/ambiguous-isrc.parquet`. Para las
fuentes opcionales utiliza estos archivos bajo `data/catalog`.

* En `raw/metadata`, [KKBOX](https://www.kaggle.com/datasets/bvmadduluri/wsdm-kkbox)
  aporta `songs.csv` y `song_extra_info.csv`. Se omiten usuarios y escuchas.
* En esa carpeta, los Parquet de [TalkPlayData](https://huggingface.co/datasets/talkpl-ai/TalkPlayData-Extra-Track-Metadata)
  llevan el prefijo del conjunto, por ejemplo `TalkPlayData-Extra-Track-Metadata-`.
  Solo se usan ISRC, nombre, artista y duración disponible para investigación local.
* `wikidata.csv` contiene `item,isrc,mbid` de [Wikidata](https://www.wikidata.org/wiki/Wikidata:WikiProject_Music).
  La consulta general es `SELECT ?item ?isrc ?mbid WHERE { ?item wdt:P1243 ?isrc . OPTIONAL { ?item wdt:P4404 ?mbid } }`.
* Para otra fuente independiente autorizada usa `raw/metadata/independent.csv`
  con `isrc,title,artist,duration_ms,source`. La fuente debe ser una URL HTTPS.
* Las contribuciones originales de AcousticBrainz se leen desde
  `built/submitted/*.tar.csv` con `isrc,mbid,title,artist,duration_ms`.
  Para extraerlas de los 30 archivos verificados del catálogo completo,
  ejecuta `uv run --locked python -m scripts.research_submissions` una vez
  antes de `identify`. La preparación se puede reanudar por archivo.

`identified` indica que hay metadatos para investigar, `code_only` que solo
hay un código, `conflict` que las fichas difieren y `ambiguous` que la
versión sigue abierta. Para proponer un
MBID como `resolved`, se compara título, artista y duración con un margen
de 1,5 segundos. Si otra versión está a 3 segundos o menos, o carece de
duración, se exigen además dos fuentes que apunten al mismo MBID. Los
enlaces contradictorios impiden resolverlo. Revisa las ediciones antes de
publicar. Identificar una canción no mejora por sí solo la cobertura acústica.

### Revisar propuestas del teléfono

Desde 0.11, cada cuenta puede activar el envío adicional de ISRC y duración
en Perfil. El servidor verifica la huella y conserva una propuesta por
grabación y duración en el conjunto compartido. Si dos duraciones difieren
se revisan por separado. No se conserva el remitente en esa tabla. La API
móvil no devuelve propuestas, decisiones ni fuentes. La lista por SSH queda
separada del cruce automático y de las publicaciones.

```powershell
uv run --locked python -m scripts.research proposals
@{
  ref = Read-Host 'Referencia de la propuesta'
  duration_ms = [int](Read-Host 'Duración recibida en milisegundos')
  decision = Read-Host 'accepted o rejected'
  source = Read-Host 'URL HTTPS de la evidencia contrastada'
} | ConvertTo-Json -Compress | uv run --locked python -m scripts.research decide
```

Una decisión revisada no se reabre con los reintentos. Incluso aceptada,
la propuesta queda como evidencia de identidad. Para añadir medidas o
etiquetas al catálogo se requiere la revisión independiente del apartado 3.

## 2. Investigar con Codex u otra IA externa

El operador puede pedir a Codex que consulte el lote por SSH desde este proyecto.
La app nunca llama a una IA al escuchar música. Para usar otra IA, comparte solo
los metadatos públicos necesarios obtenidos de fuentes independientes. Conserva
localmente las huellas, los perfiles, el historial, las listas y el contenido de
Spotify. No compartas credenciales, audios, bases de datos ni respuestas personales.

1. Confirma el ISRC y el MBID de la grabación. Contrasta artista, título, edición,
   colaboradores y duración. Descarta covers, directos o remixes incompatibles.
   Una duración parecida por sí sola no demuestra identidad.
2. Pide enlaces al sello, fichas técnicas o reseñas que describan esa grabación.
   Abre cada fuente y verifica el valor, la unidad y su procedencia. Comprueba
   los permisos de reutilización. La IA ayuda a localizar y contrastar evidencia.
   Su respuesta por sí sola no justifica publicar.
3. Guarda solo lo respaldado. Un BPM documentado no permite deducir sonoridad,
   ataques, valencia ni cómo se sentirá una persona. Una descripción editorial
   puede justificar una etiqueta común. Si hay conflicto, registra una hipótesis
   o deja el campo pendiente.

**Ejemplo de pedido**

> Investiga esta grabación de MusicBrainz. Comprueba la versión y busca fuentes
> para el tempo y las etiquetas de ánimo. Devuelve cada campo con su URL,
> evidencia, unidad y dudas. Omite lo que no puedas verificar.

## 3. Guardar y verificar

El ejemplo siguiente registra una hipótesis sin publicarla. Conserva la última
revisión del caso en `previous` para que una edición concurrente no se pierda.
Para publicar etiquetas verificadas usa `curated`, para medidas
`measured` y para evidencia publicada `documented`. Registra fuentes
diferentes en revisiones separadas. `retract` retira los campos enviados
con valor nulo y restaura los valores base. Revisa el historial después de
guardar. Las operaciones de escritura solo están disponibles vía SSH.

Elige una referencia de la lista y consulta su historial. El ejemplo pide la
fuente y la observación antes de guardar. Si lo adaptas para publicar, verifica
primero qué campos ya tienen valor.

```powershell
$OutputEncoding = [Text.UTF8Encoding]::new($false)
$referencia = Read-Host 'Referencia de 12 caracteres'
$caso = uv run --locked python -m scripts.research pending --ref $referencia | ConvertFrom-Json
if ($caso.items.Count -ne 1) { throw 'Caso ausente o ambiguo' }
$revision = $caso.items[0].previous
uv run --locked python -m scripts.research history $referencia
$fuente = Read-Host 'URL de la fuente'
$observacion = Read-Host 'Evidencia, dudas y asistencia de IA'
@{
  ref = $referencia
  previous = $revision
  method = 'hypothesis'
  source = $fuente
  note = $observacion
  values = @{ tags = @('nostalgia') }
} | ConvertTo-Json -Depth 4 -Compress | uv run --locked python -m scripts.research save
uv run --locked python -m scripts.research history $referencia
```

Solo cambian los campos incluidos en cada revisión. `scores` admite de una
a doce puntuaciones de ánimo entre 0 y 1. `valence` y `arousal` usan la misma
escala para agrado y activación. `tempo` usa BPM,
`ab_loudness` es la medida normalizada de AcousticBrainz entre 0 y 1 y
`onset_rate` usa ataques por segundo. No mezcles dB o LUFS con sonoridad
normalizada. `tags` reemplaza la lista completa con hasta 12 términos de 2 a
32 caracteres en minúsculas. Conserva los términos ya aprobados al añadir otros.
Usa `acoustic`, `aggressive`, `electronic`, `happy`, `party`, `relaxed` y
`sad` para los siete conceptos originales. Otros términos como `nostalgia`
participan en el cálculo de similitud por coincidencia exacta. No alteran
por sí solos las reglas de energía. No se recompila la app para cambios de
datos. Para nuevas funciones, permisos o tipos de medida puede hacer falta
otra versión.

## 4. Confirmar la entrega

En la respuesta de [save](../dqueue/mobile_research.py), comprueba `revision`
y `published`. Una hipótesis queda en el historial sin modificar el catálogo.
`unchanged` indica que el valor ya estaba aplicado. Ante un conflicto, vuelve
a leer el historial y revisa la propuesta antes de actualizar `previous`.
Una notificación `deferred` deja la actualización disponible para la próxima
consulta. Evita reenviarla a ciegas.

Consulta el caso otra vez con `pending --ref`. Pueden quedar otros campos abiertos.
Para comprobar el efecto en una biblioteca, usa la [medición de Android](ANDROID.md).
Los pendientes globales y el recuento de una cuenta tienen denominadores distintos.
Las interpretaciones personales se guardan mediante el flujo privado de la app.
El catálogo común rechaza el método `personal`.
