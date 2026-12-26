import test from 'node:test';
import assert from 'node:assert/strict';
import { abrirStore } from '../src/store.js';
import { cargarConfig } from '../src/config.js';

const T0 = new Date('2026-10-12T09:00:00Z');
const nueva = (s, extra = {}) =>
  s.crearFuente({ tipo: 'github', owner: 'o', repo: 'r', frecuenciaHoras: 24, diasGuardar: 30, ahora: T0, ...extra });

test('crearFuente devuelve la fila con valores por defecto', () => {
  const s = abrirStore(':memory:');
  const f = nueva(s);
  assert.equal(f.owner, 'o');
  assert.equal(f.frecuencia_horas, 24);
  assert.equal(f.dias_guardar, 30);
  assert.equal(f.estado, 'pendiente');
  assert.equal(f.activa, 1);
  assert.equal(f.proxima_copia, null);
  assert.equal(f.creada, '2026-10-12T09:00:00.000Z');
  assert.deepEqual(s.fuente(f.id), f);
  assert.equal(s.fuente(999), null);
});

test('el mismo repo con otra capitalización es un duplicado', () => {
  const s = abrirStore(':memory:');
  nueva(s, { owner: 'Torvalds', repo: 'Linux' });
  assert.throws(() => nueva(s, { owner: 'torvalds', repo: 'linux' }), { code: 'SQLITE_CONSTRAINT_UNIQUE' });
  assert.equal(s.fuentePorRepo('github', 'TORVALDS', 'LINUX').owner, 'Torvalds');
});

test('actualizarFuente cambia campos y rechaza columnas desconocidas', () => {
  const s = abrirStore(':memory:');
  const f = nueva(s);
  s.actualizarFuente(f.id, { estado: 'ok', bytes_espejo: 10 });
  assert.equal(s.fuente(f.id).estado, 'ok');
  assert.equal(s.fuente(f.id).bytes_espejo, 10);
  assert.throws(() => s.actualizarFuente(f.id, { 'estado = 1; --': 1 }), /Campo no permitido/);
  assert.throws(() => s.actualizarFuente(f.id, { id: 7 }), /Campo no permitido/);
});

test('fuentesPendientes: sin fecha o vencida sí; futura o inactiva no', () => {
  const s = abrirStore(':memory:');
  const a = nueva(s, { repo: 'a' });
  const b = nueva(s, { repo: 'b' });
  const c = nueva(s, { repo: 'c' });
  const d = nueva(s, { repo: 'd' });
  s.actualizarFuente(b.id, { proxima_copia: '2026-10-12T08:00:00.000Z' });
  s.actualizarFuente(c.id, { proxima_copia: '2026-10-12T10:00:00.000Z' });
  s.actualizarFuente(d.id, { activa: 0 });
  assert.deepEqual(s.fuentesPendientes(T0).map((f) => f.repo).sort(), ['a', 'b']);
});

test('ejecuciones: iniciar, terminar, listar e interrumpir', () => {
  const s = abrirStore(':memory:');
  const f = nueva(s);
  const e1 = s.iniciarEjecucion(f.id, T0);
  s.terminarEjecucion(e1, { fin: new Date('2026-10-12T09:01:00Z'), resultado: 'ok', motivo: null, detalle: null, cambios: true });
  const e2 = s.iniciarEjecucion(f.id, new Date('2026-10-12T10:00:00Z'));
  const otra = s.crearFuente({ tipo: 'github', owner: 'o', repo: 'sin-copia-a-medias', frecuenciaHoras: 24, diasGuardar: 7, ahora: T0 });
  // Devuelve las fuentes afectadas: hay que saberlas antes de que dejen de estar «en_curso».
  assert.deepEqual(s.interrumpirEjecuciones(new Date('2026-10-12T11:00:00Z')), [f.id]);
  assert.deepEqual(s.ejecuciones(otra.id), []);
  assert.deepEqual(s.interrumpirEjecuciones(new Date('2026-10-12T12:00:00Z')), []);
  const lista = s.ejecuciones(f.id);
  assert.equal(lista.length, 2);
  assert.equal(lista[0].id, e2);
  assert.equal(lista[0].resultado, 'interrumpida');
  assert.equal(lista[1].resultado, 'ok');
  assert.equal(lista[1].cambios, 1);
});

test('borrarFuente borra también sus ejecuciones', () => {
  const s = abrirStore(':memory:');
  const f = nueva(s);
  s.iniciarEjecucion(f.id, T0);
  s.borrarFuente(f.id);
  assert.equal(s.fuente(f.id), null);
  assert.deepEqual(s.ejecuciones(f.id), []);
});

test('ajustes', () => {
  const s = abrirStore(':memory:');
  assert.equal(s.ajuste('telegram_token'), null);
  s.ponerAjuste('telegram_token', 'abc');
  s.ponerAjuste('telegram_token', 'def');
  assert.equal(s.ajuste('telegram_token'), 'def');
});

