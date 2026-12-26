import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { abrirStore } from '../src/store.js';
import { crearAlmacen } from '../src/almacen.js';
import { crearApp } from '../src/api.js';
import { crearServicio } from '../src/servicio.js';
import { git } from '../src/git.js';
import { tmp, crearOrigen, commit } from './_ayuda.js';

const AHORA = new Date('2026-10-20T09:00:00Z');
const VIEJA = '2026-10-12T090000Z.code.bundle';
const NUEVA = '2026-10-19T090000Z.code.bundle';
const WIKI = '2026-10-19T090000Z.wiki.bundle';
const GRANDE = 32 * 1024 * 1024; // no cabe en los búferes del socket: la respuesta se queda a medias

async function montar(t, { envolver = (a) => a, ...opciones } = {}) {
  const base = await tmp();
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const store = abrirStore(':memory:');
  const almacen = crearAlmacen({ raiz: () => store.ajuste('almacen_raiz') });
  const destino = path.join(base, 'nas');
  await almacen.preparar(destino);
  store.ponerAjuste('almacen_raiz', destino);
  const planificador = { encolar: () => true, estado: () => ({ enCurso: null, cola: [] }) };
  const datos = path.join(base, 'datos');
  const app = crearApp({
    store, almacen: envolver(almacen), planificador, notificador: {}, tipos: {}, ...opciones,
    publico: path.join(base, 'public'), datos, ahora: () => AHORA,
  });
  const servidor = app.listen(0);
  t.after(() => { servidor.closeAllConnections(); servidor.close(); });
  const url = `http://127.0.0.1:${servidor.address().port}`;

  const pedir = async (ruta, opciones = {}) => {
    const r = await fetch(url + ruta, { signal: AbortSignal.timeout(20000), ...opciones });
    const cuerpo = Buffer.from(await r.arrayBuffer());
    const json = r.headers.get('content-type')?.startsWith('application/json') && cuerpo.length ? JSON.parse(cuerpo) : null;
    return { status: r.status, headers: r.headers, cuerpo, json };
  };
  // Una petición cuyo cuerpo no se lee hasta que se pide: el servidor se queda frenado.
  const abrir = (ruta) => {
    const peticion = http.get(url + ruta);
    peticion.on('error', () => {});
    t.after(() => peticion.destroy());
    const respuesta = new Promise((resolve) => peticion.once('response', resolve));
    return { peticion, respuesta };
  };

  const fuente = store.crearFuente({ tipo: 'github', owner: 'o', repo: 'proyecto', frecuenciaHoras: 24, diasGuardar: 30, ahora: AHORA });
  const raiz = almacen.rutaFuente(fuente);
  const poner = async (relativa, contenido) => {
    const f = path.join(raiz, relativa);
    await fs.mkdir(path.dirname(f), { recursive: true });
    await fs.writeFile(f, contenido);
  };
  const instantanea = async (origen, nombre) => {
    const f = path.join(raiz, 'snapshots', nombre);
    await fs.mkdir(path.dirname(f), { recursive: true });
    await git(['bundle', 'create', '-q', f, '--all'], { cwd: origen.bare });
  };
  const api = `/api/fuentes/${fuente.id}`;
  const temporales = () => (existsSync(path.join(datos, 'descargas')) ? readdirSync(path.join(datos, 'descargas')) : []);
  return { base, destino, datos, fuente, raiz, poner, instantanea, pedir, abrir, api, temporales, store };
}

// Lector mínimo sobre el directorio central.
function leerZip(b) {
  const fin = b.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(fin >= 0, 'zip sin directorio central');
  const total = b.readUInt16LE(fin + 10);
  let p = b.readUInt32LE(fin + 16);
  const entradas = {};
  for (let i = 0; i < total; i++) {
    assert.equal(b.readUInt32LE(p), 0x02014b50);
    const metodo = b.readUInt16LE(p + 10);
    const comprimido = b.readUInt32LE(p + 20);
    const [n, extra, comentario] = [28, 30, 32].map((o) => b.readUInt16LE(p + o));
    const local = b.readUInt32LE(p + 42);
    const nombre = b.toString('utf8', p + 46, p + 46 + n);
    const inicio = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    const datos = b.subarray(inicio, inicio + comprimido);
    const contenido = metodo === 0 ? datos : zlib.inflateRawSync(datos);
    assert.equal(zlib.crc32 ? zlib.crc32(contenido) : b.readUInt32LE(p + 16), b.readUInt32LE(p + 16));
    if (!nombre.endsWith('/')) entradas[nombre] = { metodo, texto: contenido.toString() };
    p += 46 + n + extra + comentario;
  }
  return entradas;
}

