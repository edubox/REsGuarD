import { espejar, huellaDe, refs, verificarBundle } from './comun.js';

const NO_EXISTE = [404, 410, 451];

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
    return { cambios: codigo.cambios, avisos, parche: { huella_refs: huella } };
  }

  return { comprobar, copiar };
}
