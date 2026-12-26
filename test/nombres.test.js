import test from 'node:test';
import assert from 'node:assert/strict';
import { esRadSuelto, nombreCarpeta, nombreValido, parsearRadicle, parsearRepo } from '../src/nombres.js';

test('nombreValido', () => {
  for (const ok of ['torvalds', 'Hello-World', 'a.b_c', 'x']) assert.equal(nombreValido(ok), true, ok);
  for (const mal of ['', '.', '..', 'a/b', 'a b', 'a;b', '$(x)', 'ñ', 'a'.repeat(101), null, 7]) {
    assert.equal(nombreValido(mal), false, String(mal));
  }
});

test('parsearRepo acepta owner/repo y las formas habituales de URL', () => {
  const esperado = { owner: 'octocat', repo: 'Hello-World' };
  for (const t of [
    'octocat/Hello-World',
    '  octocat/Hello-World  ',
    'https://github.com/octocat/Hello-World',
    'https://github.com/octocat/Hello-World/',
    'https://github.com/octocat/Hello-World.git',
    'http://www.github.com/octocat/Hello-World',
    'github.com/octocat/Hello-World',
    'https://github.com/octocat/Hello-World/tree/main/src',
    'https://github.com/octocat/Hello-World?tab=readme#uso',
    'git@github.com:octocat/Hello-World.git',
  ]) {
    assert.deepEqual(parsearRepo(t), esperado, t);
  }
});

test('parsearRepo rechaza lo que no es un repo de GitHub', () => {
  for (const t of [
    '', 'octocat', 'a/..', '../b', 'a/.', 'a/b/c', 'a/b/../c', 'a//b', 'a/b c', 'a/$(reboot)',
    'https://gitlab.com/a/b', 'https://github.com/a', 'https://github.com/a/../b', null, 42,
  ]) {
    assert.equal(parsearRepo(t), null, String(t));
  }
});

const RID = 'z3gqcJUoA1n9HaHKufZs5FCSGazv5';

test('parsearRadicle acepta las direcciones de la web y la de git', () => {
  const r = { seed: 'seed.radicle.xyz', rid: RID };
  for (const t of [
    `https://radicle.network/nodes/seed.radicle.xyz/rad:${RID}`,
    `  https://app.radicle.xyz/nodes/seed.radicle.xyz/rad:${RID}/releases?x=1#y  `,
    `radicle.network/nodes/seed.radicle.xyz/rad%3A${RID}/`,
    `https://seed.radicle.xyz/${RID}.git`,
  ]) assert.deepEqual(parsearRadicle(t), r, t);
  assert.equal(parsearRadicle(`https://x.test/nodes/s.test:8443/rad:${RID}`).seed, 's.test:8443');
});

test('parsearRadicle rechaza lo demás', () => {
  for (const t of [
    `rad:${RID}`, 'octocat/Hello-World', 'https://github.com/a/b', `https://x.test/nodes/../rad:${RID}`,
    'https://x.test/nodes/s.test/rad:z0OIl', `https://x.test/nodes/s test/rad:${RID}`, `ssh://s.test/${RID}.git`, null,
    // Sin punto, con usuario, puerto imposible, identificador con cola o demasiado largo.
    `https://x.test/nodes/localhost/rad:${RID}`, `https://x.test/nodes/u@s.test/rad:${RID}`,
    `https://x.test/nodes/s.test:99999/rad:${RID}`, `https://x.test/nodes/s.test/rad:${RID}0`,
    `https://x.test/nodes/s.test/rad:z${'a'.repeat(41)}`, `https://s.test/${RID.toUpperCase()}.git`,
  ]) assert.equal(parsearRadicle(t), null, String(t));
  assert.equal(esRadSuelto(` rad:${RID} `), true);
  for (const t of ['a/b', `https://x.test/nodes/s.test/rad:${RID}`, 'rad:z0OIl', null]) assert.equal(esRadSuelto(t), false, String(t));
});

test('nombreCarpeta siempre da un nombre seguro', () => {
  assert.equal(nombreCarpeta('heartwood'), 'heartwood');
  assert.equal(nombreCarpeta('Mi Código 🚀'), 'Mi-Codigo');
  assert.equal(nombreCarpeta('../../etc'), 'etc');
  for (const t of ['..', '.', '', '🚀', null, undefined, 7, {}]) assert.equal(nombreCarpeta(t), 'repo', String(t));
  assert.equal(nombreCarpeta('a'.repeat(300)).length, 100);
  // El corte a 100 no puede dejar un punto o un guion al final.
  assert.equal(nombreCarpeta(`${'a'.repeat(99)}.b`), 'a'.repeat(99));
  // Barras, contrabarras, nulos y los parecidos Unicode que NFKD convierte en «.» o «/».
  for (const t of ['/etc/passwd', 'a\\..\\b', 'a\0/b', '．．／etc', '‥', '.git/../..']) {
    assert.equal(nombreValido(nombreCarpeta(t)), true, t);
  }
});
