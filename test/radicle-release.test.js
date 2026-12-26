import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { blake3 } from '@noble/hashes/blake3.js';
import { escenarioRadicle, copiarUna, cidDe, DELEGADO, RUTA, RELEASES } from './_radicle.js';

const M1 = '2026-10-12T090000Z';
const M2 = '2026-10-13T090000Z';

const url = (ruta) => `https://descargas.test/${ruta}`;
const cid = (contenido) => cidDe(Buffer.from(blake3(Buffer.from(contenido))).toString('hex'));
const art = (nombre, contenido, urls = [url(nombre)]) => ({
  cid: cid(contenido), name: nombre, author: { id: DELEGADO }, locations: urls.map((u) => ({ url: u })), redactions: [],
});
const releases = (artifacts, extra = {}) => ({
  json: [{
    id: 'r1', oid: 'abcdef1234', tagName: 'v1.0', title: 'Versión 1.0', createdAt: 1000,
    creator: { id: DELEGADO }, artifacts, ...extra,
  }],
});
const fichero = (contenido) => ({ cuerpo: contenido });

const conRelease = (artifacts, descargas, opciones = {}) =>
  escenarioRadicle({ rutas: { [RELEASES]: releases(artifacts), ...descargas }, ...opciones });
// Un release bueno de un solo fichero, ya guardado.
async function conUnoGuardado(opciones) {
  const e = await conRelease([art('app', 'UNO')], { [url('app')]: fichero('UNO') }, opciones);
  await copiarUna(e, M1);
  return e;
}

const dirRelease = (e) => path.join(e.almacen.rutaFuente(e.fuente), 'release');
const guardados = async (e) => (await fs.readdir(dirRelease(e))).sort();
const meta = async (e) => JSON.parse(await fs.readFile(path.join(dirRelease(e), 'release.json'), 'utf8'));
const leer = (e, nombre) => fs.readFile(path.join(dirRelease(e), nombre), 'utf8');
const descargadas = (e) => e.fetch.llamadas.filter((u) => u.includes('descargas.test'));
const motivos = (r) => r.avisos.map((a) => a.motivo);

test('release nuevo: ficheros, release.json y datos de la fuente', async () => {
  const e = await conRelease([art('app', 'UNO'), art('sumas.txt', 'abc')], {
    [url('app')]: fichero('UNO'), [url('sumas.txt')]: fichero('abc'),
  });
  const r = await copiarUna(e, M1);
  assert.deepEqual(r.avisos, []);
  assert.equal(r.cambios, true);
  assert.match(r.parche.release_id, /^[0-9a-f]{64}$/);
  assert.equal(r.parche.release_tag, 'v1.0');
  assert.equal(r.parche.release_fecha, '1970-01-01T00:16:40.000Z');
  assert.deepEqual(await guardados(e), ['app', 'release.json', 'sumas.txt']);
  assert.equal(await leer(e, 'app'), 'UNO');
  assert.deepEqual(await meta(e), {
    id: 'r1', firma: r.parche.release_id, tag: 'v1.0', titulo: 'Versión 1.0', publicado: '1970-01-01T00:16:40.000Z',
    adjuntos: [{ nombre: 'app', bytes: 3, cid: cid('UNO') }, { nombre: 'sumas.txt', bytes: 3, cid: cid('abc') }],
    omitidos: [],
  });
});

test('las consultas a la API llevan límite de tiempo', async () => {
  const e = await conUnoGuardado();
  e.fetch.llamadas.forEach((u, i) => assert.ok(e.fetch.opciones[i].signal instanceof AbortSignal, u));
  assert.ok(e.fetch.llamadas.includes(`https://s.test${RELEASES}`));
});

test('mismo release: no se descarga nada ni cuenta como cambio', async () => {
  const e = await conUnoGuardado();
  const antes = descargadas(e).length;
  const r = await copiarUna(e, M2);
  assert.equal(r.cambios, false);
  assert.deepEqual(r.avisos, []);
  assert.deepEqual(Object.keys(r.parche), ['huella_refs']);
  assert.equal(descargadas(e).length, antes);
});

