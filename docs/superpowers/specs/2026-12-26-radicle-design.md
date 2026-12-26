# Repositorios de Radicle — diseño

Fecha: 2026-12-26

## Intención

Poder salvar en REsGuarD los repositorios que interesan y que están en Radicle,
igual que los de GitHub: el código y, si publican builds, el último. «La idea es
tener algo funcional.»

## Objetivos

- Dar de alta un repo pegando su dirección de la web de Radicle.
- Copiar las ramas y etiquetas oficiales, con las mismas instantáneas,
  retención, salvaguardas y avisos que GitHub.
- Guardar los ficheros del último release publicado por los responsables.

## No entra

- Issues, parches ni ramas de colaboradores (`refs/namespaces/*`).
- Instalar un nodo de Radicle, ni nada que solo esté en la red p2p
  (`radiroh://`), ni repos privados.
- Cambiar el comportamiento de las fuentes de GitHub.

Sería un fracaso: guardar como «último build» un fichero publicado por alguien
que no es responsable del repo, o borrar algo ya guardado porque un seed deje de
ofrecerlo.

## Enfoques considerados

- **A. Contra un seed por HTTPS** (elegido por Eduardo): git normal para el
  código y la API del seed (`/api/v1`) para los releases. No instala nada.
  No alcanza lo que solo esté en la red p2p.
- **B. Nodo de Radicle propio:** alcanza todo, pero exige un demonio siempre en
  marcha (también en Docker) y bastante más trabajo. Se puede añadir más
  adelante.

## Comprobado contra seeds reales

- `git ls-remote` y `fetch` sobre `https://<seed>/<id>.git` funcionan
  (`seed.radicle.xyz`); el espejo pasa `fsck`. `iris.radicle.network` redirige a
  otro host y tanto git como HTTP lo siguen.
- Para un repo que no tiene, la API responde 404 y git responde 500.
- `GET /api/v1/repos/rad:<id>` da `delegates[].id` y
  `payloads["xyz.radicle.project"].data.name`.
- `GET /api/v1/repos/rad:<id>/releases` da una lista de
  `{id, oid, tagName, title, createdAt (segundos), creator{id}, artifacts[]}`;
  cada artefacto: `{cid, name, author{id}, locations[{url}],
  redactions[{user{id}, reason}], metadata{sizeBytes?}}`. El formato de los releases
  solo se ha visto en un repo: `radicle-artifact`.
- Las etiquetas solo son oficiales si el repo tiene reglas para ellas; las que
  estén únicamente en el espacio de un colaborador no se copian.

## Alta

`parsearRepo` pasa a distinguir el origen. Se admiten:

- `https://<web>/nodes/<seed>/rad:<id>[/…]` (radicle.network, app.radicle.xyz o
  cualquier otra instalación de la web)
- `https://<seed>/<id>.git`

Un `rad:<id>` suelto se rechaza pidiendo la dirección de la web, porque no dice
qué seed usar. `<id>` es `z` seguido de base58; `<seed>` es un nombre de host
válido, con puerto opcional.

Al dar de alta se comprueba el repo en ese seed y se toma su nombre de la API,
saneado para servir de carpeta (si no hay API o no queda nada, `repo`).

## Datos y carpetas

- `tipo = 'radicle'`, `owner` = nombre del proyecto, `repo` = `<id>` sin `rad:`,
  columna nueva `seed` (se añade a bases antiguas como `release_fecha`).
- Un mismo `<id>` no se puede dar de alta dos veces, sea cual sea el seed o el
  nombre.
- Carpeta: `<destino>/radicle/<nombre>/<id>/` con `mirror.git`, `snapshots` y
  `release`. El nombre se fija al dar de alta y no cambia.

## Código

- Lo común de `src/sources/github.js` (espejar, apartar conflictos, fijar HEAD,
  descargar, nombre seguro) pasa a `src/sources/comun.js`; los tests actuales de
  GitHub deben seguir en verde sin cambiar lo que comprueban.
- `src/sources/radicle.js` implementa `comprobar` y `copiar` con la misma forma
  que la fuente de GitHub. No hay wiki.
- `comprobar`: la API primero; 404 → `no_encontrado`. Cualquier otro fallo de la
  API no decide nada: manda git, como en GitHub.

## Releases

1. Se descartan los artefactos cuyo `author` no sea responsable (`delegates`),
   los releases cuyo `creator` no lo sea, y los artefactos retirados
   (`redactions`) por su autor o por un responsable. Las retiradas de terceros
   se ignoran.
2. «Último» = el `createdAt` más reciente entre los que conservan artefactos.
3. De cada artefacto se prueban sus direcciones `https://` una tras otra, sean
   de quien sean: lo que garantiza el contenido es la huella.
4. **Huella:** el `cid` (CIDv1 `raw` con BLAKE3) se comprueba sobre lo
   descargado, con `@noble/hashes` como dependencia nueva. Si no coincide, o es
   de otro formato, el fichero no se guarda.
5. Si un artefacto no tiene dirección `https://` o no supera la huella, se
   guardan los demás y la copia queda con aviso, que se repite mientras siga
   así (los omitidos se anotan en `release.json`). Si la omisión fue por un
   fallo de descarga, no se da el release por copiado y se reintenta en la
   copia siguiente.
6. Si no se puede guardar ninguno, se conserva el release anterior y hay aviso.
7. Sin releases válidos, o con una API sin ese recurso (404), no se borra nada.
8. `release_id` es una firma del id del release y sus artefactos (cid y
   direcciones): si añaden ficheros o direcciones, se vuelve a descargar.
9. `release_tag` = `tagName` (o el inicio de `oid`); `release_fecha` = `createdAt`.

## Mensajes y web

- Los motivos que hoy nombran a GitHub dependen del tipo de fuente. En Radicle,
  `no_encontrado` dice «este seed ya no ofrece el repositorio (puede seguir en
  otros)».
- La tarjeta y el aviso de Telegram muestran el nombre y el id abreviado; la
  tarjeta enlaza a `https://radicle.network/nodes/<seed>/rad:<id>`.
- El campo de alta dice «owner/repo, URL de GitHub o de Radicle».
- README: sección de Radicle con sus limitaciones.

No hay forma de cambiar el seed de un repo ya dado de alta: se quita sin borrar
las copias y se vuelve a añadir con la otra dirección (misma carpeta si el
nombre no ha cambiado).

## Pruebas

Sin red, como las actuales: repos git locales y un `fetch` simulado con
respuestas como las de arriba. Han de fallar si se rompe el filtro de
responsables, el de retiradas, la comprobación de huella o la conservación de lo
guardado ante un 404. Al final, una prueba manual real contra un seed con
`radicle-artifact`, restaurando la instantánea.
