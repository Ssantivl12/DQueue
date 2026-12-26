# Investigación de grabaciones

## De la biblioteca al catálogo común

Al iniciar sesión, volver al primer plano o recuperar la red, DQueue
comprueba las canciones guardadas y las listas accesibles. Agrupa avisos
cercanos con un margen de cinco minutos. La comprobación incremental omite
las listas completas cuyo `snapshot_id` no cambió mientras su copia siga vigente.
Se vuelven a contar también las canciones de esas listas. La medición manual y el
respaldo diario hacen una lectura completa. Al abrir listas también se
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
carecen de ánimo. Solo se muestran nombres, ISRC y MBID de MusicBrainz tras un
cruce único con los Parquet independientes. Si falta la coincidencia, deja el caso pendiente hasta disponer de una referencia independiente.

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