test('mismo release pero release.json falta o está roto: se vuelve a guardar', async () => {
  for (const romper of [(p) => fs.rm(p), (p) => fs.writeFile(p, '{a medias')]) {
    const e = await conUnoGuardado();
    await romper(path.join(dirRelease(e), 'release.json'));
    const r = await copiarUna(e, M2);
    assert.deepEqual(r.avisos, []);
    assert.equal(r.cambios, true);
    assert.equal((await meta(e)).adjuntos.length, 1);
  }
});

test('huella que no coincide en la primera dirección y sí en la segunda: se guarda', async () => {
  const e = await conRelease([art('app', 'BUENO', [url('a'), url('b')])], {
    [url('a')]: fichero('MALO'), [url('b')]: fichero('BUENO'),
  });
  const r = await copiarUna(e, M1);
  assert.deepEqual(r.avisos, []);
  assert.equal(await leer(e, 'app'), 'BUENO');
  assert.deepEqual(descargadas(e), [url('a'), url('b')]);
});

test('huella que no coincide en ninguna: no se guarda, aviso y sin reintento', async () => {
  const e = await conRelease([art('malo', 'ESPERADO'), art('app', 'UNO')], {
    [url('malo')]: fichero('OTRO'), [url('app')]: fichero('UNO'),
  });
  const r = await copiarUna(e, M1);
  assert.deepEqual(r.avisos, [{ motivo: 'release', detalle: 'No se guardaron 1 ficheros: malo (la huella no coincide)' }]);
  assert.match(r.parche.release_id, /^[0-9a-f]{64}$/);
  assert.deepEqual(await guardados(e), ['app', 'release.json']);
});

test('uno sin https: se guarda el otro y el aviso sigue en la copia siguiente sin descargar', async () => {
  const e = await conRelease([art('sin', 'x', ['http://descargas.test/sin']), art('app', 'UNO')], {
    [url('app')]: fichero('UNO'),
  });
  const aviso = [{ motivo: 'release', detalle: 'No se guardaron 1 ficheros: sin (sin dirección https)' }];
  const r = await copiarUna(e, M1);
  assert.deepEqual(r.avisos, aviso);
  assert.deepEqual(await guardados(e), ['app', 'release.json']);
  assert.deepEqual((await meta(e)).omitidos, [{ nombre: 'sin', causa: 'sin_https' }]);
  const antes = descargadas(e).length;
  const r2 = await copiarUna(e, M2);
  assert.deepEqual(r2.avisos, aviso);
  assert.equal(r2.cambios, false);
  assert.equal(descargadas(e).length, antes);
});

test('redirección a algo que no es https: cuenta como fallo de descarga', async () => {
  for (const urlFinal of ['http://descargas.test/app', 'ftp://descargas.test/app']) {
    const e = await conRelease([art('app', 'UNO'), art('b', 'DOS')], {
      [url('app')]: { cuerpo: 'UNO', urlFinal }, [url('b')]: fichero('DOS'),
    });
    const r = await copiarUna(e, M1);
    assert.deepEqual(r.avisos, [{ motivo: 'release', detalle: 'No se guardaron 1 ficheros: app (fallo al descargar)' }]);
    assert.equal(r.parche.release_id, null);
    assert.deepEqual(await guardados(e), ['b', 'release.json']);
  }
});

test('redirección a otra dirección https: se guarda', async () => {
  const e = await conRelease([art('app', 'UNO')], { [url('app')]: { cuerpo: 'UNO', urlFinal: 'https://cdn.test/x' } });
  const r = await copiarUna(e, M1);
  assert.deepEqual(r.avisos, []);
  assert.deepEqual(await guardados(e), ['app', 'release.json']);
});

