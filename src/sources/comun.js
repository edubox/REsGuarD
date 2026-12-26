import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync, createWriteStream } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { git } from '../git.js';
import { FalloCopia } from '../errores.js';

const REFSPECS = ['+refs/heads/*:refs/heads/*', '+refs/tags/*:refs/tags/*'];

// Nombre de fichero plano y sin sorpresas para un adjunto cuyo nombre viene de fuera.
export function nombreSeguro(nombre) {
  const n = String(nombre).replaceAll('\\', '/').split('/').pop().replace(/[^A-Za-z0-9._+-]/g, '_');
  if (n === '') return '_adjunto';
  if (n === '.' || n === '..' || n.toLowerCase() === 'release.json') return `_${n}`;
  return n;
}

// Solo ramas y etiquetas: las referencias de pull requests quedan fuera.
export async function refs(url) {
  const salida = await git(['ls-remote', '--heads', '--tags', url], { timeout: 120_000 });
  return salida.split('\n').filter(Boolean).sort();
}

export const huellaDe = (lineas) => createHash('sha256').update(lineas.join('\n')).digest('hex');

export const verificarBundle = (bundle, cwd) => git(['bundle', 'verify', '-q', bundle], { cwd });

// El HEAD del espejo apunta a la rama por defecto del origen para que
// `git clone <bundle>` saque esa rama.
async function fijarHead(local, url) {
  try {
    const salida = await git(['ls-remote', '--symref', url, 'HEAD'], { timeout: 120_000 });
    const m = salida.match(/^ref: (refs\/heads\/\S+)\tHEAD/m);
    if (m) await git(['symbolic-ref', 'HEAD', m[1]], { cwd: local });
  } catch {
    // sin HEAD el bundle sigue conteniendo todas las ramas
  }
}

// Sin --prune, una rama o etiqueta que el origen borró sigue en el espejo. Si
// el origen crea después otra que choca con ella (`a` frente a `a/b`: git no
// puede tener las dos), el fetch fallaría para siempre. La antigua se aparta,
// sin perderla, a refs/conservadas/<marca>/…; las que no chocan no se tocan.
// Todo ocurre en la copia local: el almacén solo cambia si la copia termina.
async function apartarConflictos(local, remotas, marca) {
  const salida = await git(['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads', 'refs/tags'], { cwd: local });
  for (const linea of salida.split('\n').filter(Boolean)) {
    const corte = linea.indexOf(' ');
    const sha = linea.slice(0, corte);
    const ref = linea.slice(corte + 1);
    if (remotas.has(ref)) continue;
    let choca = false;
    for (const r of remotas) {
      if (r.startsWith(`${ref}/`) || ref.startsWith(`${r}/`)) {
        choca = true;
        break;
      }
    }
    if (!choca) continue;
    // Primero se crea la conservada y solo después se borra la original.
    await git(['update-ref', `refs/conservadas/${marca}/${ref.slice('refs/'.length)}`, sha], { cwd: local });
    await git(['update-ref', '-d', ref, sha], { cwd: local });
  }
}

// Trae el espejo del almacén, lo actualiza en local, publica una instantánea
// si hay cambios y devuelve el espejo. Git nunca toca el almacén.
export async function espejar({ fuente, almacen, dirTrabajo, nombre, tipo, url, huella, huellaAnterior, marca, verificar }) {
  const local = path.join(dirTrabajo, nombre);
  let dañado = false;
  if (await almacen.traerDir(fuente, nombre, local)) {
    try {
      await git(['fsck', '--connectivity-only'], { cwd: local });
    } catch {
      dañado = true;
      await fs.rm(local, { recursive: true, force: true });
    }
  }
  if (!existsSync(local)) await git(['init', '--bare', '-q', local]);
  let remotas;
  try {
    remotas = new Set((await refs(url)).map((l) => l.split('\t')[1]).filter((r) => r && !r.endsWith('^{}')));
  } catch (e) {
    throw new FalloCopia('red', e.message);
  }
  await apartarConflictos(local, remotas, marca);
  try {
    // Sin --prune: lo que se borra en el origen se conserva aquí.
    // gc.auto=0: el gc automático corre en segundo plano y chocaría con la copia al almacén.
    await git(['-c', 'gc.auto=0', 'fetch', '-q', url, ...REFSPECS], { cwd: local });
  } catch (e) {
    throw new FalloCopia('red', e.message);
  }
  await git(['-c', 'gc.autoDetach=false', 'gc', '--auto', '-q'], { cwd: local });
  await fijarHead(local, url);

  const hayInstantanea = (await almacen.instantaneas(fuente)).some((i) => i.tipo === tipo);
  let cambios = false;
  if (huella !== huellaAnterior || !hayInstantanea) {
    const bundle = path.join(dirTrabajo, `${marca}.${tipo}.bundle`);
    await git(['bundle', 'create', '-q', bundle, '--all'], { cwd: local });
    try {
      await verificar(bundle, local);
    } catch (e) {
      throw new FalloCopia('bundle_invalido', e.message);
    }
    await almacen.publicarInstantanea(fuente, bundle);
    await fs.rm(bundle, { force: true });
    cambios = true;
  }
  await almacen.llevarDir(local, fuente, nombre);
  await fs.rm(local, { recursive: true, force: true });
  return { cambios, dañado };
}

// Descarga un adjunto a disco. Si pasan inactividadMs sin recibir ni un byte se aborta.
// Con soloHttps, falla si las redirecciones acaban fuera de https.
export async function descargar({ fetch, url, destino, nombre, inactividadMs, soloHttps = false }) {
  const ac = new AbortController();
  let t;
  const armar = () => {
    clearTimeout(t);
    t = setTimeout(() => ac.abort(), inactividadMs);
  };
  armar();
  try {
    const d = await fetch(url, { headers: { 'User-Agent': 'resguard' }, signal: ac.signal });
    if (!d.ok || !d.body) {
      await d.body?.cancel();
      throw new FalloCopia('release', `HTTP ${d.status} al descargar ${nombre}`);
    }
    if (soloHttps && new URL(d.url || url).protocol !== 'https:') {
      await d.body.cancel();
      throw new FalloCopia('release', `${nombre}: la descarga redirige fuera de https`);
    }
    const entrada = Readable.fromWeb(d.body);
    entrada.on('data', armar);
    await pipeline(entrada, createWriteStream(destino), { signal: ac.signal });
  } catch (e) {
    if (ac.signal.aborted) {
      throw new FalloCopia('release', `${nombre}: la descarga se quedó sin datos durante ${inactividadMs} ms`);
    }
    throw e;
  } finally {
    clearTimeout(t);
  }
}
