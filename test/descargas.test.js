import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsBase, { existsSync } from 'node:fs';
import { Readable } from 'node:stream';
import path from 'node:path';
import { abrirStore } from '../src/store.js';
import { crearAlmacen } from '../src/almacen.js';
import { crearApp } from '../src/api.js';
import { tmp } from './_ayuda.js';
import { RID } from './_radicle.js';

const AHORA = new Date('2026-10-20T09:00:00Z');
const VIEJA = '2026-10-12T090000Z.code.bundle';
const NUEVA = '2026-10-19T090000Z.wiki.bundle';

async function montar(t, { envolver } = {}) {
  const base = await tmp();
  const store = abrirStore(':memory:');
  const almacen = crearAlmacen({ raiz: () => store.ajuste('almacen_raiz') });
  // Un segmento con punto: sendFile lo rechazaría sin dotfiles: 'allow'.
  const destino = path.join(base, '.oculta', 'nas');
  await almacen.preparar(destino);
  store.ponerAjuste('almacen_raiz', destino);
  const planificador = { encolar: () => true, estado: () => ({ enCurso: null, cola: [] }) };
  const app = crearApp({
    store, almacen: envolver ? envolver(almacen) : almacen, planificador, notificador: {}, tipos: {},
    publico: path.join(base, 'public'), datos: path.join(base, 'datos'), ahora: () => AHORA,
  });
  const servidor = app.listen(0);
  t.after(() => servidor.close());
  const url = `http://127.0.0.1:${servidor.address().port}`;
  const pedir = async (ruta, headers = {}) => {
    const r = await fetch(url + ruta, { redirect: 'manual', headers });
    const cuerpo = await r.text();
    const json = r.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(cuerpo) : null;
    return { status: r.status, headers: r.headers, cuerpo, json };
  };

  const fuente = store.crearFuente({ tipo: 'github', owner: 'o', repo: 'proyecto', frecuenciaHoras: 24, diasGuardar: 30, ahora: AHORA });
  const raiz = almacen.rutaFuente(fuente);
  const poner = async (relativa, contenido) => {
    const f = path.join(raiz, relativa);
    await fs.mkdir(path.dirname(f), { recursive: true });
    await fs.writeFile(f, contenido);
  };
  const api = `/api/fuentes/${fuente.id}`;
  return { base, destino, store, almacen, fuente, raiz, poner, pedir, api };
}

async function sembrar(m) {
  await m.poner('release/release.json', JSON.stringify({ tag: 'v2', nombre: 'Versión 2', publicado: '2026-10-01T00:00:00Z', notas: '<b>notas</b>' }));
  await m.poner('release/app.apk', 'contenido del apk');
  await m.poner('release/pagina.html', '<script>alert(1)</script>');
  await m.poner(`snapshots/${VIEJA}`, 'bundle viejo');
  await m.poner(`snapshots/${NUEVA}`, 'bundle nuevo!');
}

function esDescarga(r, nombre) {
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-disposition'), `attachment; filename="${nombre}"`);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('content-type'), 'application/octet-stream');
}

test('detalle: fuente, release con sus ficheros, instantáneas de la más reciente a la más antigua y ejecuciones', async (t) => {
  const m = await montar(t);
  await sembrar(m);
  const ej = m.store.iniciarEjecucion(m.fuente.id, AHORA);
  const r = await m.pedir(`${m.api}/detalle`);
  assert.equal(r.status, 200);
  assert.equal(r.json.fuente.id, m.fuente.id);
  assert.equal(r.json.fuente.ruta, m.raiz);
  assert.deepEqual(r.json.release, {
    tag: 'v2', titulo: 'Versión 2', publicado: '2026-10-01T00:00:00Z', notas: '<b>notas</b>',
    ficheros: [{ nombre: 'app.apk', bytes: 17 }, { nombre: 'pagina.html', bytes: 25 }], omitidos: [],
  });
  assert.deepEqual(r.json.instantaneas, [
    { nombre: NUEVA, tipo: 'wiki', fecha: '2026-10-19T09:00:00.000Z', bytes: 13 },
    { nombre: VIEJA, tipo: 'code', fecha: '2026-10-12T09:00:00.000Z', bytes: 12 },
  ]);
  assert.deepEqual(r.json.ejecuciones.map((e) => e.id), [ej]);
});

test('detalle: cada copia del historial trae su motivo en palabras', async (t) => {
  const m = await montar(t);
  await sembrar(m);
  const ej = m.store.iniciarEjecucion(m.fuente.id, AHORA);
  m.store.terminarEjecucion(ej, { fin: AHORA, resultado: 'aviso', motivo: 'wiki+release', detalle: null, cambios: false });
  const r = await m.pedir(`${m.api}/detalle`);
  assert.equal(r.json.ejecuciones[0].motivo_texto, 'falló la copia de la wiki; falló la descarga del último release');
});