test('cargarConfig: valores por defecto y variables de entorno', () => {
  const d = cargarConfig({});
  assert.equal(d.puerto, 3200);
  assert.match(d.datos, /\/data$/);
  assert.deepEqual(Object.keys(d).sort(), ['datos', 'puerto']);
  const c = cargarConfig({ RESGUARD_PUERTO: '4000', RESGUARD_DATOS: '/y' });
  assert.deepEqual(c, { puerto: 4000, datos: '/y' });
});

test('release_fecha: se guarda y una base antigua sin la columna la gana al abrirse', async () => {
  const s = abrirStore(':memory:');
  const f = nueva(s);
  assert.equal(f.release_fecha, null);
  s.actualizarFuente(f.id, { release_fecha: '2026-10-01T00:00:00Z' });
  assert.equal(s.fuente(f.id).release_fecha, '2026-10-01T00:00:00Z');

  const { default: Database } = await import('better-sqlite3');
  const os = await import('node:os');
  const fsp = await import('node:fs/promises');
  const pathm = await import('node:path');
  const dir = await fsp.mkdtemp(pathm.join(os.tmpdir(), 'resguard-store-'));
  const ruta = pathm.join(dir, 'vieja.db');
  const vieja = new Database(ruta);
  vieja.exec(`CREATE TABLE fuentes(id INTEGER PRIMARY KEY AUTOINCREMENT, tipo TEXT NOT NULL, owner TEXT NOT NULL,
    repo TEXT NOT NULL, frecuencia_horas INTEGER NOT NULL, dias_guardar INTEGER NOT NULL, release_tag TEXT, creada TEXT NOT NULL)`);
  vieja.prepare("INSERT INTO fuentes(tipo, owner, repo, frecuencia_horas, dias_guardar, release_tag, creada) VALUES ('github','o','r',24,30,'v1','x')").run();
  vieja.close();
  const s2 = abrirStore(ruta);
  s2.actualizarFuente(1, { release_fecha: '2026-10-02T00:00:00Z' });
  assert.equal(s2.fuente(1).release_fecha, '2026-10-02T00:00:00Z');
  assert.equal(s2.fuente(1).release_tag, 'v1');
  s2.cerrar();
  // Abrirla otra vez no debe intentar añadir la columna de nuevo.
  abrirStore(ruta).cerrar();
  await fsp.rm(dir, { recursive: true, force: true });
});

test('seed: se guarda al crear, es null sin ella y una base antigua sin la columna la gana', async () => {
  const s = abrirStore(':memory:');
  assert.equal(nueva(s, { tipo: 'radicle', seed: 's.test' }).seed, 's.test');
  assert.equal(nueva(s).seed, null);

  const { default: Database } = await import('better-sqlite3');
  const os = await import('node:os');
  const fsp = await import('node:fs/promises');
  const pathm = await import('node:path');
  const dir = await fsp.mkdtemp(pathm.join(os.tmpdir(), 'resguard-store-'));
  const ruta = pathm.join(dir, 'vieja.db');
  const vieja = new Database(ruta);
  vieja.exec(`CREATE TABLE fuentes(id INTEGER PRIMARY KEY AUTOINCREMENT, tipo TEXT NOT NULL, owner TEXT NOT NULL,
    repo TEXT NOT NULL, frecuencia_horas INTEGER NOT NULL, dias_guardar INTEGER NOT NULL, release_fecha TEXT, creada TEXT NOT NULL)`);
  vieja.prepare("INSERT INTO fuentes(tipo, owner, repo, frecuencia_horas, dias_guardar, creada) VALUES ('github','o','r',24,30,'x')").run();
  vieja.close();
  const s2 = abrirStore(ruta);
  assert.equal(s2.fuente(1).seed, null);
  assert.equal(nueva(s2, { tipo: 'radicle', repo: 'z', seed: 's.test' }).seed, 's.test');
  s2.cerrar();
  // Abrirla otra vez no debe intentar añadir la columna de nuevo.
  abrirStore(ruta).cerrar();
  await fsp.rm(dir, { recursive: true, force: true });
});

test('fuentePorRid: solo fuentes Radicle, sin mirar el nombre ni el seed', () => {
  const s = abrirStore(':memory:');
  nueva(s, { tipo: 'github', repo: 'zAbc' });
  assert.equal(s.fuentePorRid('zAbc'), null);
  const f = nueva(s, { tipo: 'radicle', owner: 'proyecto', repo: 'zAbc', seed: 's.test' });
  assert.equal(s.fuentePorRid('zAbc').id, f.id);
  // El base58 distingue mayúsculas, aunque la columna no.
  assert.equal(s.fuentePorRid('zABC'), null);
});
