import fs from 'node:fs/promises';
import path from 'node:path';
import { FalloCopia } from '../errores.js';
import { recortar } from '../motivos.js';
import { descargar, espejar, huellaDe, nombreSeguro, refs, verificarBundle } from './comun.js';
import { cumpleCid, elegirRelease } from './releases-radicle.js';

const NO_EXISTE = [404, 410, 451];
const CAUSAS = { sin_https: 'sin dirección https', huella: 'la huella no coincide', descarga: 'fallo al descargar' };

const lista = (v) => (Array.isArray(v) ? v : []);

// Se deja sitio para el prefijo de repetidos dentro de los 255 del sistema de ficheros.
const nombreAdjunto = (nombre) => nombreSeguro(nombre).slice(-200);

function detalleOmitidos(omitidos) {
  const primeros = omitidos.slice(0, 5).map((o) => `${recortar(o.nombre, 60)} (${CAUSAS[o.causa]})`).join(', ');
  const resto = omitidos.length > 5 ? ` y ${omitidos.length - 5} más` : '';
  return `No se guardaron ${omitidos.length} ficheros: ${primeros}${resto}`;
}

// Lo que se ve de un release guardado, sin depender del orden en que lo liste el seed.
const resumen = (m) => JSON.stringify([
  m.id, m.tag, m.titulo, m.publicado,
  lista(m.adjuntos).map((a) => `${a?.nombre} ${a?.bytes} ${a?.cid}`).sort(),
  lista(m.omitidos).map((o) => `${o?.nombre} ${o?.causa}`).sort(),
]);