test('fallo de descarga en uno de dos: se guarda el otro y se reintenta', async () => {
  // La segunda dirección responde con otra cosa: el fallo de descarga de la primera pesa más.
  const e = await conRelease([art('app', 'UNO'), art('b', 'DOS', [url('b'), url('b2')])], {
    [url('app')]: fichero('UNO'), [url('b')]: { status: 500 }, [url('b2')]: fichero('OTRO'),
  });
  const r = await copiarUna(e, M1);
  assert.deepEqual(r.avisos, [{ motivo: 'release', detalle: 'No se guardaron 1 ficheros: b (fallo al descargar)' }]);
  assert.equal(r.parche.release_id, null);
  assert.equal(r.parche.release_tag, 'v1.0');
  assert.deepEqual(await guardados(e), ['app', 'release.json']);

  e.fetch.rutas[url('b')] = fichero('DOS');
  const r2 = await copiarUna(e, M2);
  assert.deepEqual(r2.avisos, []);
  assert.match(r2.parche.release_id, /^[0-9a-f]{64}$/);
  assert.deepEqual(await guardados(e), ['app', 'b', 'release.json']);
});

test('ninguno descargable tras uno bueno: aviso y el anterior intacto', async () => {
  const e = await conUnoGuardado();
  const firma = e.fuente.release_id;
  e.fetch.rutas[RELEASES] = releases([art('nuevo', 'DOS')], { id: 'r2', tagName: 'v2.0', createdAt: 2000 });
  const r = await copiarUna(e, M2);
  assert.deepEqual(r.avisos, [{ motivo: 'release', detalle: 'No se guardaron 1 ficheros: nuevo (fallo al descargar)' }]);
  assert.equal(r.cambios, false);
  assert.equal(e.fuente.release_id, firma);
  assert.equal(e.fuente.release_tag, 'v1.0');
  assert.deepEqual(await guardados(e), ['app', 'release.json']);
  await assert.rejects(fs.readdir(path.join(e.dirTrabajo, 'release')), { code: 'ENOENT' });
});

// Un release con `app` y `b` ya guardado, y la lista que el seed da después para el mismo id.
async function conDosGuardados(despues) {
  const e = await conRelease([art('app', 'UNO'), art('b', 'DOS')], { [url('app')]: fichero('UNO'), [url('b')]: fichero('DOS') });
  await copiarUna(e, M1);
  e.fetch.rutas[RELEASES] = releases(despues);
  e.fetch.llamadas.length = 0;
  return e;
}
const retirado = (artefacto, por = DELEGADO) => ({ ...artefacto, redactions: [{ user: { id: por }, reason: 'r' }] });
const adjuntos = async (e) => (await meta(e)).adjuntos.map((a) => [a.nombre, a.cid]);
const DOS_ENTEROS = [['app', cid('UNO')], ['b', cid('DOS')]];

async function intactos(e, r) {
  assert.deepEqual(r.avisos, []);
  assert.deepEqual(await guardados(e), ['app', 'b', 'release.json']);
  assert.equal(await leer(e, 'app'), 'UNO');
  assert.equal(await leer(e, 'b'), 'DOS');
  assert.deepEqual(await adjuntos(e), DOS_ENTEROS);
  assert.deepEqual((await meta(e)).omitidos, []);
  assert.match(r.parche.release_id, /^[0-9a-f]{64}$/);
  assert.deepEqual(await fs.readdir(e.dirTrabajo), []);
}

test('mismo release, un artefacto pierde sus direcciones: se conserva lo guardado', async () => {
  const e = await conDosGuardados([art('app', 'UNO', []), art('b', 'DOS')]);
  await intactos(e, await copiarUna(e, M2));
  assert.deepEqual(descargadas(e), []);
});

test('mismo release, un artefacto desaparece de la lista: se conserva lo guardado', async () => {
  const e = await conDosGuardados([art('app', 'UNO')]);
  await intactos(e, await copiarUna(e, M2));
  assert.deepEqual(descargadas(e), []);
});

test('mismo release, el seed ya no sirve un fichero guardado: no se descarga ni se pierde', async () => {
  const e = await conDosGuardados([art('app', 'UNO', [url('caida')]), art('b', 'DOS')]);
  await intactos(e, await copiarUna(e, M2));
  assert.deepEqual(descargadas(e), []);
});

test('reintento tras release_id null: lo ya guardado se reutiliza aunque ahora falle', async () => {
  const e = await conRelease([art('app', 'UNO'), art('b', 'DOS')], { [url('app')]: fichero('UNO') });
  await copiarUna(e, M1);
  assert.equal(e.fuente.release_id, null);
  e.fetch.rutas[url('app')] = { status: 500 };
  e.fetch.rutas[url('b')] = fichero('DOS');
  e.fetch.llamadas.length = 0;
  await intactos(e, await copiarUna(e, M2));
  assert.deepEqual(descargadas(e), [url('b')]);
});

