import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import yazl from 'yazl';
import { ErrorHttp } from './errores.js';
import { git } from './git.js';
import { describirMotivo } from './motivos.js';

const NO_ESTA = 'Ese fichero ya no está guardado';
const SIN_DESTINO = 'No se puede leer la carpeta de destino';

// Cualquier fallo al leer el destino (sin marca, unidad caída a medias) es un 503.
async function delDestino(promesa) {
  try {
    return await promesa;
  } catch (e) {
    if (e.motivo !== 'almacen' && !e.syscall) throw e;
    throw new ErrorHttp(503, `${SIN_DESTINO}: ${e.detalle ?? e.message}`);
  }
}

// Lo que send pone antes de abrir el fichero y no debe acompañar a un error.
const DE_DESCARGA = ['Content-Disposition', 'Content-Type', 'ETag', 'Last-Modified', 'Cache-Control', 'Accept-Ranges'];

// Un cliente en pausa dejaría abierto para siempre un fichero del destino (o el
// turno del zip): pasado el plazo sin actividad se corta.
const cortarSiSePara = (res, inactividad) => res.setTimeout(inactividad, () => res.destroy());

// Siempre como descarga: un adjunto HTML no debe abrirse en el origen de la web.
// Las cabeceras van en las opciones para que solo se pongan si el fichero se envía.
function enviar(res, next, ruta, nombre, inactividad) {
  cortarSiSePara(res, inactividad);
  const headers = { 'Content-Type': 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' };
  res.download(ruta, nombre, { dotfiles: 'allow', headers }, (e) => {
    if (!e) return;
    // Con la respuesta ya empezada o el navegador ido no queda nada que contestar.
    if (res.headersSent) return res.destroy();
    if (e.code === 'ECONNABORTED') return;
    if (e.status < 500 && e.status !== 404) return res.status(e.status).set(e.headers ?? {}).end();
    for (const cabecera of DE_DESCARGA) res.removeHeader(cabecera);
    // 404: borrado entre que se listó y se abrió.
    next(e.status === 404 ? new ErrorHttp(404, NO_ESTA) : new ErrorHttp(503, `${SIN_DESTINO}: ${e.message}`));
  });
}

// En Radicle «repo» es el identificador; el nombre legible está en «owner».
const baseDe = (f) => (f.tipo === 'radicle' ? f.owner : f.repo);

function cabecerasZip(res, nombre) {
  res.attachment(nombre);
  res.set('X-Content-Type-Options', 'nosniff');
}

// yazl trata «\» como separador y «c:» como unidad, y rechaza la entrada entera.
const entradaZip = (nombre) => nombre.replace(/\\/g, '_').replace(/^([a-zA-Z]):/, '$1_');

const igual = (a, b) => a.size === b.size && a.mtimeMs === b.mtimeMs && a.ino === b.ino;

// Sin recomprimir y según sale. Cada fichero se abre cuando le toca y debe seguir
// siendo el que había al empezar: una copia nueva del release a media descarga
// mezclaría dos versiones. Ante cualquier fallo se corta la conexión.
function enviarZip(res, ficheros, inactividad) {
  cortarSiSePara(res, inactividad);
  const zip = new yazl.ZipFile();
  let actual;
  const fallar = (e) => {
    if (res.destroyed) return;
    console.error(`No se pudo generar el zip del release: ${e.message}`);
    res.destroy();
  };
  zip.on('error', fallar);
  res.once('close', () => {
    actual?.destroy();
    zip.outputStream.destroy();
  });
  zip.outputStream.pipe(res);
  for (const { nombre, ruta, antes } of ficheros) {
    const abrir = async () => {
      const fichero = await fs.open(ruta);
      if (res.destroyed || !igual(antes, await fichero.stat())) {
        await fichero.close();
        throw new Error(`${nombre} ha cambiado durante la descarga`);
      }
      return fichero.createReadStream();
    };
    zip.addReadStreamLazy(entradaZip(nombre), { compress: false, size: antes.size, mtime: antes.mtime }, (listo) => {
      abrir().then((flujo) => {
        actual = flujo;
        flujo.on('error', fallar);
        if (res.destroyed) return flujo.destroy();
        listo(null, flujo);
      }).catch(fallar);
    });
  }
  zip.end();
}

// Un proceso git en su propio grupo, para que al cortar mueran también sus hijos.
// El entorno deja fuera la configuración de la máquina: el repo es ajeno y no
// debe activar filtros ni ganchos. No se resuelve hasta que el proceso ha salido.
function lanzarGit(args, senal, alSalida) {
  return new Promise((resolve, reject) => {
    if (senal.aborted) return reject(new Error('cortado'));
    const hijo = spawn('git', args, {
      detached: true,
      stdio: ['ignore', alSalida ? 'pipe' : 'ignore', 'pipe'],
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ATTR_NOSYSTEM: '1', LC_ALL: 'C',
      },
    });
    let errores = '';
    const matar = () => {
      try {
        process.kill(-hijo.pid, 'SIGKILL');
      } catch {
        // ya había salido
      }
      // Si git salió con la salida frenada por el cliente, «close» no llega hasta
      // que alguien la lea o se cierre.
      hijo.stdout?.destroy();
    };
    senal.addEventListener('abort', matar, { once: true });
    hijo.stderr.on('data', (d) => { errores = (errores + d).slice(-2000); });
    alSalida?.(hijo.stdout);
    hijo.on('error', reject);
    hijo.on('close', (codigo, muerte) => {
      senal.removeEventListener('abort', matar);
      if (codigo === 0) resolve();
      else reject(new Error(`git ${args.join(' ')}: ${errores.trim() || muerte || codigo}`));
    });
  });
}

