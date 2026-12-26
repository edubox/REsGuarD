# Página de cada repositorio y descargas — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que cada repositorio tenga su página con todo lo guardado y se pueda descargar desde el navegador.

**Architecture:** Rutas de solo lectura en un módulo nuevo `src/descargas.js` montado por `crearApp`; el almacén dice qué hay y da la ruta solo de lo que él mismo lista. La página es `public/repo.html` + `repo.js`.

**Tech Stack:** Node ≥ 20.19 (ESM), Express 4, git, `yazl` 3.3.1, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-26-pagina-repo-design.md`

## Global Constraints

- Única dependencia nueva: `"yazl": "3.3.1"` (exacta).
- Solo se sirve lo que el almacén lista; ningún nombre de la petición se convierte en ruta sin casar con esa lista.
- Toda descarga: `Content-Disposition: attachment`, `Content-Type: application/octet-stream` (o `application/zip`), `X-Content-Type-Options: nosniff`.
- Sin la marca del destino: 503, sin servir nada.
- Ver y descargar no escribe ni renombra nada en el destino. Lo temporal va a `<datos>/descargas/` y se borra al acabar o al cortarse.
- Textos en español; texto ajeno nunca como HTML.
- Las copias y las rutas actuales no cambian de conducta; los tests actuales siguen en verde.
- TDD; romper cada salvaguarda a propósito y anotar qué test cae.
- Commits en la rama `pagina-repo`, acabados en:
  ```
  via [HAPI](https://hapi.run)

  Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>
  Co-Authored-By: HAPI <noreply@hapi.run>
  ```

## Review Focus

1. Abrir la página o descargar mientras una copia está sustituyendo `release/`: las lecturas nuevas no deben usar la recuperación de `release.viejo` de `existe`/`leer`/`traerDir`, que renombra y rompería el cambio en curso (tarea 1).
2. Instantánea borrada por la retención entre que se pinta la página y se pulsa → 404 con texto, no un error 500 (tarea 1).
3. Instantánea cuyo `HEAD` no apunta a ninguna rama → el zip sale de `main`, `master` o la primera rama (tarea 2).
4. Repo con `export-ignore`/`export-subst` en `.gitattributes` → el zip lleva todos los ficheros tal cual (tarea 2).
5. Descarga cancelada a medias → se borra lo temporal y la siguiente no se queda esperando (tarea 2).

---

### Task 1: Detalle y descarga de ficheros

**Files:**
- Create: `src/descargas.js`, `test/descargas.test.js`
- Modify: `src/almacen.js`, `src/api.js`, `test/almacen.test.js`

**Interfaces — Produces:**
- `almacen.ficherosRelease(f): Promise<{nombre, bytes}[]>` — ficheros normales de `release/` salvo `release.json`, por nombre; `[]` si no hay.
- `almacen.metaRelease(f): Promise<object | null>` — `release.json` interpretado; `null` si falta o está roto.
- `almacen.rutaRelease(f, nombre): Promise<string | null>` y `almacen.rutaInstantanea(f, nombre): Promise<string | null>` — ruta absoluta solo si `nombre` está en la lista correspondiente.
- Las cuatro exigen la marca (`FalloCopia('almacen')`) y no escriben nada.
- `montarDescargas(app, { store, almacen, datos })` en `src/descargas.js`; `crearApp` recibe `datos` y la monta antes del 404 de `/api`; `vista` se la pasa para el detalle.

**Rutas:**
- `GET /api/fuentes/:id/detalle` → `{ fuente /* la vista actual */, release: null | { tag, titulo, publicado, notas, ficheros, omitidos }, instantaneas: [{ nombre, tipo, fecha, bytes }] /* reciente primero */, ejecuciones }`. `tag` es `meta.tag`; `titulo` `meta.titulo ?? meta.nombre`; `release` es `null` sin `release.json` ni ficheros.
- `GET /api/fuentes/:id/release/ficheros/:nombre`
- `GET /api/fuentes/:id/instantaneas/:nombre` (el `.bundle`)
- `GET /api/fuentes/:id/release/descargar` → un solo fichero: 302 a su ruta de `ficheros`; si no, 302 a `/repo.html?id=<id>#release`.

Nombre de descarga: el fichero del release tal cual; el bundle, `<base>-<nombre>`, con `base` = `repo` en GitHub y `owner` en Radicle. Errores: 404 `Ese fichero ya no está guardado`; 503 `No se puede leer la carpeta de destino: <detalle>`. Enviar con `res.sendFile(ruta, { dotfiles: 'allow' })` (la carpeta puede tener segmentos con punto).

- [ ] **Step 1: Tests que fallan** (almacén y HTTP, con fuentes creadas en `store` y ficheros puestos a mano en el destino temporal):
  - detalle: ficheros con tamaños, `release.json` no aparece entre ellos, instantáneas en orden descendente.
  - fichero y bundle: cuerpo exacto y las tres cabeceras; un `.html` sale como `application/octet-stream`.
  - `..%2F..%2Fx`, `release.json`, un nombre inexistente y una instantánea ya borrada → 404.
  - destino sin marca → 503 en las cuatro rutas.
  - carpeta `release.viejo` sin `release/`: tras pedir detalle y descarga, `release.viejo` sigue ahí y `release/` no existe.
  - enlace simbólico dentro de `release/` hacia fuera: no se lista ni se sirve.
  - `release/descargar`: con 1 fichero y con 2, los dos destinos del 302.
- [ ] **Step 2:** `node --test test/descargas.test.js test/almacen.test.js` → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** `npm test` → `fail 0`.
- [ ] **Step 5:** Commit `Descargas: detalle del repositorio y ficheros guardados`.

---

### Task 2: Los dos zip

**Files:**
- Modify: `src/descargas.js`, `src/servicio.js`, `package.json`, `package-lock.json` (`npm install --save-exact yazl@3.3.1`)
- Test: `test/descargas-zip.test.js`

**Interfaces — Consumes:** `almacen.ficherosRelease`, `rutaRelease`, `rutaInstantanea` (tarea 1).

**Rutas:**
- `GET /api/fuentes/:id/release.zip` → `<base>-<tag saneado>.zip`; `yazl` con `compress: false`, enviado según sale. Sin ficheros: 404.
- `GET /api/fuentes/:id/instantaneas/:nombre/zip` → `<base>-<marca>[-wiki].zip`, con carpeta raíz del mismo nombre.

Zip de una instantánea: `git clone -q --bare <bundle> <datos>/descargas/<uuid>`; elegir `HEAD` o, si no resuelve, `main`, `master`, primera rama; escribir `* -export-ignore -export-subst` en `info/attributes`; `git archive --format=zip --prefix=<raíz>/ <ref>` con `spawn`, salida directa a la respuesta. **Uno a la vez** (cola en memoria); quien se va mientras espera no llega a clonar. Al cerrarse la respuesta: matar `git` y borrar la carpeta. Un fallo antes de enviar cabeceras da JSON 500 `No se pudo generar el zip`; después, se corta la conexión (nunca un zip truncado que parezca bueno). `crearServicio` borra `<datos>/descargas` al arrancar.

- [ ] **Step 1: Tests que fallan** (descomprimir con un lector del propio test sobre el directorio central, o `python3 -m zipfile -l`; la máquina no tiene `unzip` garantizado):
  - zip del release: entradas y contenidos exactos, método almacenado (0).
  - zip de instantánea: contiene los ficheros de `main` bajo la raíz; de una instantánea anterior, los de entonces.
  - HEAD sin resolver → sale `main`; con `export-ignore` sobre un fichero → el fichero está.
  - tras terminar y tras abortar la petición, `<datos>/descargas` queda vacía y una segunda petición responde.
  - dos peticiones simultáneas: las dos reciben su zip completo.
  - bundle corrupto → 500 con el texto; sin marca → 503.
  - `crearServicio` borra restos en `<datos>/descargas`.
- [ ] **Step 2:** `node --test test/descargas-zip.test.js` → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** `npm test` → `fail 0`.
- [ ] **Step 5:** Commit `Descargas: zip del release y de cada instantánea`.

---

### Task 3: La página, los enlaces y la prueba real

**Files:**
- Create: `public/repo.html`, `public/repo.js`, `public/dom.js` (`h`, `api`, sacados de `app.js`)
- Modify: `public/app.js`, `public/formato.js`, `public/style.css`, `README.md`, `web_project.md`
- Test: `test/web.test.js`

**Interfaces — Consumes:** las rutas de las tareas 1 y 2. **Produces:** `enlacesDescarga(id)` en `formato.js` → `{ pagina: 'repo.html?id=<id>', release: '/api/fuentes/<id>/release/descargar', zipRelease, fichero(nombre), bundle(nombre), zipInstantanea(nombre) }`, con `encodeURIComponent` en los nombres.

La página, de arriba abajo, como en la spec («Qué cambia»): «← Volver», nombre y enlace externo (`enlaceRepo`), datos, motivo y detalle si hay aviso o fallo, `section#release` (botón «Todo en un zip» solo con 2 o más ficheros; omitidos; notas en `pre` con `textContent`), instantáneas de código (botones `.zip` y `.bundle`), wiki si hay, historial. Sin release: «Este repositorio no tiene ningún release guardado». `id` inexistente: el error y el enlace a la lista. Como `#release` se pinta después de cargar, hacer `scrollIntoView` al terminar.

En la lista: el nombre enlaza a `pagina` (misma pestaña) y la etiqueta del release a `release`. Mismos estilos y tema oscuro; usable en móvil.

- [ ] **Step 1: Tests que fallan:** `enlacesDescarga` (un nombre con espacio, `#` y `?` queda codificado); `repo.js` y `dom.js` sin `innerHTML` ni similares; `repo.html` carga `repo.js` como módulo; `app.js` usa `enlacesDescarga`.
- [ ] **Step 2:** `node --test test/web.test.js` → FAIL.
- [ ] **Step 3:** Implementar. README: sección «Ver y descargar desde la web» (incluido que la web no tiene contraseña y cualquiera en la red puede descargar).
- [ ] **Step 4:** `npm test` → `fail 0`.
- [ ] **Step 5: Prueba real** en puerto 3299 con `RESGUARD_DATOS` y destino temporales (no tocar el servicio del puerto 3200): dar de alta un repo pequeño con release, abrir `repo.html` (captura si hay navegador disponible), descargar un fichero, los dos zip y un bundle, y comprobar tamaños e integridad. Parar y borrar lo temporal.
- [ ] **Step 6:** `web_project.md` al día. Commit `Web: página de cada repositorio`.

Fusionar, desplegar y subir a GitHub quedan para cuando Eduardo lo diga.
