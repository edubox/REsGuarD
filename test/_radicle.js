import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { crearAlmacen } from '../src/almacen.js';
import { crearRadicle } from '../src/sources/radicle.js';
import { tmp, crearOrigen, commit, falsoFetch } from './_ayuda.js';

export const RID = 'z3gqcJUoA1n9HaHKufZs5FCSGazv5';
export const DELEGADO = 'did:key:zDelegado';
export const AJENO = 'did:key:zAjeno';
export const RUTA = `/api/v1/repos/rad:${RID}`;
export const RELEASES = `${RUTA}/releases`;

export const infoRepo = (extra = {}) => ({
  json: {
    delegates: [{ id: DELEGADO }],
    payloads: { 'xyz.radicle.project': { data: { name: 'proyecto' } } },
    ...extra,
  },
});

export async function escenarioRadicle({ rutas = {}, verificar, opcionesRadicle = {} } = {}) {
  const base = await tmp();
  const origen = await crearOrigen(base);
  await commit(origen, 'a.txt', 'uno');
  const almacen = crearAlmacen({ raiz: path.join(base, 'nas') });
  await almacen.preparar(path.join(base, 'nas'));
  const fetch = falsoFetch({ [RUTA]: infoRepo(), ...rutas });
  const rad = crearRadicle({
    fetch,
    urlRepo: () => origen.bare,
    ...(verificar ? { verificar } : {}),
    ...opcionesRadicle,
  });
  const fuente = {
    id: 1, tipo: 'radicle', owner: 'proyecto', repo: RID, seed: 's.test', frecuencia_horas: 24, dias_guardar: 30,
    huella_refs: null, huella_wiki: null, release_id: null, release_tag: null,
  };
  return { base, origen, almacen, fetch, rad, fuente, dirTrabajo: path.join(base, 'work') };
}

export async function copiarUna(e, marca) {
  const c = await e.rad.comprobar(e.fuente);
  assert.equal(c.ok, true, `comprobar falló: ${c.motivo}`);
  await fs.mkdir(e.dirTrabajo, { recursive: true });
  const r = await e.rad.copiar(e.fuente, { almacen: e.almacen, dirTrabajo: e.dirTrabajo, marca, huella: c.huella });
  Object.assign(e.fuente, r.parche);
  return r;
}

// CIDv1 `raw` + BLAKE3-256 en multibase base32, a partir de la huella en hexadecimal.
export function cidDe(digestHex) {
  const bytes = Buffer.from(`01551e20${digestHex}`, 'hex');
  const bits = [...bytes].map((b) => b.toString(2).padStart(8, '0')).join('');
  return 'b' + bits.match(/.{1,5}/g).map((q) => 'abcdefghijklmnopqrstuvwxyz234567'[parseInt(q.padEnd(5, '0'), 2)]).join('');
}