test('un fichero guardado que ya no cumple su huella no se reutiliza', async () => {
  const e = await conDosGuardados([art('app', 'UNO'), art('c', 'TRES')]);
  e.fetch.rutas[url('c')] = fichero('TRES');
  await fs.writeFile(path.join(dirRelease(e), 'app'), 'podrido');
  await fs.writeFile(path.join(dirRelease(e), 'b'), 'podrido');
  const r = await copiarUna(e, M2);
  assert.deepEqual(r.avisos, []);
  assert.deepEqual(await guardados(e), ['app', 'c', 'release.json']);
  assert.equal(await leer(e, 'app'), 'UNO');
});

test('un fichero retirado por un responsable no se arrastra', async () => {
  const e = await conDosGuardados([art('app', 'UNO'), retirado(art('b', 'DOS'))]);
  const r = await copiarUna(e, M2);
  assert.deepEqual(r.avisos, []);
  assert.deepEqual(await guardados(e), ['app', 'release.json']);
  assert.deepEqual(await adjuntos(e), [['app', cid('UNO')]]);
});

test('una retirada de un tercero no quita el fichero', async () => {
  const e = await conDosGuardados([art('app', 'UNO'), retirado(art('b', 'DOS'), 'did:key:zX')]);
  await copiarUna(e, M2);
  assert.deepEqual(await guardados(e), ['app', 'b', 'release.json']);
});

test('retirada que llega cuando el artefacto ya no se listaba (misma firma): se quita', async () => {
  const e = await conDosGuardados([art('app', 'UNO')]);
  await copiarUna(e, M2);
  const firma = e.fuente.release_id;
  e.fetch.rutas[RELEASES] = releases([art('app', 'UNO'), retirado(art('b', 'DOS'))]);
  const r = await copiarUna(e, '2026-10-14T090000Z');
  assert.equal(r.parche.release_id, firma);
  assert.deepEqual(await guardados(e), ['app', 'release.json']);
});

test('nombres: un fichero nuevo no pisa a uno arrastrado ni a uno reutilizado', async () => {
  // `app` (UNO) deja de listarse; `b` (DOS) se reutiliza, y llegan otros dos con esos nombres.
  const e = await conDosGuardados([art('app', 'TRES', [url('3')]), art('b', 'CUATRO', [url('4')]), art('b', 'DOS')]);
  e.fetch.rutas[url('3')] = fichero('TRES');
  e.fetch.rutas[url('4')] = fichero('CUATRO');
  const r = await copiarUna(e, M2);
  assert.deepEqual(r.avisos, []);
  assert.deepEqual(await guardados(e), ['2-app', '2-b', 'app', 'b', 'release.json']);
  for (const [nombre, contenido] of [['app', 'UNO'], ['b', 'DOS'], ['2-app', 'TRES'], ['2-b', 'CUATRO']]) {
    assert.equal(await leer(e, nombre), contenido, nombre);
  }
});

test('release con otro id: no se arrastra nada del anterior', async () => {
  const e = await conDosGuardados([]);
  e.fetch.rutas[RELEASES] = releases([art('app', 'UNO')], { id: 'r2', createdAt: 2000 });
  await copiarUna(e, M2);
  assert.deepEqual(await guardados(e), ['app', 'release.json']);
});

test('sin releases (404 o ninguno válido): ni carpeta ni aviso', async () => {
  for (const ruta of [{ status: 404 }, { json: [] }, releases([art('app', 'UNO')], { creator: { id: 'did:key:zX' } })]) {
    const e = await escenarioRadicle({ rutas: { [RELEASES]: ruta } });
    const r = await copiarUna(e, M1);
    assert.deepEqual(r.avisos, [], JSON.stringify(ruta));
    await assert.rejects(fs.readdir(dirRelease(e)), { code: 'ENOENT' });
  }
});