// HEAD o, si no resuelve, main, master o la primera rama.
async function ramaPrincipal(repo) {
  const ramas = (await git([`--git-dir=${repo}`, 'for-each-ref', '--format=%(refname)', 'refs/heads'])).split('\n').filter(Boolean);
  for (const ref of ['HEAD', 'refs/heads/main', 'refs/heads/master']) {
    try {
      await git([`--git-dir=${repo}`, 'rev-parse', '-q', '--verify', `${ref}^{commit}`]);
      return ref;
    } catch {
      // no resuelve: se prueba la siguiente
    }
  }
  if (!ramas.length) throw new Error('La instantánea no tiene ninguna rama');
  return ramas[0];
}

// Zip de una instantánea: se clona en el disco local y «git archive» escribe en
// la respuesta. Solo termina la respuesta si git sale bien.
async function archivar({ bundle, repo, raiz, nombre, res, senal, inactividad }) {
  await lanzarGit(['-c', 'init.defaultBranch=main', 'clone', '-q', '--bare', bundle, repo], senal);
  await fs.mkdir(path.join(repo, 'info'), { recursive: true });
  // Manda sobre el .gitattributes del repo: el zip lleva todos los ficheros tal cual.
  await fs.writeFile(path.join(repo, 'info', 'attributes'), '* -export-ignore -export-subst -text -ident !working-tree-encoding\n');
  const ref = await ramaPrincipal(repo);
  await lanzarGit([`--git-dir=${repo}`, 'archive', '--format=zip', `--prefix=${raiz}/`, ref], senal, (salida) => {
    salida.once('data', (primero) => {
      cabecerasZip(res, nombre);
      // Desde el primer byte: mientras se clona no hay actividad y no es culpa del cliente.
      cortarSiSePara(res, inactividad);
      res.write(primero);
      salida.pipe(res, { end: false });
    });
  });
}

// Uno detrás de otro: cada turno espera al anterior, acabe como acabe.
function crearCola() {
  let ultimo = Promise.resolve();
  return (tarea) => {
    const turno = ultimo.then(tarea);
    ultimo = turno.catch(() => {});
    return turno;
  };
}

