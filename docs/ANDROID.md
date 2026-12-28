# DQueue para Android

Desde 0.16.1, cuando saltas una canción en DQueue, el historial privado
puede guardar la posición de reproducción y la duración. Si Spotify no
confirma qué pista estaba sonando o falta la posición, el salto se guarda
sin tiempo. Una pausa, una reanudación o un avance manual pueden hacer
que el punto del salto difiera del tiempo que escuchaste. Saltar al final
de una canción no se convierte en una valoración personal.

Desde 0.16.0 la cola se recalcula al saltar. En **Similares** puedes indicar
**No encajó · Cambiar** para pedir una alternativa de inmediato. Se conservan
las elecciones manuales. **Mi sesión** permite valorar satisfacción, esfuerzo
y, si quieres, cuántas propuestas tuviste que corregir.

Con la cuenta conectada, el historial privado registra mandos de DQueue,
resultados, posiciones, huellas por cuenta y valoraciones. Los intentos
fallidos también cuentan. Las acciones externas en Spotify y la navegación
general quedan fuera. Vuelve a conectar Spotify para autorizar la lectura
del estado del reproductor al editar la cola si falta ese permiso.

En **Perfil → Activar propuestas** puedes permitir que este teléfono envíe
el ISRC y la duración en milisegundos de grabaciones pendientes. La opción
empieza desactivada en cada cuenta. La app busca primero en las listas
guardadas, incluso si ya envió las huellas. Si faltan listas o duraciones
antiguas, solicita una lectura completa con la red permitida. El código permite
identificar la grabación. El servidor autentica el envío, omite la cuenta
en la tabla de propuestas y reserva la revisión al operador. Ninguna
propuesta modifica por sí sola la cola ni las medidas musicales.
**Desactivar propuestas** cancela los envíos pendientes. Los que ya salieron
del dispositivo pueden quedar registrados. La sincronización habitual de
huellas continúa.