test('detalle: el release de Radicle trae título y omitidos; sin nada guardado es null', async (t) => {
  const m = await montar(t);
  let r = await m.pedir(`${m.api}/detalle`);
  assert.equal(r.status, 200);
  assert.equal(r.json.release, null);
  assert.deepEqual(r.json.instantaneas, []);
  const omitidos = [{ nombre: 'x', causa: 'descarga' }];
  await m.poner('release/release.json', JSON.stringify({ tag: 'v1', titulo: 'Uno', publicado: null, omitidos }));
  r = await m.pedir(`${m.api}/detalle`);
  assert.deepEqual(r.json.release, { tag: 'v1', titulo: 'Uno', publicado: null, notas: '', ficheros: [], omitidos });
  await m.poner('release/release.json', '{roto');
  await m.poner('release/f', 'f');
  r = await m.pedir(`${m.api}/detalle`);
  assert.deepEqual(r.json.release, { tag: '', titulo: '', publicado: null, notas: '', ficheros: [{ nombre: 'f', bytes: 1 }], omitidos: [] });
});

test('fichero del release y bundle: cuerpo exacto y como descarga, también un .html', async (t) => {
  const m = await montar(t);
  await sembrar(m);
  let r = await m.pedir(`${m.api}/release/ficheros/app.apk`);
  esDescarga(r, 'app.apk');
  assert.equal(r.cuerpo, 'contenido del apk');
  r = await m.pedir(`${m.api}/release/ficheros/pagina.html`);
  esDescarga(r, 'pagina.html');
  assert.equal(r.cuerpo, '<script>alert(1)</script>');
  // Un nombre con punto delante también se sirve (dotfiles: 'allow').
  await m.poner('release/.env.ejemplo', 'A=1');
  esDescarga(await m.pedir(`${m.api}/release/ficheros/.env.ejemplo`), '.env.ejemplo');
  r = await m.pedir(`${m.api}/instantaneas/${VIEJA}`);
  esDescarga(r, `proyecto-${VIEJA}`);
  assert.equal(r.cuerpo, 'bundle viejo');
});

test('en Radicle el bundle se llama como el proyecto, no como el identificador', async (t) => {
  const m = await montar(t);
  const f = m.store.crearFuente({ tipo: 'radicle', owner: 'heartwood', repo: RID, seed: 'seed.radicle.xyz', frecuenciaHoras: 24, diasGuardar: 30, ahora: AHORA });
  const dir = path.join(m.almacen.rutaFuente(f), 'snapshots');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, VIEJA), 'x');
  esDescarga(await m.pedir(`/api/fuentes/${f.id}/instantaneas/${VIEJA}`), `heartwood-${VIEJA}`);
});

test('lo que no está en la lista da 404 con texto', async (t) => {
  const m = await montar(t);
  await sembrar(m);
  await m.poner('secreto', 'no');
  await fs.rm(path.join(m.raiz, 'snapshots', VIEJA));
  for (const ruta of [
    'release/ficheros/..%2Fsecreto', 'release/ficheros/..%2F..%2Fx', 'release/ficheros/release.json',
    'release/ficheros/no-existe', `instantaneas/${VIEJA}`, 'instantaneas/..%2Fsecreto', 'instantaneas/..%2Frelease%2Fapp.apk',
  ]) {
    const r = await m.pedir(`${m.api}/${ruta}`);
    assert.equal(r.status, 404, ruta);
    assert.deepEqual(r.json, { error: 'Ese fichero ya no está guardado' }, ruta);
  }
  assert.equal((await m.pedir('/api/fuentes/999/detalle')).status, 404);
});

test('si el fichero desaparece justo antes de enviarlo: 404, sin cabeceras de descarga', async (t) => {
  const m = await montar(t, {
    envolver: (a) => ({ ...a, rutaInstantanea: async (f, n) => path.join(a.rutaFuente(f), 'snapshots', n) }),
  });
  const r = await m.pedir(`${m.api}/instantaneas/${VIEJA}`);
  assert.equal(r.status, 404);
  assert.deepEqual(r.json, { error: 'Ese fichero ya no está guardado' });
  assert.equal(r.headers.get('content-disposition'), null);
});

test('un rango imposible da 416, no un error interno', async (t) => {
  const m = await montar(t);
  await sembrar(m);
  const r = await m.pedir(`${m.api}/release/ficheros/app.apk`, { Range: 'bytes=1000-' });
  assert.equal(r.status, 416);
  assert.equal(r.headers.get('content-range'), 'bytes */17');
});

test('destino sin marca: 503 en las rutas de lectura', async (t) => {
  const m = await montar(t);
  await sembrar(m);
  await fs.rm(path.join(m.destino, '.resguard'));
  for (const ruta of ['detalle', 'release/ficheros/app.apk', `instantaneas/${VIEJA}`]) {
    const r = await m.pedir(`${m.api}/${ruta}`);
    assert.equal(r.status, 503, ruta);
    assert.match(r.json.error, /^No se puede leer la carpeta de destino: .*marca/, ruta);
  }
});

