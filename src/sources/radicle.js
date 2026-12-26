import fs from 'node:fs/promises';
import path from 'node:path';
import { FalloCopia } from '../errores.js';
import { descargar, espejar, huellaDe, nombreSeguro, refs, verificarBundle } from './comun.js';
import { cumpleCid, elegirRelease } from './releases-radicle.js';

const NO_EXISTE = [404, 410, 451];
const CAUSAS = { sin_https: 'sin dirección https', huella: 'la huella no coincide', descarga: 'fallo al descargar' };

// Se deja sitio para el prefijo de repetidos dentro de los 255 del sistema de ficheros.
const nombreAdjunto = (nombre) => nombreSeguro(nombre).slice(-200);

const detalleOmitidos = (omitidos) =>
  `No se guardaron ${omitidos.length} ficheros: ${omitidos.map((o) => `${o.nombre} (${CAUSAS[o.causa]})`).join(', ')}`;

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

  // null si el recurso no existe (404).
  async function consultar(url, que) {
    const r = await fetch(url, { headers: cabeceras, signal: AbortSignal.timeout(30_000) });
    if (r.ok) return r.json();
    await r.body?.cancel().catch(() => {});
    if (r.status === 404) return null;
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

  // Los omitidos que anotó el release.json guardado, o null si no hay uno legible.
  async function omitidosGuardados(fuente, almacen) {
    const json = await almacen.leer(fuente, 'release', 'release.json');
    try {
      const { omitidos } = JSON.parse(json);
      return Array.isArray(omitidos) ? omitidos : null;
    } catch {
      return null;
    }
  }

  // Devuelve { omitidos, guardado }, con guardado = { id, tag, fecha } si se ha
  // escrito el release; null si no hay ninguno. Sin releases no se borra nada.
  async function copiarRelease(fuente, { almacen, dirTrabajo }) {
    const base = `${urlApi(fuente.seed)}/repos/rad:${fuente.repo}`;
    const releases = await consultar(`${base}/releases`, 'los releases');
    if (releases === null) return null;
    if (!Array.isArray(releases)) throw new FalloCopia('release', 'La lista de releases del seed no es válida');
    const delegados = (await consultar(base, 'el repositorio'))?.delegates;
    if (!Array.isArray(delegados)) throw new FalloCopia('release', 'El seed no dice quién es responsable del repositorio');
    const rel = elegirRelease(releases, delegados.map((d) => d?.id));
    if (!rel) return null;
    if (rel.firma === fuente.release_id) {
      const omitidos = await omitidosGuardados(fuente, almacen);
      if (omitidos) return { omitidos };
    }

    const dir = path.join(dirTrabajo, 'release');
    await fs.rm(dir, { recursive: true, force: true });
    await fs.mkdir(dir, { recursive: true });
    const adjuntos = [];
    const omitidos = [];
    const usados = new Set(['release.json']);
    for (const a of rel.artefactos) {
      const nombre = nombreAdjunto(a.nombre);
      let nombreFinal = nombre;
      for (let i = 2; usados.has(nombreFinal.toLowerCase()); i++) nombreFinal = `${i}-${nombre}`;
      const destino = path.join(dir, nombreFinal);
      const causa = await bajar(a, destino, nombreFinal);
      if (causa) {
        omitidos.push({ nombre, causa });
        continue;
      }
      usados.add(nombreFinal.toLowerCase());
      adjuntos.push({ nombre: nombreFinal, bytes: (await fs.stat(destino)).size, cid: a.cid });
    }
    if (adjuntos.length === 0) throw new FalloCopia('release', detalleOmitidos(omitidos));

    const meta = {
      id: rel.id, firma: rel.firma, tag: rel.tag, titulo: rel.titulo, publicado: rel.fecha, adjuntos, omitidos,
    };
    await fs.writeFile(path.join(dir, 'release.json'), JSON.stringify(meta, null, 2));
    await almacen.reemplazarDir(dir, fuente, 'release');
    await fs.rm(dir, { recursive: true, force: true });
    // Con un fallo de descarga no se da por copiado: se reintenta la próxima vez.
    const id = omitidos.some((o) => o.causa === 'descarga') ? null : rel.firma;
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
      if (rel?.omitidos.length > 0) avisos.push({ motivo: 'release', detalle: detalleOmitidos(rel.omitidos) });
    } catch (e) {
      await fs.rm(path.join(dirTrabajo, 'release'), { recursive: true, force: true });
      avisos.push({ motivo: 'release', detalle: e.detalle ?? e.message });
    }
    return { cambios, avisos, parche };
  }

  return { comprobar, copiar };
}