const textos = (b) => Object.fromEntries(Object.entries(leerZip(b)).map(([n, e]) => [n, e.texto]));

async function hasta(condicion, que) {
  for (let i = 0; i < 400; i++) {
    if (await condicion()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail(`no llegó a pasar: ${que}`);
}
const pausa = () => new Promise((r) => setTimeout(r, 300));

async function leerTodo(respuesta) {
  const trozos = [];
  for await (const trozo of respuesta) trozos.push(trozo);
  return Buffer.concat(trozos);
}

async function origenCon(m, ficheros, nombre) {
  const origen = await crearOrigen(m.base, nombre);
  for (const [f, c] of Object.entries(ficheros)) await commit(origen, f, c);
  return origen;
}

// Repo cuyo zip no cabe en los búferes: sirve para tener una descarga a medias.
async function instantaneaGrande(m) {
  const origen = await origenCon(m, { grande: randomBytes(GRANDE / 2).toString('hex') }, 'grande');
  await m.instantanea(origen, NUEVA);
  return `${m.api}/instantaneas/${NUEVA}/zip`;
}

function esZip(r, nombre) {
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/zip');
  assert.equal(r.headers.get('content-disposition'), `attachment; filename="${nombre}"`);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
}

test('release.zip: los ficheros exactos, sin comprimir y sin release.json', async (t) => {
  const m = await montar(t);
  await m.poner('release/release.json', JSON.stringify({ tag: 'v2/beta 1"' }));
  await m.poner('release/app.apk', 'contenido del apk'.repeat(100));
  await m.poner('release/.oculto', 'h');
  await m.poner('release/vacio', '');
  const r = await m.pedir(`${m.api}/release.zip`);
  esZip(r, 'proyecto-v2-beta-1.zip');
  assert.deepEqual(leerZip(r.cuerpo), {
    '.oculto': { metodo: 0, texto: 'h' },
    'app.apk': { metodo: 0, texto: 'contenido del apk'.repeat(100) },
    vacio: { metodo: 0, texto: '' },
  });
});

test('release.zip: sin ficheros 404; sin etiqueta y con nombres que un zip no admite', async (t) => {
  const m = await montar(t);
  let r = await m.pedir(`${m.api}/release.zip`);
  assert.equal(r.status, 404);
  await m.poner('release/release.json', '{"tag":"v1"}');
  r = await m.pedir(`${m.api}/release.zip`);
  assert.equal(r.status, 404);
  assert.deepEqual(r.json, { error: 'Ese fichero ya no está guardado' });
  await fs.rm(path.join(m.raiz, 'release', 'release.json'));
  await m.poner('release/a\\..\\b', '1');
  await m.poner('release/c:d', '2');
  r = await m.pedir(`${m.api}/release.zip`);
  esZip(r, 'proyecto-release.zip');
  assert.deepEqual(textos(r.cuerpo), { 'a_.._b': '1', c_d: '2' });
});

test('release.zip: si un fichero cambia a media descarga, se corta', async (t) => {
  const m = await montar(t);
  await m.poner('release/a', Buffer.alloc(GRANDE));
  await m.poner('release/b', 'antes');
  const { respuesta } = m.abrir(`${m.api}/release.zip`);
  const r = await respuesta;
  assert.equal(r.statusCode, 200);
  await m.poner('release/b', 'nuevo');
  await fs.utimes(path.join(m.raiz, 'release', 'b'), new Date(0), new Date(0));
  await assert.rejects(leerTodo(r), /aborted/);
});

test('release.zip: si un fichero desaparece a media descarga, se corta', async (t) => {
  const m = await montar(t);
  await m.poner('release/a', Buffer.alloc(GRANDE));
  await m.poner('release/b', 'b');
  const { respuesta } = m.abrir(`${m.api}/release.zip`);
  const r = await respuesta;
  await fs.rm(path.join(m.raiz, 'release', 'b'));
  await assert.rejects(leerTodo(r), /aborted/);
});

test('release.zip: al abortar no queda ningún fichero abierto', { skip: !existsSync('/proc/self/fd') }, async (t) => {
  const m = await montar(t);
  await m.poner('release/a', Buffer.alloc(GRANDE));
  const abiertos = () => readdirSync('/proc/self/fd').filter((fd) => {
    try { return readlinkSync(`/proc/self/fd/${fd}`).startsWith(m.raiz); } catch { return false; }
  }).length;
  const { peticion, respuesta } = m.abrir(`${m.api}/release.zip`);
  await respuesta;
  await hasta(() => abiertos() === 1, 'fichero abierto');
  peticion.destroy();
  // Con plazo corto: un descriptor olvidado lo acaba cerrando el recolector, más tarde.
  await pausa();
  assert.equal(abiertos(), 0);
});

test('zip de instantánea: lo de la rama principal de cada fecha, bajo una carpeta', async (t) => {
  const m = await montar(t);
  const origen = await origenCon(m, { uno: '1' });
  await m.instantanea(origen, VIEJA);
  await commit(origen, 'dos', '2');
  await m.instantanea(origen, NUEVA);
  await m.instantanea(origen, WIKI);
  let r = await m.pedir(`${m.api}/instantaneas/${NUEVA}/zip`);
  esZip(r, 'proyecto-2026-10-19T090000Z.zip');
  assert.deepEqual(textos(r.cuerpo), { 'proyecto-2026-10-19T090000Z/uno': '1', 'proyecto-2026-10-19T090000Z/dos': '2' });
  r = await m.pedir(`${m.api}/instantaneas/${VIEJA}/zip`);
  assert.deepEqual(textos(r.cuerpo), { 'proyecto-2026-10-12T090000Z/uno': '1' });
  r = await m.pedir(`${m.api}/instantaneas/${WIKI}/zip`);
  esZip(r, 'proyecto-2026-10-19T090000Z-wiki.zip');
  assert.ok(textos(r.cuerpo)['proyecto-2026-10-19T090000Z-wiki/dos']);
  assert.deepEqual(m.temporales(), []);
});

test('sin HEAD: main antes que master, luego master, luego la primera rama', async (t) => {
  const m = await montar(t);
  const origen = await origenCon(m, { f: 'main' });
  await commit(origen, 'f', 'master', 'master');
  await commit(origen, 'f', 'aaa', 'aaa');
  await git(['symbolic-ref', 'HEAD', 'refs/heads/no-existe'], { cwd: origen.bare });
  const sale = async () => {
    await m.instantanea(origen, NUEVA);
    const r = await m.pedir(`${m.api}/instantaneas/${NUEVA}/zip`);
    return textos(r.cuerpo)['proyecto-2026-10-19T090000Z/f'];
  };
  assert.equal(await sale(), 'main');
  await git(['update-ref', '-d', 'refs/heads/main'], { cwd: origen.bare });
  assert.equal(await sale(), 'master');
  await git(['update-ref', '-d', 'refs/heads/master'], { cwd: origen.bare });
  assert.equal(await sale(), 'aaa');
});

test('export-ignore y export-subst del repo no cambian lo que sale, ni los filtros de la máquina', async (t) => {
  const m = await montar(t);
  const origen = await origenCon(m, {
    oculto: 'estoy',
    version: '$Format:%H$',
    '.gitattributes': 'oculto export-ignore\nversion export-subst\n* filter=trampa\n',
  });
  await m.instantanea(origen, NUEVA);
  const config = path.join(m.base, 'gitconfig');
  await fs.writeFile(config, '[filter "trampa"]\n\tsmudge = false\n\trequired = true\n');
  const antes = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = config;
  t.after(() => { if (antes === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = antes; });
  const r = await m.pedir(`${m.api}/instantaneas/${NUEVA}/zip`);
  assert.equal(r.status, 200);
  const salida = textos(r.cuerpo);
  assert.equal(salida['proyecto-2026-10-19T090000Z/oculto'], 'estoy');
  assert.equal(salida['proyecto-2026-10-19T090000Z/version'], '$Format:%H$');
});

test('de uno en uno: quien espera no clona, quien se va no llega a clonar y todo se borra', async (t) => {
  const m = await montar(t);
  const zip = await instantaneaGrande(m);
  const primera = m.abrir(zip);
  assert.equal((await primera.respuesta).statusCode, 200);
  assert.equal(m.temporales().length, 1);
  const segunda = m.abrir(zip);
  const tercera = m.pedir(zip);
  await pausa();
  assert.equal(m.temporales().length, 1, 'solo la primera ha clonado');
  segunda.peticion.destroy();
  await pausa();
  primera.peticion.destroy();
  const r = await tercera;
  assert.equal(r.status, 200);
  assert.ok(leerZip(r.cuerpo));
  await hasta(() => m.temporales().length === 0, 'carpeta borrada');
});

test('dos peticiones a la vez reciben cada una su zip completo', async (t) => {
  const m = await montar(t);
  const origen = await origenCon(m, { uno: '1' });
  await m.instantanea(origen, VIEJA);
  await commit(origen, 'dos', '2');
  await m.instantanea(origen, NUEVA);
  const [a, b] = await Promise.all([VIEJA, NUEVA].map((n) => m.pedir(`${m.api}/instantaneas/${n}/zip`)));
  assert.equal(Object.keys(textos(a.cuerpo)).length, 1);
  assert.equal(Object.keys(textos(b.cuerpo)).length, 2);
});

// Un git falso delante del PATH: se queda parado al clonar, con un hijo, como git de verdad.
async function gitParado(t, m) {
  const bin = path.join(m.base, 'bin');
  await fs.mkdir(bin);
  const pid = path.join(m.base, 'pid');
  await fs.writeFile(path.join(bin, 'git'), `#!/bin/sh\nsleep 60 &\necho $! > '${pid}'\nwait\n`, { mode: 0o755 });
  const antes = process.env.PATH;
  process.env.PATH = `${bin}:${antes}`;
  const reponer = () => { process.env.PATH = antes; };
  t.after(reponer);
  return { pid, reponer };
}

const vivo = (pid) => {
  try {
    return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    return false;
  }
};

test('abortar durante el clon mata a git y a sus hijos y libera el turno', async (t) => {
  const m = await montar(t);
  const origen = await origenCon(m, { uno: '1' });
  await m.instantanea(origen, NUEVA);
  const zip = `${m.api}/instantaneas/${NUEVA}/zip`;
  const falso = await gitParado(t, m);
  const { peticion } = m.abrir(zip);
  await hasta(async () => existsSync(falso.pid) && readFileSync(falso.pid, 'utf8').endsWith('\n'), 'clon en marcha');
  const hijo = Number(readFileSync(falso.pid, 'utf8'));
  falso.reponer();
  peticion.destroy();
  await hasta(() => !vivo(hijo), 'hijo muerto');
  await hasta(() => m.temporales().length === 0, 'carpeta borrada');
  assert.equal((await m.pedir(zip)).status, 200);
});

test('HEAD no clona', async (t) => {
  const m = await montar(t);
  await m.poner(`snapshots/${NUEVA}`, 'no es un bundle');
  const r = await m.pedir(`${m.api}/instantaneas/${NUEVA}/zip`, { method: 'HEAD' });
  esZip(r, 'proyecto-2026-10-19T090000Z.zip');
  assert.deepEqual(m.temporales(), []);
});

test('bundle corrupto: 500 con texto, sin restos, y la siguiente petición responde', async (t) => {
  const m = await montar(t);
  t.mock.method(console, 'error', () => {});
  await m.poner(`snapshots/${VIEJA}`, 'no es un bundle');
  const origen = await origenCon(m, { uno: '1' });
  await m.instantanea(origen, NUEVA);
  const r = await m.pedir(`${m.api}/instantaneas/${VIEJA}/zip`);
  assert.equal(r.status, 500);
  assert.deepEqual(r.json, { error: 'No se pudo generar el zip' });
  assert.equal(r.headers.get('content-disposition'), null);
  assert.deepEqual(m.temporales(), []);
  assert.equal((await m.pedir(`${m.api}/instantaneas/${NUEVA}/zip`)).status, 200);
});

test('si git muere a media respuesta, se corta la conexión', { skip: !existsSync('/proc/self/fd') }, async (t) => {
  const m = await montar(t);
  t.mock.method(console, 'error', () => {});
  const zip = await instantaneaGrande(m);
  const { respuesta } = m.abrir(zip);
  const r = await respuesta;
  const deGit = readdirSync('/proc').filter((p) => /^\d+$/.test(p)).filter((p) => {
    try {
      const orden = readFileSync(`/proc/${p}/cmdline`, 'utf8').split('\0');
      return orden.includes('archive') && orden.some((a) => a.includes(m.datos));
    } catch {
      return false;
    }
  });
  assert.equal(deGit.length, 1);
  process.kill(Number(deGit[0]), 'SIGKILL');
  await assert.rejects(leerTodo(r), /aborted/);
  await hasta(() => m.temporales().length === 0, 'carpeta borrada');
});

test('instantánea que no está: 404; destino sin marca: 503', async (t) => {
  const m = await montar(t);
  await m.poner('release/a', 'a');
  let r = await m.pedir(`${m.api}/instantaneas/${NUEVA}/zip`);
  assert.equal(r.status, 404);
  await m.poner(`snapshots/${NUEVA}`, 'x');
  await fs.rm(path.join(m.destino, '.resguard'));
  for (const ruta of ['release.zip', `instantaneas/${NUEVA}/zip`]) {
    r = await m.pedir(`${m.api}/${ruta}`);
    assert.equal(r.status, 503, ruta);
    assert.match(r.json.error, /marca/);
  }
});

// La situación: git ya ha salido y aún queda salida suya sin enviar. El git falso
// deja un hijo escribiendo y sale, para no depender del tamaño de los búferes.
test('abortar cuando git archive ya ha salido libera el turno y borra el clon', async (t) => {
  const m = await montar(t);
  const origen = await origenCon(m, { uno: '1' });
  await m.instantanea(origen, NUEVA);
  const zip = `${m.api}/instantaneas/${NUEVA}/zip`;
  const bin = path.join(m.base, 'bin');
  const pid = path.join(m.base, 'pid');
  await fs.mkdir(bin);
  const antes = process.env.PATH;
  await fs.writeFile(path.join(bin, 'git'), `#!/bin/sh
case " $* " in
  *" archive "*) head -c ${GRANDE} /dev/zero & echo $$ > '${pid}' ;;
  *) PATH='${antes}' exec git "$@" ;;
esac
`, { mode: 0o755 });
  process.env.PATH = `${bin}:${antes}`;
  const reponer = () => { process.env.PATH = antes; };
  t.after(reponer);
  const { peticion, respuesta } = m.abrir(zip);
  assert.equal((await respuesta).statusCode, 200);
  await hasta(() => existsSync(pid) && !existsSync(`/proc/${readFileSync(pid, 'utf8').trim()}`), 'git salido');
  await pausa();
  reponer();
  peticion.destroy();
  await hasta(() => m.temporales().length === 0, 'carpeta borrada');
  assert.equal((await m.pedir(zip)).status, 200);
});

test('un cliente parado no retiene el turno: se le corta por inactividad', async (t) => {
  // Holgado: mientras comprime un fichero grande, git no escribe nada durante un rato.
  const m = await montar(t, { inactividad: 5000 });
  const zip = await instantaneaGrande(m);
  const parado = m.abrir(zip);
  const r = await parado.respuesta;
  assert.equal(r.statusCode, 200);
  const segunda = await m.pedir(zip);
  assert.equal(segunda.status, 200);
  assert.ok(leerZip(segunda.cuerpo));
  await assert.rejects(leerTodo(r), /aborted/);
  await hasta(() => m.temporales().length === 0, 'carpeta borrada');
});

test('los ficheros salen como están en el commit: sin CRLF, ident ni recodificación', async (t) => {
  const m = await montar(t);
  const texto = 'a\nb\n$Id$\n';
  const atributos = '* text eol=crlf ident\nrecodificado working-tree-encoding=UTF-16\n';
  const origen = await crearOrigen(m.base);
  // Primero sin atributos y con fecha antigua: con ellos, «git add» leería el fichero como UTF-16.
  const recodificado = path.join(origen.wt, 'recodificado');
  await fs.writeFile(recodificado, 'hola\n');
  await fs.utimes(recodificado, new Date(0), new Date(0));
  await commit(origen, 'f', texto);
  await commit(origen, '.gitattributes', atributos);
  await m.instantanea(origen, NUEVA);
  const r = await m.pedir(`${m.api}/instantaneas/${NUEVA}/zip`);
  assert.equal(r.status, 200);
  const salida = textos(r.cuerpo);
  assert.equal(salida['proyecto-2026-10-19T090000Z/f'], texto);
  assert.equal(salida['proyecto-2026-10-19T090000Z/recodificado'], 'hola\n');
});

test('release.zip: si un fichero listado desaparece antes de empezar, 404 y no un zip incompleto', async (t) => {
  const m = await montar(t, {
    envolver: (a) => ({ ...a, ficherosRelease: async (f) => [...await a.ficherosRelease(f), { nombre: 'b', bytes: 1 }] }),
  });
  await m.poner('release/a', 'a');
  const r = await m.pedir(`${m.api}/release.zip`);
  assert.equal(r.status, 404);
  assert.deepEqual(r.json, { error: 'Ese fichero ya no está guardado' });
});

test('crearServicio borra los restos de descargas', async (t) => {
  const base = await tmp();
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const datos = path.join(base, 'datos');
  await fs.mkdir(path.join(datos, 'descargas', 'resto'), { recursive: true });
  await fs.writeFile(path.join(datos, 'descargas', 'resto', 'f'), 'x');
  const { store } = await crearServicio({ config: { datos } });
  t.after(() => store.cerrar?.());
  assert.equal(existsSync(path.join(datos, 'descargas')), false);
});

test('release.zip: la carpeta se lista una sola vez', async (t) => {
  const m = await montar(t);
  for (const n of ['a', 'b', 'c']) await m.poner(`release/${n}`, n);
  const espia = t.mock.method(fs, 'readdir');
  const r = await m.pedir(`${m.api}/release.zip`);
  assert.deepEqual(textos(r.cuerpo), { a: 'a', b: 'b', c: 'c' });
  assert.equal(espia.mock.calls.filter((c) => c.arguments[0] === path.join(m.raiz, 'release')).length, 1);
});

test('release.zip: un nombre listado que ya es un enlace simbólico no se sigue', async (t) => {
  const m = await montar(t, {
    envolver: (a) => ({ ...a, ficherosRelease: async (f) => [...await a.ficherosRelease(f), { nombre: 'enlace', bytes: 2 }] }),
  });
  await m.poner('release/a', 'a');
  await fs.writeFile(path.join(m.base, 'secreto'), 'no');
  await fs.symlink(path.join(m.base, 'secreto'), path.join(m.raiz, 'release', 'enlace'));
  assert.equal((await m.pedir(`${m.api}/release.zip`)).status, 404);
});

// Una descarga en pausa no debe dejar abierto un fichero del destino: impediría
// a la copia renombrar la carpeta del release.
for (const [que, ruta] of [
  ['fichero del release', 'release/ficheros/grande'],
  ['bundle', `instantaneas/${NUEVA}`],
  ['release.zip', 'release.zip'],
]) {
  test(`cliente parado (${que}): se corta por inactividad y el fichero se cierra`, { skip: !existsSync('/proc/self/fd') }, async (t) => {
    const m = await montar(t, { inactividad: 1000 });
    await m.poner(que === 'bundle' ? `snapshots/${NUEVA}` : 'release/grande', Buffer.alloc(GRANDE));
    const abiertos = () => readdirSync('/proc/self/fd').filter((fd) => {
      try { return readlinkSync(`/proc/self/fd/${fd}`).startsWith(m.raiz); } catch { return false; }
    }).length;
    const { respuesta } = m.abrir(`${m.api}/${ruta}`);
    const r = await respuesta;
    assert.equal(r.statusCode, 200);
    await hasta(() => abiertos() === 1, 'fichero abierto');
    await hasta(() => abiertos() === 0, 'fichero cerrado sin que el cliente lea');
    await assert.rejects(leerTodo(r), /aborted/);
  });
}

test('crearServicio arranca aunque no pueda borrar los restos de descargas, y lo anota', async (t) => {
  const base = await tmp();
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const datos = path.join(base, 'datos');
  const rm = fs.rm;
  const espia = t.mock.method(fs, 'rm', async (ruta, opciones) => {
    if (ruta === path.join(datos, 'descargas')) throw Object.assign(new Error('EBUSY: ocupado'), { code: 'EBUSY' });
    return rm(ruta, opciones);
  });
  const anotado = t.mock.method(console, 'error', () => {});
  const { store } = await crearServicio({ config: { datos } });
  espia.mock.restore();
  t.after(() => store.cerrar?.());
  assert.match(anotado.mock.calls[0].arguments[0], /descargas.*EBUSY/);
});
