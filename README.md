# DQueue

DQueue reorganiza la cola de una playlist a partir de la canción que eliges,
las características de cada pista y tus decisiones durante la escucha.
Puedes empezar a escuchar sin elegir un ánimo ni configurar una sesión.

<!-- DQueue North Star · Inicio protegido -->
## 7. El verdadero criterio de éxito

Para mí, DQueue debería considerarse exitoso cuando puedas empezar una sesión con cualquier canción de tu playlist y comprobar que:

- Necesitas intervenir menos veces.
- Las siguientes canciones acompañan mejor tu intención.
- Puedes cambiar de ambiente fácilmente.
- Sigues escuchando música que normalmente queda olvidada.
- El sistema mejora conforme lo utilizas.

**La métrica principal debería ser tu satisfacción y el esfuerzo necesario para conseguir la sesión musical que quieres.** La reducción de saltos sería una señal complementaria.
<!-- DQueue North Star · Fin protegido -->

Este criterio está protegido por [las instrucciones del proyecto](AGENTS.md).
Solo puede cambiarse por indicación explícita del usuario. Una
[prueba](tests/test_north_star.py) detecta cambios en el bloque.

[Página de descarga](https://dqueue.salguerosantiago.dev/) · [Código en GitHub](https://github.com/Ssantivl12/DQueue)

## Escuchar en la web

La web funciona **solo con Spotify**. Puedes usarla en el navegador del PC
sin dar acceso a tus archivos. El audio suena en la pestaña de DQueue con
una cuenta autorizada de Spotify Premium. Puedes dejar Spotify Desktop cerrado.

1. Abre [DQueue Web](https://dqueue.salguerosantiago.dev/web/) desde cualquier PC.
   No necesitas instalar nada ni iniciar un servidor.
2. Pulsa **Conectar Spotify** y autoriza la reproducción en el navegador.
3. Abre **Mis me gusta** o busca una playlist. Pulsa una canción para empezar
   o usa **+** para darle prioridad. En una pantalla amplia, la biblioteca y
   la cola quedan a ambos lados de la lista. Los cambios de cola se aplican
   automáticamente a partir de la próxima canción.

Conecta la misma cuenta en **Android 0.15.0 o posterior**. La biblioteca
carga en segundo plano. Puedes elegir una canción de **Mis me gusta** desde
la primera página. Si otra instalación ya leyó la lista, DQueue puede reutilizar
sus metadatos temporales. **Ver entradas omitidas** detalla los
motivos cuando Spotify restringe una versión o entrega una entrada incompleta.

Pulsa el **reloj** junto a una lista para ver sus últimas altas y bajas. La
primera lectura completa crea un mapa cifrado por cuenta y lista. El mapa
sobrevive al cierre de sesión y al reinicio del servidor. En **Mis me gusta**,
DQueue puede comprobar la primera página y el total antes de volver a leer el
resto. **Actualizar biblioteca** fuerza una revisión completa de los favoritos.
Las bajas llevan la fecha de detección.

**Retomar cola** recupera
la selección sin iniciar audio. **Tomar el control** cambia qué dispositivo puede
manejar Spotify y editar la cola. Ambas sesiones siguen abiertas. Las valoraciones
personales se sincronizan con conexión. Los archivos locales se quedan en Android.
En un PC compartido, desconecta DQueue y cierra también tu sesión de Spotify.

Consulta la [configuración de Spotify y los controles](docs/ESCRITORIO.md).

## Empezar a escuchar

1. [Descarga la APK](https://dqueue.salguerosantiago.dev/) para Android 8 o posterior.
   Si ya la tienes, instala la actualización encima para conservar tus datos.
2. Conecta tu cuenta autorizada de Spotify y consulta tu nombre en **Menú → Perfil**.
3. Pulsa **Reproducir** para escuchar favoritas, toca el botón de una playlist
   o abre la lista para elegir una canción. La biblioteca se revisa mientras escuchas.

El teléfono calcula la cola sin PC ni USB. Spotify necesita red, una cuenta con
acceso a la aplicación, Premium y un dispositivo activo para controlar la
reproducción. Para escuchar sin conexión, vincula tu cuenta e importa archivos
propios desde **Archivos locales**. DQueue no copia el audio de Spotify.

## Cómo decide qué sigue

La cola manual tiene prioridad. El motor compara características acústicas,
etiquetas y transiciones para planificar las siguientes pistas. Conserva
repeticiones intencionales y canciones sin clasificar. El informe de cobertura
cuenta grabaciones únicas. Puedes cambiar la dirección o indicar cómo te hace
sentir una canción. Estas respuestas ajustan únicamente tu experiencia.

## Guías

| Quiero… | Dónde empezar |
| --- | --- |
| Usar la app, cambiar de cuenta o consultar la cobertura | [Android](docs/ANDROID.md) |
| Ejecutar la web, importar música y probar la API | [Escritorio y pruebas](docs/ESCRITORIO.md) |
| Preparar los índices musicales o importar un CSV | [Catálogo y licencias](docs/CATALOGO.md) |
| Completar datos faltantes con Codex u otra IA y revisar las fuentes | [Investigación y publicación](docs/INVESTIGACION.md) |
| Configurar el receptor, compilar y verificar la APK | [Operación y distribución](docs/OPERACION.md) |

## Arquitectura y datos

| Componente | Responsabilidad |
| --- | --- |
| [Cliente React Native y Expo](client/App.tsx) | Comparte interfaz entre la web y la APK. En Android se ejecuta en una [WebView](client/apk/MainActivity.java) con recursos internos. |
| [Motor móvil](client/phoneQueue.ts) | Calcula la cola en el dispositivo y combina el índice integrado con revisiones del catálogo y [preferencias personales](client/emotion.ts). |
| [Almacenamiento móvil](client/phoneStore.ts) | Conserva copias locales y cambios por cuenta en IndexedDB. Reintenta la sincronización al recuperar la conexión. |
| [API de escritorio](dqueue/main.py) | FastAPI sirve la web, el [motor de sesiones](dqueue/sequence.py) y el historial local en SQLite para un usuario. |
| [Receptor del homelab](dqueue/mobile.py) | Verifica la cuenta y separa sus eventos, respuestas y recuentos del catálogo compartido. |
| [Catálogo común](dqueue/mobile_research.py) | Agrupa faltantes por huella y distribuye revisiones verificadas. Actualizar datos no requiere una APK nueva. |
| [Página de descarga](download/index.html) | Ofrece la versión publicada y su comprobante de integridad. La APK firmada se distribuye fuera de Git. |

## Diseño y evaluación

El [registro de diseño](docs/DESIGN-NOTES.md) reúne las decisiones, los límites
de esta primera versión y la evidencia. La [línea base](docs/BASELINE.md)
conserva el punto de partida. El [glosario](GLOSSARY.md) define los términos
de la secuenciación. El [diagnóstico y los antecedentes](docs/research/2026-12-13-diagnostico-y-antecedentes.md)
comparan el punto de partida con otros sistemas y describen cómo evaluar
si la personalización reduce tu esfuerzo.
