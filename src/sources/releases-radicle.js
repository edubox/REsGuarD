import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { blake3 } from '@noble/hashes/blake3.js';

// La lista de releases la da un seed que no es de fiar: nada se da por supuesto
// sobre su forma, y solo cuenta lo publicado por los responsables del repo.

const lista = (v) => (Array.isArray(v) ? v : []);
const texto = (v) => typeof v === 'string' && v !== '';
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

const deResponsables = (release, responsables) =>
  lista(release.artifacts).filter((a) => texto(a?.cid) && responsables.has(a.author?.id));

// Solo anulan la retirada del autor (que ya es responsable) o la de otro responsable.
const retirado = (a, responsables) => lista(a.redactions).some((r) => responsables.has(r?.user?.id));

function artefactosDe(release, responsables) {
  return deResponsables(release, responsables)
    .filter((a) => texto(a.name) && !retirado(a, responsables))
    .map((a) => ({
      nombre: a.name,
      cid: a.cid,
      urls: lista(a.locations).map((l) => l?.url).filter((u) => texto(u) && u.startsWith('https://') && !/\s/.test(u)),
    }));
}

// Cambia si cambian el release, sus ficheros o sus direcciones; no con el orden.
function firmaDe(id, artefactos) {
  const lineas = artefactos.map((a) => [a.cid, ...[...a.urls].sort()].join(' ')).sort();
  return createHash('sha256').update([id, ...lineas].join('\n')).digest('hex');
}

export function elegirRelease(releases, delegados) {
  const responsables = new Set(lista(delegados).filter(texto));
  let ultimo = null;
  for (const r of lista(releases)) {
    if (!texto(r?.id) || !responsables.has(r.creator?.id) || typeof r.createdAt !== 'number') continue;
    const fecha = new Date(r.createdAt * 1000);
    if (Number.isNaN(fecha.getTime())) continue;
    // A igual fecha decide el id: el seed no tiene por qué listar siempre en el mismo orden.
    if (ultimo && (fecha < ultimo.fecha || (+fecha === +ultimo.fecha && r.id <= ultimo.r.id))) continue;
    const artefactos = artefactosDe(r, responsables);
    if (artefactos.length > 0) ultimo = { r, fecha, artefactos };
  }
  if (!ultimo) return null;
  const { r, fecha, artefactos } = ultimo;
  return {
    id: r.id,
    tag: texto(r.tagName) ? r.tagName : texto(r.oid) ? r.oid.slice(0, 7) : '',
    titulo: texto(r.title) ? r.title : '',
    fecha: fecha.toISOString(),
    firma: firmaDe(r.id, artefactos),
    artefactos,
    retirados: deResponsables(r, responsables).filter((a) => retirado(a, responsables)).map((a) => a.cid),
  };
}

// CIDv1 (01) `raw` (55) con BLAKE3 (1e) de 32 bytes (20), en multibase base32 (`b`).
function cidDeHuella(huella) {
  let cid = 'b';
  let resto = 0;
  let bits = 0;
  for (const byte of [0x01, 0x55, 0x1e, 0x20, ...huella]) {
    resto = ((resto << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      cid += BASE32[(resto >> bits) & 31];
    }
  }
  return bits > 0 ? cid + BASE32[(resto << (5 - bits)) & 31] : cid;
}

// Cualquier otro formato de CID no coincide nunca: no se puede comprobar.
export async function cumpleCid(fichero, cid) {
  const hash = blake3.create();
  for await (const trozo of createReadStream(fichero)) hash.update(trozo);
  return cid === cidDeHuella(hash.digest());
}