export function crearRadicle({
  fetch = globalThis.fetch,
  urlApi = (seed) => `https://${seed}/api/v1`,
  urlRepo = (seed, rid) => `https://${seed}/${rid}.git`,
  verificar = verificarBundle,
  inactividadMs = 120_000,
} = {}) {
  const cabeceras = { 'User-Agent': 'resguard', Accept: 'application/json' };

  async function comprobar(fuente) {
    let fallosApi = null;
    let nombre;
    try {
      const r = await fetch(`${urlApi(fuente.seed)}/repos/rad:${fuente.repo}`, {
        headers: cabeceras,
        signal: AbortSignal.timeout(30_000),
      });
      const { status, ok } = r;
      if (ok) {
        const info = await r.json();
        nombre = info?.payloads?.['xyz.radicle.project']?.data?.name;
      } else {
        await r.body?.cancel().catch(() => {});
        if (NO_EXISTE.includes(status)) {
          return { ok: false, motivo: 'no_encontrado', detalle: `El seed responde HTTP ${status}` };
        }
        fallosApi = `HTTP ${status}`;
      }
    } catch (e) {
      fallosApi = e.message;
    }
    // Un fallo de la API que no sea «no existe» no decide nada: manda lo que diga git.
    let lineas;
    try {
      lineas = await refs(urlRepo(fuente.seed, fuente.repo));
    } catch (e) {
      const detalle = [fallosApi && `API: ${fallosApi}`, e.message].filter(Boolean).join(' · ');
      return { ok: false, motivo: 'red', detalle };
    }
    if (lineas.length === 0) return { ok: false, motivo: 'vacio', detalle: 'El repositorio no tiene ramas ni etiquetas' };
    return { ok: true, huella: huellaDe(lineas), ...(typeof nombre === 'string' ? { nombre } : {}) };
  }

  // undefined si el recurso no existe (404).
  async function consultar(url, que) {
    const r = await fetch(url, { headers: cabeceras, signal: AbortSignal.timeout(30_000) });
    if (r.ok) return r.json();
    await r.body?.cancel().catch(() => {});
    if (r.status === 404) return undefined;
    throw new FalloCopia('release', `HTTP ${r.status} al consultar ${que}`);
  }

  // Prueba las direcciones en orden hasta una que descargue y cumpla el CID.
  // Devuelve null si el fichero ha quedado en destino, o la causa de la omisión.
  async function bajar({ cid, urls }, destino, nombre) {
    let causa = urls.length === 0 ? 'sin_https' : 'huella';
    for (const url of urls) {
      try {
        await descargar({ fetch, url, destino, nombre, inactividadMs, soloHttps: true });
        if (await cumpleCid(destino, cid)) return null;
      } catch {
        causa = 'descarga';
      }
      await fs.rm(destino, { force: true });
    }
    return causa;
  }

  // El release.json guardado, o null si no hay uno legible.
  async function metaGuardada(fuente, almacen) {
    const json = await almacen.leer(fuente, 'release', 'release.json');
    try {
      return JSON.parse(json);
    } catch {
      return null;
    }
  }

  // Los ficheros del release.json que siguen en la copia local y cumplen su CID.
  // Cualquier fallo de lectura que no sea «no está» aborta: no se puede dar por perdido.
  async function recuperables(adjuntos, dir, retirados) {
    const sanos = [];
    const vistos = new Set(['release.json']);
    for (const a of lista(adjuntos)) {
      const { nombre, cid } = a ?? {};
      if (typeof nombre !== 'string' || nombreSeguro(nombre) !== nombre) continue;
      if (vistos.has(nombre.toLowerCase()) || retirados.has(cid)) continue;
      try {
        if (!(await cumpleCid(path.join(dir, nombre), cid))) continue;
      } catch (e) {
        if (e.code === 'ENOENT') continue;
        throw e;
      }
      vistos.add(nombre.toLowerCase());
      sanos.push({ nombre, cid });
    }
    return sanos;
  }

  // Devuelve { omitidos, guardado }, con guardado = { id, tag, fecha } si se ha
  // escrito el release, o { omitidos, aviso } si se rechaza el del seed; null si
  // no hay ninguno. Sin releases no se borra nada.
  async function copiarRelease(fuente, { almacen, dirTrabajo }) {
    const base = `${urlApi(fuente.seed)}/repos/rad:${fuente.repo}`;
    const releases = await consultar(`${base}/releases`, 'los releases');
    if (releases === undefined) return null;
    if (!Array.isArray(releases)) throw new FalloCopia('release', 'La lista de releases del seed no es válida');
    const delegados = (await consultar(base, 'el repositorio'))?.delegates;
    if (!Array.isArray(delegados)) throw new FalloCopia('release', 'El seed no dice quién es responsable del repositorio');
    const rel = elegirRelease(releases, delegados.map((d) => d?.id));
    if (!rel) return null;
    // Un cid que otro artefacto sin retirar sigue publicando no está retirado.
    const publicados = new Set(rel.artefactos.map((a) => a.cid));
    const retirados = new Set(rel.retirados.filter((c) => !publicados.has(c)));
    const anterior = await metaGuardada(fuente, almacen);
    // Un release más antiguo nunca sustituye al guardado, aunque el seed ya no liste este.
    if (anterior && anterior.id !== rel.id && new Date(rel.fecha) < new Date(anterior.publicado)) {
      const [nuevo, guardado] = [rel.tag || rel.id, anterior.tag || anterior.id].map((t) => recortar(String(t), 60));
      const aviso = 'El seed ofrece como último un release anterior al guardado '
        + `(${nuevo}, frente a ${guardado}); se conserva el guardado`;
      return { omitidos: [], aviso };
    }
    if (rel.firma === fuente.release_id && Array.isArray(anterior?.omitidos)
      && !lista(anterior.adjuntos).some((a) => retirados.has(a?.cid))) {
      return { omitidos: anterior.omitidos };
    }

    const dir = path.join(dirTrabajo, 'release');
    const dirAnterior = path.join(dirTrabajo, 'release-anterior');
    await fs.mkdir(dir, { recursive: true });
    // Del mismo release no se pierde lo ya guardado, aunque el seed deje de listarlo o de servirlo.
    let previos = [];
    if (anterior?.id === rel.id && await almacen.traerDir(fuente, 'release', dirAnterior)) {
      previos = await recuperables(anterior.adjuntos, dirAnterior, retirados);
    }
    const adjuntos = [];
    const omitidos = [];
    let descargados = 0;
    // Los nombres de lo recuperado quedan reservados antes de descargar nada.
    const usados = new Set(['release.json', ...previos.map((p) => p.nombre.toLowerCase())]);
    const conservar = async ({ nombre, cid }) => {
      const destino = path.join(dir, nombre);
      await fs.rename(path.join(dirAnterior, nombre), destino);
      adjuntos.push({ nombre, bytes: (await fs.stat(destino)).size, cid });
    };
    for (const a of rel.artefactos) {
      const nombre = nombreAdjunto(a.nombre);
      let i = previos.findIndex((p) => p.cid === a.cid && p.nombre === nombre);
      if (i < 0) i = previos.findIndex((p) => p.cid === a.cid);
      if (i >= 0) {
        await conservar(...previos.splice(i, 1));
        continue;
      }
      let nombreFinal = nombre;
      for (let n = 2; usados.has(nombreFinal.toLowerCase()); n++) nombreFinal = `${n}-${nombre}`;
      const destino = path.join(dir, nombreFinal);
      const causa = await bajar(a, destino, nombreFinal);
      if (causa) {
        omitidos.push({ nombre, causa });
        continue;
      }
      descargados++;
      usados.add(nombreFinal.toLowerCase());
      adjuntos.push({ nombre: nombreFinal, bytes: (await fs.stat(destino)).size, cid: a.cid });
    }
    for (const p of previos) await conservar(p);
    if (adjuntos.length === 0) throw new FalloCopia('release', detalleOmitidos(omitidos));

    const meta = {
      id: rel.id, firma: rel.firma, tag: rel.tag, titulo: rel.titulo, publicado: rel.fecha, adjuntos, omitidos,
    };
    // Con un fallo de descarga no se da por copiado: se reintenta la próxima vez.
    const id = omitidos.some((o) => o.causa === 'descarga') ? null : rel.firma;
    // Si el reintento deja lo mismo que ya está guardado y anotado, no se toca la carpeta.
    if (id === null && descargados === 0 && anterior && fuente.release_tag === rel.tag
      && resumen(anterior) === resumen(meta)) {
      return { omitidos };
    }
    await fs.writeFile(path.join(dir, 'release.json'), JSON.stringify(meta, null, 2));
    await almacen.reemplazarDir(dir, fuente, 'release');
    return { omitidos, guardado: { id, tag: rel.tag, fecha: rel.fecha } };
  }

  // Solo ramas y etiquetas oficiales: refs/namespaces/* (colaboradores) queda fuera.
  async function copiar(fuente, { almacen, dirTrabajo, marca, huella }) {
    const avisos = [];
    const codigo = await espejar({
      fuente, almacen, dirTrabajo, nombre: 'mirror.git', tipo: 'code',
      url: urlRepo(fuente.seed, fuente.repo), huella, huellaAnterior: fuente.huella_refs, marca, verificar,
    });
    if (codigo.dañado) {
      avisos.push({ motivo: 'espejo_dañado', detalle: 'El espejo guardado no superó la verificación y se ha vuelto a clonar' });
    }
    const parche = { huella_refs: huella };
    let cambios = codigo.cambios;
    try {
      const rel = await copiarRelease(fuente, { almacen, dirTrabajo });
      if (rel?.guardado) {
        cambios = true;
        parche.release_id = rel.guardado.id;
        parche.release_tag = rel.guardado.tag;
        parche.release_fecha = rel.guardado.fecha;
      }
      if (rel?.aviso) avisos.push({ motivo: 'release', detalle: rel.aviso });
      if (rel?.omitidos.length > 0) avisos.push({ motivo: 'release', detalle: detalleOmitidos(rel.omitidos) });
    } catch (e) {
      avisos.push({ motivo: 'release', detalle: e.detalle ?? e.message });
    } finally {
      for (const d of ['release', 'release-anterior']) await fs.rm(path.join(dirTrabajo, d), { recursive: true, force: true });
    }
    return { cambios, avisos, parche };
  }

  return { comprobar, copiar };
}
