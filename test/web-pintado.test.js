import test from 'node:test';
import assert from 'node:assert/strict';

// Un DOM mínimo: lo justo para ejecutar las páginas y mirar qué se ha pintado.
class Elemento {
  constructor() { this.hijos = []; this.classList = { toggle() {} }; }
  setAttribute() {}
  addEventListener() {}
  append(...hijos) { this.hijos.push(...hijos); }
  replaceChildren(...hijos) { this.hijos = hijos; }
  scrollIntoView() {}
}

const sueltos = (nodo) => (nodo instanceof Elemento ? nodo.hijos.flatMap(sueltos) : [nodo]);

// SQLite devuelve «activa» como 0 o 1.
const PAUSADA = {
  id: 1, tipo: 'github', owner: 'o', repo: 'r', activa: 0, estado: 'error', motivo_texto: 'fallo', detalle: 'd',
  estado_desde: null, ultima_ok: null, proxima_copia: '2026-10-21T00:00:00Z', frecuencia_horas: 24, dias_guardar: 30,
  dias_disponibles: 0, num_instantaneas: 0, bytes_espejo: 0, bytes_instantaneas: 0, bytes_release: 0, ruta: '/copias/o/r',
};

async function pintar(t, script, respuestas) {
  const elementos = new Map();
  const antes = { document: globalThis.document, location: globalThis.location, fetch: globalThis.fetch };
  t.after(() => Object.assign(globalThis, antes));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  globalThis.document = {
    createElement: () => new Elemento(),
    querySelector: (s) => elementos.get(s) ?? elementos.set(s, new Elemento()).get(s),
    querySelectorAll: () => [],
    activeElement: null,
  };
  globalThis.location = { search: '?id=1', hash: '' };
  globalThis.fetch = async (ruta) => ({ ok: true, status: 200, json: async () => respuestas[ruta] });
  await import(`../public/${script}`);
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  return elementos;
}

test('la lista no pinta un «0» suelto en un repositorio en pausa', async (t) => {
  const elementos = await pintar(t, 'app.js', {
    '/api/fuentes': [PAUSADA],
    '/api/resumen': { fuentes: 1, bytes_total: 0, libre: null, en_curso: false, destino: '/c', destino_disponible: true, telegram_configurado: true },
  });
  const pintado = sueltos(elementos.get('#fuentes'));
  assert.ok(pintado.includes('En pausa'));
  assert.deepEqual(pintado.filter((x) => typeof x !== 'string'), []);
});

test('la página no pinta un «0» suelto en un repositorio en pausa', async (t) => {
  const elementos = await pintar(t, 'repo.js', {
    '/api/fuentes/1/detalle': { fuente: PAUSADA, release: null, instantaneas: [], ejecuciones: [] },
  });
  const pintado = sueltos(elementos.get('#repo'));
  assert.ok(pintado.includes('En pausa'));
  assert.deepEqual(pintado.filter((x) => typeof x !== 'string'), []);
});