test('404 en releases y después 404 del repo entero: lo guardado sigue', async () => {
  const e = await conUnoGuardado();
  e.fetch.rutas[RELEASES] = { status: 404 };
  const r = await copiarUna(e, M2);
  assert.deepEqual(r.avisos, []);
  assert.deepEqual(await guardados(e), ['app', 'release.json']);
  e.fetch.rutas[RUTA] = { status: 404 };
  assert.equal((await e.rad.comprobar(e.fuente)).motivo, 'no_encontrado');
  assert.deepEqual(await guardados(e), ['app', 'release.json']);
});

test('API de releases o delegados inservible: el código se copia, aviso y el release queda', async () => {
  const casos = [
    [RELEASES, { status: 500 }], [RELEASES, { error: 'ENOTFOUND' }], [RELEASES, { json: { no: 'lista' } }],
    [RELEASES, { cuerpo: '<html>' }], [RELEASES, { cuerpo: 'null' }], [RUTA, { json: {} }], [RUTA, { json: { delegates: 'x' } }], [RUTA, { status: 500 }],
  ];
  for (const [ruta, respuesta] of casos) {
    const e = await conUnoGuardado();
    e.fuente.huella_refs = null;
    e.fetch.rutas[ruta] = respuesta;
    const r = await copiarUna(e, M2);
    const caso = `${ruta} ${JSON.stringify(respuesta)}`;
    assert.deepEqual(motivos(r), ['release'], caso);
    assert.equal(r.cambios, true, caso);
    assert.equal('release_id' in r.parche, false, caso);
    assert.deepEqual(await guardados(e), ['app', 'release.json'], caso);
  }
});

test('nombres repetidos: app, 2-app y 3-App', async () => {
  const e = await conRelease([art('app', 'UNO', [url('1')]), art('app', 'DOS', [url('2')]), art('App', 'TRES', [url('3')])], {
    [url('1')]: fichero('UNO'), [url('2')]: fichero('DOS'), [url('3')]: fichero('TRES'),
  });
  const r = await copiarUna(e, M1);
  assert.deepEqual(r.avisos, []);
  assert.deepEqual(await guardados(e), ['2-app', '3-App', 'app', 'release.json']);
  assert.equal(await leer(e, 'app'), 'UNO');
  assert.equal(await leer(e, '2-app'), 'DOS');
});

test('nombres, tag y título hostiles no salen de la carpeta release', async () => {
  const largo = `${'a'.repeat(400)}.zip`;
  const e = await escenarioRadicle({
    rutas: {
      [RELEASES]: releases(
        [art('../../fuera', 'UNO', [url('1')]), art('release.json', 'DOS', [url('2')]), art(largo, 'TRES', [url('3')]),
          art('../../omitido', 'x', [])],
        { id: '../../id', tagName: '../../tag', title: '../../titulo' },
      ),
      [url('1')]: fichero('UNO'), [url('2')]: fichero('DOS'), [url('3')]: fichero('TRES'),
    },
  });
  const r = await copiarUna(e, M1);
  assert.deepEqual(r.avisos, [{ motivo: 'release', detalle: 'No se guardaron 1 ficheros: omitido (sin dirección https)' }]);
  assert.deepEqual(await guardados(e), ['_release.json', `${'a'.repeat(196)}.zip`, 'fuera', 'release.json']);
  assert.equal(r.parche.release_tag, '../../tag');
  assert.deepEqual((await fs.readdir(e.almacen.rutaFuente(e.fuente))).sort(), ['mirror.git', 'release', 'snapshots']);
  assert.deepEqual(await fs.readdir(e.dirTrabajo), []);
});

const v = (n, artifacts) => releases(artifacts, { id: `r${n}`, tagName: `v${n}.0`, createdAt: n * 1000 }).json[0];
const AVISO_ANTERIOR = [{
  motivo: 'release',
  detalle: 'El seed ofrece como último un release anterior al guardado (v1.0, frente a v2.0); se conserva el guardado',
}];

