import { ErrorHttp } from './errores.js';

const NO_ESTA = 'Ese fichero ya no está guardado';

// Cualquier fallo al leer el destino (sin marca, unidad caída a medias) es un 503.
async function delDestino(promesa) {
  try {
    return await promesa;
  } catch (e) {
    if (e.motivo !== 'almacen' && !e.syscall) throw e;
    throw new ErrorHttp(503, `No se puede leer la carpeta de destino: ${e.detalle ?? e.message}`);
  }
}

// Siempre como descarga: un adjunto HTML no debe abrirse en el origen de la web.
// Las cabeceras van en las opciones para que solo se pongan si el fichero se envía.
function enviar(res, next, ruta, nombre) {
  const headers = { 'Content-Type': 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' };
  res.download(ruta, nombre, { dotfiles: 'allow', headers }, (e) => {
    if (!e) return;
    // Con la respuesta ya empezada o el navegador ido no queda nada que contestar.
    if (res.headersSent) return res.destroy();
    if (e.code === 'ECONNABORTED') return;
    // Borrado entre que se listó y se abrió.
    if (e.status === 404) return next(new ErrorHttp(404, NO_ESTA));
    if (e.status < 500) return res.status(e.status).set(e.headers ?? {}).end();
    next(new ErrorHttp(503, `No se puede leer la carpeta de destino: ${e.message}`));
  });
}

// Rutas de solo lectura sobre lo guardado.
export function montarDescargas(app, { store, almacen, vista, fuenteDe }) {
  const ruta = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  async function release(f) {
    const ficheros = await almacen.ficherosRelease(f);
    const meta = await almacen.metaRelease(f);
    if (!meta && ficheros.length === 0) return null;
    return {
      tag: meta?.tag ?? '',
      titulo: meta?.titulo ?? meta?.nombre ?? '',
      publicado: meta?.publicado ?? null,
      notas: meta?.notas ?? '',
      ficheros,
      omitidos: meta?.omitidos ?? [],
    };
  }

  app.get('/api/fuentes/:id/detalle', ruta(async (req, res) => {
    const f = fuenteDe(req);
    const guardado = await delDestino(release(f));
    const instantaneas = (await delDestino(almacen.instantaneas(f)))
      .map(({ nombre, tipo, fecha, bytes }) => ({ nombre, tipo, fecha, bytes }))
      .reverse();
    res.json({ fuente: vista(f), release: guardado, instantaneas, ejecuciones: store.ejecuciones(f.id) });
  }));

  app.get('/api/fuentes/:id/release/ficheros/:nombre', ruta(async (req, res, next) => {
    const f = fuenteDe(req);
    const fichero = await delDestino(almacen.rutaRelease(f, req.params.nombre));
    if (!fichero) throw new ErrorHttp(404, NO_ESTA);
    enviar(res, next, fichero, req.params.nombre);
  }));

  app.get('/api/fuentes/:id/instantaneas/:nombre', ruta(async (req, res, next) => {
    const f = fuenteDe(req);
    const fichero = await delDestino(almacen.rutaInstantanea(f, req.params.nombre));
    if (!fichero) throw new ErrorHttp(404, NO_ESTA);
    // En Radicle «repo» es el identificador; el nombre legible está en «owner».
    const base = f.tipo === 'radicle' ? f.owner : f.repo;
    enviar(res, next, fichero, `${base}-${req.params.nombre}`);
  }));

  app.get('/api/fuentes/:id/release/descargar', ruta(async (req, res) => {
    const f = fuenteDe(req);
    const ficheros = await delDestino(almacen.ficherosRelease(f));
    res.redirect(302, ficheros.length === 1
      ? `/api/fuentes/${f.id}/release/ficheros/${encodeURIComponent(ficheros[0].nombre)}`
      : `/repo.html?id=${f.id}#release`);
  }));
}
