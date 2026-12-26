import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { git } from '../src/git.js';
import { commit, borrarRama } from './_ayuda.js';
import { escenarioRadicle, copiarUna, RID, RUTA } from './_radicle.js';

const M1 = '2026-10-12T090000Z';
const M2 = '2026-10-13T090000Z';

const nombres = async (e) => (await e.almacen.instantaneas(e.fuente)).map((i) => i.nombre);
const carpeta = (e) => path.join(e.base, 'nas', 'radicle', 'proyecto', RID);
const espejo = (e) => path.join(carpeta(e), 'mirror.git');

test('comprobar: ok con nombre del proyecto', async () => {
  const e = await escenarioRadicle();
  const r = await e.rad.comprobar(e.fuente);
  assert.equal(r.ok, true);
  assert.equal(r.nombre, 'proyecto');
  assert.match(r.huella, /^[0-9a-f]{64}$/);
  assert.equal(e.fetch.llamadas[0], `https://s.test/api/v1/repos/rad:${RID}`);
  assert.ok(e.fetch.opciones[0].signal instanceof AbortSignal);
});

test('comprobar: 404 de la API es no_encontrado aunque git responda', async () => {
  const e = await escenarioRadicle({ rutas: { [RUTA]: { status: 404 } } });
  const r = await e.rad.comprobar(e.fuente);
  assert.deepEqual(r, { ok: false, motivo: 'no_encontrado', detalle: 'El seed responde HTTP 404' });
});

test('comprobar: API caída y git bien → ok sin nombre', async () => {
  for (const ruta of [{ status: 500 }, { error: 'ENOTFOUND' }, { cuerpo: '<html>' }, { cuerpo: 'null' }]) {
    const e = await escenarioRadicle({ rutas: { [RUTA]: ruta } });
    const r = await e.rad.comprobar(e.fuente);
    assert.equal(r.ok, true, JSON.stringify(ruta));
    assert.equal('nombre' in r, false, JSON.stringify(ruta));
  }
});

test('comprobar: API y git fallan → red, con los dos detalles', async () => {
  const e = await escenarioRadicle({ rutas: { [RUTA]: { status: 500 } } });
  await fs.rm(e.origen.bare, { recursive: true });
  const r = await e.rad.comprobar(e.fuente);
  assert.equal(r.motivo, 'red');
  assert.match(r.detalle, /HTTP 500/);
  assert.match(r.detalle, /git ls-remote/);
});

test('comprobar: sin refs → vacio', async () => {
  const e = await escenarioRadicle();
  await borrarRama(e.origen, 'main');
  const r = await e.rad.comprobar(e.fuente);
  assert.deepEqual({ ok: r.ok, motivo: r.motivo }, { ok: false, motivo: 'vacio' });
});

test('copiar: espejo e instantánea en radicle/proyecto/<RID>; las refs/namespaces no se copian', async () => {
  const e = await escenarioRadicle();
  await git(['update-ref', 'refs/namespaces/z6Mk/refs/heads/ajena', 'HEAD'], { cwd: e.origen.bare });
  const r = await copiarUna(e, M1);
  assert.equal(r.cambios, true);
  assert.deepEqual(r.avisos, []);
  assert.deepEqual(Object.keys(r.parche), ['huella_refs']);
  assert.match(r.parche.huella_refs, /^[0-9a-f]{64}$/);

  const refs = await git(['for-each-ref'], { cwd: espejo(e) });
  assert.match(refs, /refs\/heads\/main/);
  assert.doesNotMatch(refs, /namespaces/);
  const bundle = path.join(carpeta(e), 'snapshots', `${M1}.code.bundle`);
  assert.doesNotMatch(await git(['bundle', 'list-heads', bundle]), /namespaces/);
});

test('copiar: segunda vez sin cambios → cambios false', async () => {
  const e = await escenarioRadicle();
  await copiarUna(e, M1);
  const r = await copiarUna(e, M2);
  assert.equal(r.cambios, false);
  assert.deepEqual(await nombres(e), [`${M1}.code.bundle`]);
});

test('copiar: un espejo dañado en el almacén se reconstruye y se avisa', async () => {
  const e = await escenarioRadicle();
  await copiarUna(e, M1);
  await fs.rm(path.join(espejo(e), 'objects'), { recursive: true });
  await fs.mkdir(path.join(espejo(e), 'objects'));
  await commit(e.origen, 'a.txt', 'dos');
  const r = await copiarUna(e, M2);
  assert.deepEqual(r.avisos.map((a) => a.motivo), ['espejo_dañado']);
  await git(['fsck', '--connectivity-only'], { cwd: espejo(e) });
});
