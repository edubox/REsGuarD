# Página de cada repositorio y descargas desde el navegador — diseño

Fecha: 2026-12-26. Aprobado por Eduardo en la conversación.

## Intención

Ver todo lo guardado de cada repositorio y descargarlo desde el navegador, sin
entrar en la consola.

## Qué cambia

- **Página por repositorio** (`repo.html?id=N`): cabecera (nombre, enlace al
  origen, estado y motivo, última y próxima copia, frecuencia, días, espacio,
  carpeta); último release (etiqueta, fecha, notas como texto plano, ficheros
  con tamaño, los que se omitieron); instantáneas del código y de la wiki, de la
  más reciente a la más antigua; historial de copias.
- **Lista general:** el nombre del repo abre su página (el enlace externo pasa a
  la página). La versión del release es un enlace: con un solo fichero lo
  descarga; con varios o ninguno abre la página en la sección del release.
- **Descargas:**
  - Cada fichero del release, tal como está guardado.
  - «Todo en un zip»: los ficheros del release sin recomprimir.
  - Cada instantánea como `.zip` (ficheros de la rama principal de esa fecha) o
    como el `.bundle` guardado (repo entero con historia).

## No entra

Conservar releases anteriores al último. Autenticación. Borrar o restaurar desde
la web.

## Restricciones

- Solo se sirve lo que el propio almacén lista; ningún nombre de la petición se
  convierte en ruta sin casar con esa lista.
- Siempre como descarga (`Content-Disposition: attachment`,
  `X-Content-Type-Options: nosniff`): un adjunto HTML no se abre en el origen de
  la web.
- Con la carpeta de destino no disponible (sin marca) no se sirve nada: 503.
- Descargar y mirar la página no escribe nada en el destino.
- Los zip se generan al pedirlos y se envían según salen; lo temporal va a
  `RESGUARD_DATOS`, nunca al destino, y se borra al acabar o al cortarse.
- Textos en español; texto ajeno nunca como HTML.

## Enfoques

- **Generar el zip al pedirlo** (elegido): no ocupa sitio; el zip de código
  tarda unos segundos en empezar.
- Prepararlos de antemano: inmediato, pero duplicaría los ~48 GB guardados.

Al pinchar la versión con varios ficheros: ir a la página (elegido) o bajar todo
en un zip (descartado: hay releases de 4,7 GB y más de 50 ficheros).

## Decisiones menores

- Dependencia nueva: `yazl` para el zip del release (no hay `zip` en la máquina
  ni en la imagen). El zip de código lo hace `git archive`.
- Como mucho **un** zip de código a la vez (cada uno clona la instantánea en el
  disco local; las hay de 370 MB). Si hay otro en curso, se espera.