// Rutas de solo lectura sobre lo guardado.
export function montarDescargas(app, { store, almacen, datos, vista, fuenteDe, inactividad = 5 * 60 * 1000 }) {
  const enTurno = crearCola();
  const ruta = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  // Con la unidad desmontada a medias, lo que se lee es el disco de debajo: un
  // «no hay nada» no vale y es un 503.
  async function exigirDestino() {
    if (!(await almacen.hayMarca())) throw new ErrorHttp(503, `${SIN_DESTINO}: la unidad ha dejado de estar disponible`);
  }

  async function noEsta() {
    await exigirDestino();
    return new ErrorHttp(404, NO_ESTA);
  }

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
    await exigirDestino();
    const ejecuciones = store.ejecuciones(f.id).map((e) => ({ ...e, motivo_texto: describirMotivo(e.motivo, f.tipo) }));
    res.json({ fuente: vista(f), release: guardado, instantaneas, ejecuciones });
  }));

  app.get('/api/fuentes/:id/release/ficheros/:nombre', ruta(async (req, res, next) => {
    const f = fuenteDe(req);
    const fichero = await delDestino(almacen.rutaRelease(f, req.params.nombre));
    if (!fichero) throw await noEsta();
    enviar(res, next, fichero, req.params.nombre, inactividad);
  }));

  app.get('/api/fuentes/:id/instantaneas/:nombre', ruta(async (req, res, next) => {
    const f = fuenteDe(req);
    const fichero = await delDestino(almacen.rutaInstantanea(f, req.params.nombre));
    if (!fichero) throw await noEsta();
    enviar(res, next, fichero, `${baseDe(f)}-${req.params.nombre}`, inactividad);
  }));

  app.get('/api/fuentes/:id/release.zip', ruta(async (req, res) => {
    const f = fuenteDe(req);
    const [ficheros, meta] = await delDestino((async () => {
      // Un solo listado: volver a listar por cada fichero sería cuadrático en la unidad de red.
      const lista = await almacen.ficherosRelease(f);
      const dir = path.join(almacen.rutaFuente(f), 'release');
      const conDatos = await Promise.all(lista.map(async ({ nombre }) => {
        const fichero = path.join(dir, nombre);
        const antes = await fs.lstat(fichero).catch((e) => {
          if (e.code === 'ENOENT') return null;
          throw e;
        });
        // Borrado (o cambiado por un enlace) desde que se listó: mejor fallar que dar un zip al que le falta.
        if (!antes?.isFile()) throw await noEsta();
        return { nombre, ruta: fichero, antes };
      }));
      return [conDatos, await almacen.metaRelease(f)];
    })());
    if (!ficheros.length) throw await noEsta();
    const tag = String(meta?.tag ?? '').replace(/[^\p{L}\p{N}._+-]+/gu, '-').replace(/^-+|-+$/g, '');
    cabecerasZip(res, `${baseDe(f)}-${tag || 'release'}.zip`);
    if (req.method === 'HEAD') return res.end();
    enviarZip(res, ficheros, inactividad);
  }));

  app.get('/api/fuentes/:id/instantaneas/:nombre/zip', ruta(async (req, res) => {
    const f = fuenteDe(req);
    const corte = new AbortController();
    res.once('close', () => corte.abort());
    const bundle = await delDestino(almacen.rutaInstantanea(f, req.params.nombre));
    if (!bundle) throw await noEsta();
    const [marca, tipo] = req.params.nombre.split('.');
    const raiz = `${baseDe(f)}-${marca}${tipo === 'wiki' ? '-wiki' : ''}`;
    if (req.method === 'HEAD') {
      cabecerasZip(res, `${raiz}.zip`);
      return res.end();
    }
    await enTurno(async () => {
      // Quien se fue mientras esperaba no llega a clonar.
      if (corte.signal.aborted || res.destroyed) return;
      // Absoluta: git no debe depender de la carpeta desde la que arrancó el servicio.
      const temporales = path.resolve(datos, 'descargas');
      const repo = path.join(temporales, randomUUID());
      try {
        try {
          await fs.mkdir(temporales, { recursive: true });
          await archivar({ bundle, repo, raiz, nombre: `${raiz}.zip`, res, senal: corte.signal, inactividad });
        } finally {
          await fs.rm(repo, { recursive: true, force: true });
        }
        res.end();
      } catch (e) {
        if (corte.signal.aborted) return;
        console.error(`No se pudo generar el zip de ${req.params.nombre}: ${e.message}`);
        if (res.headersSent) return res.destroy();
        throw new ErrorHttp(500, 'No se pudo generar el zip');
      }
    });
  }));

  app.get('/api/fuentes/:id/release/descargar', ruta(async (req, res) => {
    const f = fuenteDe(req);
    // Se llega navegando desde la lista: si el destino falla, la página enseña el error.
    const ficheros = await delDestino(almacen.ficherosRelease(f)).catch((e) => {
      if (!(e instanceof ErrorHttp)) throw e;
      return [];
    });
    res.redirect(302, ficheros.length === 1
      ? `/api/fuentes/${f.id}/release/ficheros/${encodeURIComponent(ficheros[0].nombre)}`
      : `/repo.html?id=${f.id}#release`);
  }));
}
