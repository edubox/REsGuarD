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
    [RELEASES, { cuerpo: '<html>' }], [RUTA, { json: {} }], [RUTA, { json: { delegates: 'x' } }], [RUTA, { status: 500 }],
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