async function anteriorRechazado(despues) {
  const e = await escenarioRadicle({
    rutas: { [RELEASES]: { json: [v(1, [art('a', 'UNO')]), v(2, [art('b', 'DOS')])] }, [url('a')]: fichero('UNO'), [url('b')]: fichero('DOS') },
  });
  await copiarUna(e, M1);
  const firma = e.fuente.release_id;
  e.fetch.rutas[RELEASES] = { json: despues };
  e.fetch.llamadas.length = 0;
  const r = await copiarUna(e, M2);
  assert.deepEqual(r.avisos, AVISO_ANTERIOR);
  assert.equal(r.cambios, false);
  assert.deepEqual(Object.keys(r.parche), ['huella_refs']);
  assert.equal(e.fuente.release_id, firma);
  assert.equal(e.fuente.release_tag, 'v2.0');
  assert.deepEqual(await guardados(e), ['b', 'release.json']);
  assert.equal(await leer(e, 'b'), 'DOS');
  assert.deepEqual(descargadas(e), []);
}

test('el seed solo lista un release anterior al guardado: no lo sustituye', async () => {
  await anteriorRechazado([v(1, [art('a', 'UNO')])]);
});

test('el guardado queda retirado y se elige uno anterior: se conserva el guardado', async () => {
  await anteriorRechazado([v(1, [art('a', 'UNO')]), v(2, [retirado(art('b', 'DOS'))])]);
});

test('otro release con la misma fecha que el guardado sí lo sustituye', async () => {
  const e = await conUnoGuardado();
  e.fetch.rutas[RELEASES] = releases([art('app', 'UNO')], { id: 'r0', tagName: 'v1.1' });
  const r = await copiarUna(e, M2);
  assert.deepEqual(r.avisos, []);
  assert.equal(e.fuente.release_tag, 'v1.1');
});

test('muchos omitidos: se nombran cinco, recortados, y el resto se cuenta', async () => {
  const largo = 'x'.repeat(150);
  const malos = [largo, 'm2', 'm3', 'm4', 'm5', 'm6', 'm7'].map((n) => art(n, n, []));
  const e = await conRelease([art('app', 'UNO'), ...malos], { [url('app')]: fichero('UNO') });
  const r = await copiarUna(e, M1);
  const causa = '(sin dirección https)';
  assert.equal(r.avisos[0].detalle, `No se guardaron 7 ficheros: ${'x'.repeat(59)}… ${causa}, `
    + ['m2', 'm3', 'm4', 'm5'].map((n) => `${n} ${causa}`).join(', ') + ' y 2 más');
});

// `app` se guarda y `b` falla siempre.
async function conFalloPermanente() {
  const e = await conRelease([art('app', 'UNO'), art('b', 'DOS')], { [url('app')]: fichero('UNO') });
  await copiarUna(e, M1);
  return e;
}
const FALLA_B = [{ motivo: 'release', detalle: 'No se guardaron 1 ficheros: b (fallo al descargar)' }];

test('descarga que falla siempre: no se reescribe la carpeta ni cuenta como cambio', async () => {
  const e = await conFalloPermanente();
  const antes = await fs.stat(dirRelease(e));
  for (const marca of [M2, '2026-10-14T090000Z']) {
    e.fetch.llamadas.length = 0;
    const r = await copiarUna(e, marca);
    assert.deepEqual(r.avisos, FALLA_B);
    assert.equal(r.cambios, false);
    assert.deepEqual(Object.keys(r.parche), ['huella_refs']);
    assert.equal(e.fuente.release_id, null);
    assert.deepEqual(descargadas(e), [url('b')]);
  }
  assert.equal((await fs.stat(dirRelease(e))).ino, antes.ino);
  assert.deepEqual(await guardados(e), ['app', 'release.json']);
});

test('con una descarga que falla siempre, un fichero guardado y dañado sí se repone', async () => {
  const e = await conFalloPermanente();
  await fs.writeFile(path.join(dirRelease(e), 'app'), 'MAL');
  const r = await copiarUna(e, M2);
  assert.equal(r.cambios, true);
  assert.equal(await leer(e, 'app'), 'UNO');
});

test('con una descarga que falla siempre, si la fuente no anotó el release se vuelve a anotar', async () => {
  const e = await conFalloPermanente();
  e.fuente.release_tag = null;
  const r = await copiarUna(e, M2);
  assert.equal(r.parche.release_tag, 'v1.0');
  assert.equal(r.parche.release_id, null);
});
