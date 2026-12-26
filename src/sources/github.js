import fs from 'node:fs/promises';
import path from 'node:path';
import { FalloCopia } from '../errores.js';
import { descargar, espejar, huellaDe, nombreSeguro, refs, verificarBundle } from './comun.js';

export { nombreSeguro };

const NO_EXISTE = [404, 410, 451];

export function crearGithub({
  fetch = globalThis.fetch,
  api = 'https://api.github.com',
  urlRepo = (owner, repo) => `https://github.com/${owner}/${repo}.git`,
  urlWiki = (owner, repo) => `https://github.com/${owner}/${repo}.wiki.git`,
  verificar = verificarBundle,
  inactividadMs = 120_000,
} = {}) {
  const cabeceras = { 'User-Agent': 'resguard', Accept: 'application/vnd.github+json' };

  async function comprobar(fuente) {
    let fallosApi = null;
    try {
      const r = await fetch(`${api}/repos/${fuente.owner}/${fuente.repo}`, {
        headers: cabeceras,
        signal: AbortSignal.timeout(30_000),
      });
      const { status, ok } = r;
      await r.body?.cancel().catch(() => {});
      if (NO_EXISTE.includes(status)) {
        return { ok: false, motivo: 'no_encontrado', detalle: `GitHub responde HTTP ${status}` };
      }
      if (!ok) fallosApi = `HTTP ${status}`;
    } catch (e) {
      fallosApi = e.message;
    }
    // Un fallo de la API que no sea «no existe» (límite de peticiones, 5xx, sin red)
    // no decide nada: manda lo que diga git.
    let lineas;
    try {
      lineas = await refs(urlRepo(fuente.owner, fuente.repo));
    } catch (e) {
      const detalle = [fallosApi && `API: ${fallosApi}`, e.message].filter(Boolean).join(' · ');
      return { ok: false, motivo: 'red', detalle };
    }
    if (lineas.length === 0) return { ok: false, motivo: 'vacio', detalle: 'El repositorio no tiene ramas ni etiquetas' };
    return { ok: true, huella: huellaDe(lineas) };
  }

  // Que no haya wiki es lo normal: se omite sin avisar.
  async function copiarWiki(fuente, { almacen, dirTrabajo, marca }) {
    const url = urlWiki(fuente.owner, fuente.repo);
    let lineas;
    try {
      lineas = await refs(url);
    } catch {
      return null;
    }
    if (lineas.length === 0) return null;
    const huella = huellaDe(lineas);
    const r = await espejar({
      fuente, almacen, dirTrabajo, nombre: 'wiki.git', tipo: 'wiki', url,
      huella, huellaAnterior: fuente.huella_wiki, marca, verificar,
    });
    return { cambios: r.cambios, huella };
  }

  // Devuelve { id, tag, fecha } si ha descargado el release; { fecha } si es el
  // mismo de antes pero aún no se sabía su fecha; null si no hay nada que hacer.
  // Un repo sin releases (404) no borra el que ya esté guardado.
  async function copiarRelease(fuente, { almacen, dirTrabajo }) {
    const r = await fetch(`${api}/repos/${fuente.owner}/${fuente.repo}/releases/latest`, {
      headers: cabeceras,
      signal: AbortSignal.timeout(30_000),
    });
    if (r.status === 404) {
      await r.body?.cancel();
      return null;
    }
    if (!r.ok) {
      await r.body?.cancel();
      throw new FalloCopia('release', `HTTP ${r.status} al consultar el último release`);
    }
    const rel = await r.json();
    // Aunque sea el mismo release, si ya no está en el destino (carpeta nueva,
    // o alguien lo borró) hay que volver a guardarlo.
    if (String(rel.id) === String(fuente.release_id) && await almacen.existe(fuente, 'release', 'release.json')) {
      return fuente.release_fecha ? null : { fecha: rel.published_at ?? null };
    }

    const dir = path.join(dirTrabajo, 'release');
    await fs.rm(dir, { recursive: true, force: true });
    await fs.mkdir(dir, { recursive: true });
    const adjuntos = [];
    const usados = new Set(['release.json']);
    for (const a of rel.assets ?? []) {
      const nombre = nombreSeguro(a.name);
      // Sin tope de tiempo total (puede pesar gigas), pero sí de inactividad.
      let nombreFinal = nombre;
      for (let i = 2; usados.has(nombreFinal.toLowerCase()); i++) nombreFinal = `${i}-${nombre}`;
      usados.add(nombreFinal.toLowerCase());
      const destino = path.join(dir, nombreFinal);
      await descargar({ fetch, url: a.browser_download_url, destino, nombre: nombreFinal, inactividadMs });
      const { size } = await fs.stat(destino);
      if (typeof a.size === 'number' && size !== a.size) {
        throw new FalloCopia('release', `${nombreFinal}: ${size} bytes descargados, se esperaban ${a.size}`);
      }
      adjuntos.push({ nombre: nombreFinal, bytes: size });
    }
    const meta = {
      id: rel.id, tag: rel.tag_name ?? '', nombre: rel.name ?? '', publicado: rel.published_at ?? null,
      url: rel.html_url ?? '', notas: rel.body ?? '', adjuntos,
    };
    await fs.writeFile(path.join(dir, 'release.json'), JSON.stringify(meta, null, 2));
    await almacen.reemplazarDir(dir, fuente, 'release');
    await fs.rm(dir, { recursive: true, force: true });
    return { id: String(rel.id), tag: meta.tag, fecha: meta.publicado };
  }

  async function copiar(fuente, { almacen, dirTrabajo, marca, huella }) {
    const avisos = [];
    const codigo = await espejar({
      fuente, almacen, dirTrabajo, nombre: 'mirror.git', tipo: 'code',
      url: urlRepo(fuente.owner, fuente.repo), huella, huellaAnterior: fuente.huella_refs, marca, verificar,
    });
    const parche = { huella_refs: huella };
    let cambios = codigo.cambios;
    if (codigo.dañado) {
      avisos.push({ motivo: 'espejo_dañado', detalle: 'El espejo guardado no superó la verificación y se ha vuelto a clonar' });
    }
    try {
      const w = await copiarWiki(fuente, { almacen, dirTrabajo, marca });
      if (w) {
        cambios = cambios || w.cambios;
        parche.huella_wiki = w.huella;
      }
    } catch (e) {
      avisos.push({ motivo: 'wiki', detalle: e.detalle ?? e.message });
    }
    try {
      const rel = await copiarRelease(fuente, { almacen, dirTrabajo });
      if (rel?.id) {
        cambios = true;
        parche.release_id = rel.id;
        parche.release_tag = rel.tag;
      }
      if (rel) parche.release_fecha = rel.fecha;
    } catch (e) {
      await fs.rm(path.join(dirTrabajo, 'release'), { recursive: true, force: true });
      avisos.push({ motivo: 'release', detalle: e.detalle ?? e.message });
    }
    return { cambios, avisos, parche };
  }

  return { comprobar, copiar };
}