test('mirar y descargar con release.viejo a medio cambio no renombra nada', async (t) => {
  const m = await montar(t);
  await m.poner('release.viejo/release.json', '{"tag":"v1"}');
  await m.poner('release.viejo/app.apk', 'x');
  assert.equal((await m.pedir(`${m.api}/detalle`)).json.release, null);
  assert.equal((await m.pedir(`${m.api}/release/ficheros/app.apk`)).status, 404);
  assert.equal((await m.pedir(`${m.api}/release/descargar`)).status, 302);
  assert.equal(existsSync(path.join(m.raiz, 'release.viejo', 'app.apk')), true);
  assert.equal(existsSync(path.join(m.raiz, 'release')), false);
});

test('un enlace simbólico hacia fuera no se lista ni se sirve', async (t) => {
  const m = await montar(t);
  await m.poner('release/a', 'a');
  await fs.writeFile(path.join(m.base, 'secreto'), 'no');
  await fs.symlink(path.join(m.base, 'secreto'), path.join(m.raiz, 'release', 'enlace'));
  const d = await m.pedir(`${m.api}/detalle`);
  assert.deepEqual(d.json.release.ficheros.map((f) => f.nombre), ['a']);
  assert.equal((await m.pedir(`${m.api}/release/ficheros/enlace`)).status, 404);
});

test('release/descargar: con un fichero va a él; con varios o ninguno, a la página', async (t) => {
  const m = await montar(t);
  const pagina = `/repo.html?id=${m.fuente.id}#release`;
  const destino = async () => {
    const r = await m.pedir(`${m.api}/release/descargar`);
    assert.equal(r.status, 302);
    return r.headers.get('location');
  };
  assert.equal(await destino(), pagina);
  await m.poner('release/app+1.apk', 'x');
  assert.equal(await destino(), `${m.api}/release/ficheros/app%2B1.apk`);
  esDescarga(await m.pedir(await destino()), 'app+1.apk');
  await m.poner('release/otro', 'y');
  assert.equal(await destino(), pagina);
});

test('release/descargar sin poder leer el destino: a la página, que enseña el error', async (t) => {
  const m = await montar(t);
  await sembrar(m);
  await fs.rm(path.join(m.destino, '.resguard'));
  const r = await m.pedir(`${m.api}/release/descargar`);
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), `/repo.html?id=${m.fuente.id}#release`);
});

test('si falla al abrir después del stat, el error no lleva cabeceras de descarga', async (t) => {
  const m = await montar(t);
  await sembrar(m);
  const abrir = fsBase.createReadStream;
  t.mock.method(fsBase, 'createReadStream', (ruta, opciones) => {
    if (!String(ruta).startsWith(m.raiz)) return abrir(ruta, opciones);
    return new Readable({ read() { this.destroy(Object.assign(new Error('EIO'), { code: 'EIO' })); } });
  });
  const r = await m.pedir(`${m.api}/release/ficheros/app.apk`);
  assert.equal(r.status, 503);
  assert.match(r.headers.get('content-type'), /^application\/json/);
  for (const c of ['content-disposition', 'last-modified', 'cache-control', 'accept-ranges']) {
    assert.equal(r.headers.get(c), null, c);
  }
  // Express pone su propio ETag al JSON; el del fichero era de la forma «tamaño-fecha».
  assert.doesNotMatch(r.headers.get('etag') ?? '', /^W\/"[0-9a-f]+-[0-9a-f]{11}"$/);
  assert.match(r.json.error, /^No se puede leer la carpeta de destino/);
});

test('detalle: si el destino se desmonta mientras se lista, 503 y no listas vacías', async (t) => {
  const m = await montar(t, {
    envolver: (a) => ({
      ...a,
      instantaneas: async () => { await fs.rm(path.join(a.raiz(), '.resguard')); return []; },
    }),
  });
  await sembrar(m);
  const r = await m.pedir(`${m.api}/detalle`);
  assert.equal(r.status, 503);
  assert.match(r.json.error, /^No se puede leer la carpeta de destino/);
});

test('un «no está» con el destino ya desmontado es un 503, no un 404', async (t) => {
  const quitar = (a) => fs.rm(path.join(a.raiz(), '.resguard'), { force: true });
  const m = await montar(t, {
    envolver: (a) => ({
      ...a,
      rutaRelease: async () => { await quitar(a); return null; },
      rutaInstantanea: async () => { await quitar(a); return null; },
      ficherosRelease: async () => { await quitar(a); return []; },
    }),
  });
  for (const ruta of ['release/ficheros/app.apk', `instantaneas/${VIEJA}`, `instantaneas/${VIEJA}/zip`, 'release.zip']) {
    await m.almacen.preparar(m.destino);
    assert.equal((await m.pedir(`${m.api}/${ruta}`)).status, 503, ruta);
  }
});