[DQueue 0.16.1](https://dqueue.salguerosantiago.dev/) funciona en Android 8 o posterior con
WebView actualizado. Puedes instalarla sobre la versión anterior. La interfaz,
el motor de cola y un índice musical compacto van dentro de la APK.

Toca el logo para volver al inicio sin perder la cola. Pulsa ☰ para abrir
el menú lateral. Para cerrarlo, toca fuera o desliza el panel hacia la izquierda
al menos un cuarto de su ancho. También puedes usar la X, Atrás o Escape.
La marca de verificación indica la sección abierta. Las acciones principales
van en naranja. El contorno indica el foco del teclado. En **Archivos locales**
puedes cancelar antes de confirmar que quieres quitar las copias.

| Opción | Para qué sirve |
| --- | --- |
| Inicio | Escuchar favoritas, abrir una playlist o retomar la sesión desde la flecha de regreso. |
| Perfil | Comprobar la cuenta y Spotify, activar o desactivar propuestas y cerrar sesión. |
| Archivos locales | Elegir archivos, continuar, reemplazar la lista o quitar las copias del dispositivo. |
| Sincronización | Actualizar la biblioteca o el catálogo, elegir la red y consultar los pendientes. |
| Medir cobertura | Ver el detalle de las canciones clasificadas y pendientes. |
| Actualizaciones | Consultar la versión instalada y buscar una nueva APK. |

En **Sincronización**, **Actualizar biblioteca** revisa las guardadas y las
playlists de Spotify y reutiliza las listas sin cambios. **Actualizar catálogo**
consulta las correcciones de datos musicales y reintenta los envíos pendientes.
Al terminar verás la revisión y la hora de la última consulta de esta sesión.
Si falta la red permitida, la app espera a recuperarla.

**Propuestas de identificación** muestra cuántas grabaciones de este dispositivo
tienen acuse de recibo y cuántas quedan por enviar. El teléfono envía lotes
de hasta 200 cuando hay propuestas. El servidor deduplica por grabación y
duración. Recibir una propuesta solo la deja disponible para revisión manual.

Puedes hacer capturas en **Sincronización** y **Actualizaciones** sin menús
ni avisos superpuestos. DQueue oculta los nombres de las listas durante la
lectura en esta vista y protege las demás pantallas contra capturas.

**Actualizar con un gesto.** En Inicio, la biblioteca o la lista de pistas,
arrastra hacia abajo desde el borde superior de la lista. Suelta cuando el
círculo esté completo y aparezca la marca. Para cancelar, vuelve hacia arriba
antes de soltar. La burbuja gira durante la consulta y desaparece al terminar.
Si cambian las pistas, vuelve a abrir la lista para cargarlas. La cola actual
se conserva. En cobertura, el gesto repite la medición.

El [gesto](../client/phoneNavigation.ts) descarta movimientos laterales,
varios dedos y entradas de texto. Se eligieron 12 píxeles CSS iniciales de
tolerancia y un recorrido de 144 para reducir activaciones involuntarias.
Son parámetros de DQueue que conviene validar en dispositivos reales.
La [guía de Android](https://developer.android.com/develop/ui/views/touch-and-input/swipe/add-swipe-interface)
recomienda una acción de menú equivalente. El [patrón de diálogo de W3C](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)
orienta el manejo del foco y del teclado en el menú.

## Escuchar sin Internet

Después de vincular tu cuenta, abre **Archivos locales → Elegir archivos** y selecciona canciones del teléfono. El
selector de Android da acceso a los archivos elegidos. DQueue guarda una copia
de la lista activa en IndexedDB. **Continuar** recupera la pasada, la cola,
las etiquetas y las valoraciones. **Reemplazar lista** o **Quitar copias**
descartan esa biblioteca local. Conservas los originales y los eventos pendientes.
Desinstalar o borrar los datos de la app elimina también lo pendiente.

El motor móvil de [phoneQueue.ts](../client/phoneQueue.ts) implementa la ventana
de ocho pistas de [sequence.py](../dqueue/sequence.py), con prioridad para la
cola manual. Usa distancia acústica, energía, ambientes y valoraciones de
transiciones. En archivos de hasta 32 MiB que WebView puede decodificar,
estima intensidad a partir del nivel de señal y los aumentos bruscos de
volumen. La estimación es experimental. Puedes corregirla en **Similares**.
La versión móvil omite los estilos del catálogo de investigación, los patrones
por hora y el historial entre bibliotecas.

Al reproducir un archivo, DQueue usa una sesión multimedia de Android con
controles de pausa, reproducción, búsqueda, anterior y siguiente. Si ya
pasaron tres segundos, Anterior vuelve al principio de la pista. La sesión
se libera tras dos minutos de pausa. El reproductor sigue dependiendo de
WebView y puede detenerse si Android cierra la actividad o se quita la tarea.
Los controles de Spotify corresponden al reproductor de Spotify. Sus cambios
externos de pista pueden diferir de la posición guardada en DQueue.

## Conectar Spotify por Internet

1. Pulsa **Conectar Spotify**, revisa qué cuenta aparece en el navegador y
   autoriza a DQueue. Si Android pregunta dónde volver, elige DQueue.
   **Esperando a Spotify** indica un inicio pendiente. **Spotify conectado**
   en **Perfil** junto al nombre indica una cuenta verificada. La hora y el número de
   playlists aparecen al terminar la lectura. Si falla la lectura, puedes
   reintentar sin iniciar sesión de nuevo. **Cuenta guardada** permite usar
   los archivos locales sin red. La app consulta el Client ID público del servidor.
   El propietario debe autorizar a las demás cuentas en
   [User Management](https://developer.spotify.com/personal/documentation/web-api/concepts/user-management).
2. En un teléfono compartido pulsa **Perfil → Cerrar sesión** y cierra también la sesión
   del navegador de Spotify antes de entregarlo. Vuelve a conectar con la cuenta
   que quieras usar. La sesión activa permite abrir las copias locales sin red.
   Cada cuenta recupera su propia biblioteca en ese teléfono.
3. Con Spotify Premium, abre una playlist o tus canciones guardadas y pulsa
   **Reproducir**. Si ya hay un dispositivo activo, DQueue le envía la cola.
   Desde 0.15.2, si Spotify indica que no hay ninguno, DQueue intenta iniciar
   la pista en el Spotify instalado en el teléfono y añadir las siguientes
   en orden. Usa allí la misma cuenta que conectaste en DQueue. Spotify puede
   pedir permiso de control la primera vez. [Spotify App Remote](https://developer.spotify.com/documentation/android/tutorials/getting-started)

   Este arranque todavía no se ha comprobado en un teléfono real: la prueba
   automatizada simula el puente nativo y Spotify. Antes de darlo por resuelto,
   prueba con Spotify instalado y con sesión iniciada, sin otro reproductor activo,
   primero sin permiso previo y después con el permiso concedido. Comprueba que
   suene la primera pista y que la siguiente respete la cola. Si Spotify rechaza
   el registro de DQueue, revisa la configuración de paquete y huella descrita en
   [Operación](OPERACION.md); Spotify exige ambos para App Remote.

   Una respuesta 404 sin un motivo reconocible no demuestra por sí sola que
   falte un dispositivo activo: la referencia de Spotify no especifica ese
   detalle para este comando. Conviene guardar el resultado sin credenciales
   para distinguir ese caso de otros recursos no encontrados durante la prueba.
   [Referencia de reproducción](https://developer.spotify.com/documentation/web-api/reference/start-a-users-playback)

   Las pistas con un ISRC
   coincidente usan los rasgos de AcousticBrainz del índice local. Las demás
   siguen siendo elegibles. Pulsa **Reproducir** para reenviar cambios de cola.
   La vista refleja la última selección enviada, sin sincronizar avances externos.
   Las descargas de Spotify las reproduce su propia app.

## Tus playlists

**Mis me gusta** aparece primero en Inicio y en **Ver todas**. Abre las
mismas canciones guardadas que **Ver canciones**. No crea una playlist
en Spotify ni duplica el recuento de cobertura. También puedes buscar
«favoritas» o «me gusta».

Toca el lápiz de una fila para combinar una paleta y un recorte de papel.
La vista previa muestra las capas y la textura antes de guardar. Pulsa
**Guardar diseño** para conservarlos o la X para salir sin cambios.
La app guarda el diseño en la base de esta cuenta y este teléfono,
asociado al identificador de la lista. Cambiar su nombre, filtrar o
actualizar la biblioteca conserva el diseño. No se envía al homelab.

Cada lista nueva recibe una combinación libre de las 12 paletas y los 12
recortes. Si se agotan las 144 combinaciones, se distinguen con un número.
Las portadas se dibujan sin conexión en DQueue y no cambian las de Spotify.

## Clasificación de tu biblioteca

En Android, pulsa **Reproducir** en Inicio para escuchar tus favoritas o el
botón de reproducción junto a una playlist. Para elegir una pista, pulsa
**Ver canciones** o el nombre de la playlist. **Ver todas** permite buscar. Solo se ordenan entradas reproducibles de esa selección. Se
respetan las repeticiones. El catálogo de referencia aporta características y
etiquetas de ánimo por ISRC exacto, incluso si viene con guiones o minúsculas.
En **Similares** puedes consultar las etiquetas disponibles, el código y el tempo.

**Medir cobertura → Iniciar medición** consulta por páginas las canciones
guardadas y las playlists accesibles. Requiere conexión. El recuento general
deduplica por ISRC normalizado y, si falta, por ID de pista de Spotify. Dos
ediciones con identificadores distintos y sin ISRC pueden quedar separadas.
Cuenta pistas identificables aunque su reproducción esté restringida. Omite
episodios, archivos locales y entradas sin identificar. Una lectura parcial
indica qué falló y limita los porcentajes a lo observado. La cola no cambia.

La cobertura acústica cuenta al menos una medida de tempo, sonoridad o
frecuencia de ataques. También se muestra el total con las tres y, por separado,
el que tiene al menos una etiqueta de ánimo. En **Sin acústica** puedes ver
todas las pendientes o elegir las detectadas hace al menos 7 o 30 días.
Al volver a medir se actualiza la antigüedad. La cuenta conserva en el teléfono
una huella por pendiente y la fecha de primera detección. Las lecturas completas de cada lista dejan una copia temporal de los
metadatos en IndexedDB por cuenta para abrirla sin repetir la consulta. Caduca
a los siete días y se limpia al cerrar sesión. La
lectura en curso se comparte con el reproductor. Una lectura parcial conserva
los pendientes anteriores. El audio de Spotify sigue en Spotify.

Android y la web comparten una caché de metadatos
de Spotify por cuenta. Tras una lectura completa el cliente comprime y cifra
los datos de las canciones, incluidos títulos, artistas y referencias de portada.
El servidor conserva la copia en memoria hasta 24 horas. La versión de Spotify
permite reutilizar playlists sin cambios. La sincronización respeta el ajuste
de Wi-Fi.

Desde 0.15.0, el reloj junto a cada lista muestra los últimos 100 cambios
detectados. El mapa cifrado por cuenta persiste aunque se cierre sesión.
La primera lectura completa establece la referencia. Los favoritos se revisan
por total y primera página, con revisión completa al detectar diferencias,
al actualizar a mano o al cumplirse un día en la siguiente revisión.
Consulta [cómo se registran las fechas](ESCRITORIO.md#consultar-los-cambios).

El teléfono sincroniza los recuentos de cobertura por separado con la base
privada de esa cuenta. Solo se guardan el último resumen completo y el último
parcial, con sus fechas. No llevan nombres ni identificadores de las canciones
o listas. El total del catálogo común nunca representa la cobertura individual.

**Ver pendientes de clasificación** filtra la vista y conserva la cola completa.
Distingue pistas con datos acústicos sin etiquetas, pistas sin coincidencia y
pistas sin un ISRC válido. No se asignan etiquetas por similitud del título.
El índice de esta edición incluye 1.536.489 códigos con al menos una etiqueta
entre 1.779.292 ISRC. Estas cantidades describen el catálogo independiente.
El porcentaje de coincidencias depende de la colección que abras.

Los datos de investigación sirven de referencia y como candidatos para futuros
experimentos según la licencia de cada fuente. Se mantienen fuera de la biblioteca
del usuario. El flujo de Spotify no entrena modelos con contenido de la plataforma.

## Interpretación emocional en Android

En **Similares → Cómo me hace sentir** valora el agrado y la activación
del 1 al 5 y añade las etiquetas que quieras. **Restablecer esta canción**
descarta tus valoraciones acumuladas. Sin conexión, el ajuste se aplica
en el teléfono y queda pendiente de envío. Cada cuenta guarda su propia
interpretación en el dispositivo y en su base privada del homelab. Los
archivos locales se identifican por copia importada.

1. La base común usa las puntuaciones de ánimo del catálogo independiente.
   [emotion.ts](../client/emotion.ts) estima valencia y activación ponderando
   las etiquetas con puntuación superior a 0,5. Si faltan señales, el eje
   queda sin estimar. Las revisiones pueden aportar `scores`, `valence` y
   `arousal` de 0 a 1. Las medidas revisadas de cada eje tienen prioridad.
2. La media personal de cada eje combina la base con tus respuestas mediante
   una distribución beta. La base tiene el peso de una respuesta o media
   respuesta neutra si falta. Las etiquetas elegidas suman evidencia positiva.
   Omitir una etiqueta o saltar una canción no expresa una emoción. La
   distancia emocional influye en la selección de la cola de DQueue. Los
   cambios de la base conservan los aportes personales.

Los pesos iniciales son heurísticos. Para medir la mejora, comparar sesiones
con la base común y con el ajuste personal por satisfacción y esfuerzo para
mantener el rumbo deseado. Registrar los saltos como señal secundaria.

## Sincronización por cuenta

La sincronización usa **Solo Wi-Fi** inicialmente. En **Sincronización →
Permitir datos móviles** puedes habilitar ambas redes para esta cuenta
en este dispositivo. Esto incluye los envíos privados, el catálogo,
las propuestas y la lectura de las listas. Iniciar sesión, pedir una
actualización de la APK y controlar la reproducción de Spotify son acciones
explícitas que pueden usar datos. Configura las descargas y el streaming
en Spotify por separado.

La app guarda la última medición completa y la cola de Spotify en la base
local. **Retomar cola** recupera la selección sin iniciar la reproducción.
Con una red permitida, la cola y las valoraciones se sincronizan con
[DQueue Web](https://dqueue.salguerosantiago.dev/web/) por cuenta. Si otro
dispositivo controla Spotify, pulsa **Tomar el control** para cambiar de mando.
Ambas sesiones siguen abiertas. Las órdenes de reproducción comprueban el
control por internet incluso cuando la sincronización automática espera Wi-Fi.
Las pistas locales y sus colas permanecen en Android.
La lista guardada y las playlists con cambios se comprueban cada seis horas
de forma automática al estar en primer plano y con una red permitida.
Se conserva la hora de la siguiente lectura al cerrar. Sin Wi-Fi ni permiso
para datos móviles se pueden abrir listas ya guardadas. Una lista nueva
espera a tener la red permitida.

La sincronización se pausa al ocultar la app o bloquear la pantalla. Se activa
al guardar acciones, al reconectar y al volver a la app. Si el proceso está
cerrado, el envío se retoma al abrir la app. **Sincronización**
muestra los pendientes. Se envían decisiones, etiquetas, ambientes y valoraciones
de archivos locales. No se suben audios ni nombres de archivo. Las respuestas emocionales se sincronizan por cuenta. Las
actualizaciones del catálogo común se descargan por separado. No se
restauran archivos de audio.

El servidor recibe el código y el verificador PKCE o la credencial de renovación
por HTTPS, realiza el intercambio con Spotify y comprueba el
[account_id](https://developer.spotify.com/personal/documentation/web-api/reference/get-current-users-profile).
Devuelve un identificador seudónimo y una sesión temporal de sincronización.
El cliente guarda la credencial de renovación cifrada con Android Keystore.
El servidor mantiene en memoria el resumen de la sesión de sincronización durante
hasta una hora. La API de escritorio queda fuera del subdominio.

El receptor guarda los eventos privados en una base SQLite distinta por cuenta. Confirma hasta
100 eventos por lote. El teléfono elimina solo eventos confirmados y reintenta
los demás sin duplicarlos. Los pendientes de una cuenta cerrada esperan hasta
que esa cuenta vuelva a iniciar sesión. El modo invitado guarda todo en memoria
y nunca sincroniza. La versión 0.2.0 no registraba la cuenta propietaria y sus
copias anteriores quedan separadas. Vuelve a elegir los originales tras entrar.

## Si algo falla

| Síntoma | Qué comprobar |
| --- | --- |
| El navegador terminó y sigue apareciendo **Esperando a Spotify** | Vuelve a DQueue desde el enlace de retorno. Comprueba el estado de Spotify en Perfil antes de repetir el acceso. |
| Las propuestas siguen en cero | Comprueba en Perfil que estén activadas. En Sincronización revisa la red y la lectura de la biblioteca. Deja DQueue abierta con una red permitida. Una canción pendiente necesita ISRC y duración para generar una propuesta. |
| La cola cambia y no suena nada | Comprueba la red y Spotify Premium. En 0.15.2, si no hay un dispositivo activo, el arranque en el teléfono requiere Spotify instalado y la autorización de control. Para archivos locales, mantén DQueue abierto y prueba una copia legible. |
| El informe figura como parcial | Revisa las listas sin permiso. Si se alcanzó el límite de consultas, deja que se reintente antes de repetir el escaneo. |
| Los porcentajes siguen iguales tras una revisión | Vuelve al primer plano con red y repite la medición. Una etiqueta y un tempo se cuentan por separado. |
| Android rechaza la actualización | Descarga la versión vigente y comprueba su firma y versión. Evita desinstalar si tienes copias o eventos pendientes. |

Consulta [cómo llegan las correcciones](INVESTIGACION.md) y [cómo se firma la APK](OPERACION.md).

## Comprobación de los menús en 0.12.2

La revisión sigue las guías de Android sobre [botones](https://developer.android.com/develop/ui/compose/components/button),
[menú lateral](https://developer.android.com/develop/ui/compose/components/drawer)
y [accesibilidad](https://developer.android.com/guide/topics/ui/accessibility/apps).
[La prueba de la APK](../scripts/check_apk.py) usa Chrome con los recursos
empaquetados y simula Spotify, el puente nativo y la red. Recorre el menú a
360 × 740 y comprueba Sincronización también a 320 × 640 y 412 × 915.
Revisa el toque exterior, los deslizamientos, la cancelación de gestos, los
botones, el foco con teclado, los desplegables y la cancelación del borrado.
Queda por validar en un teléfono físico el efecto del bloqueo
de capturas, la lectura con TalkBack y el tamaño de fuente del sistema.
