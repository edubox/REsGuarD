import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { elegirRelease, cumpleCid } from '../src/sources/releases-radicle.js';
import { blake3 } from '@noble/hashes/blake3.js';
import { tmp } from './_ayuda.js';
import { cidDe } from './_radicle.js';

const D = 'did:key:zD', X = 'did:key:zX';
const art = (nombre, { autor = D, urls = ['https://a.test/' + nombre], retira = [] } = {}) => ({
  cid: 'c-' + nombre, name: nombre, author: { id: autor },
  locations: urls.map((url) => ({ url })), redactions: retira.map((id) => ({ user: { id }, reason: 'r' })),
});
const rel = (id, createdAt, artifacts, creador = D) =>
  ({ id, oid: 'abcdef1234', tagName: 'releases/' + id, title: id, createdAt, creator: { id: creador }, artifacts });
const nombres = (r) => r.artefactos.map((a) => a.nombre);

test('el más reciente de un responsable, aunque haya otro posterior de un ajeno', () => {
  const r = elegirRelease([rel('1', 100, [art('a')]), rel('2', 200, [art('b')]), rel('3', 300, [art('c')], X)], [D]);
  assert.equal(r.tag, 'releases/2');
  assert.equal(r.fecha, '1970-01-01T00:03:20.000Z');
});
test('el resultado lleva id, título y artefactos; sin tagName, el inicio de oid', () => {
  const { tagName, ...sinTag } = rel('1', 1, [art('a')]);
  const { firma, ...r } = elegirRelease([sinTag], [D]);
  assert.match(firma, /^[0-9a-f]{64}$/);
  assert.deepEqual(r, {
    id: '1', tag: 'abcdef1', titulo: '1', fecha: '1970-01-01T00:00:01.000Z',
    artefactos: [{ nombre: 'a', cid: 'c-a', urls: ['https://a.test/a'] }],
    retirados: [],
  });
});
test('artefactos de ajenos fuera; si no queda ninguno, cuenta el release anterior', () => {
  const r = elegirRelease([rel('1', 100, [art('a')]), rel('2', 200, [art('b', { autor: X })])], [D]);
  assert.deepEqual(nombres(r), ['a']);
});
test('retiradas: cuentan las del autor o un responsable; las de terceros no', () => {
  const r = elegirRelease([rel('1', 1, [art('a', { retira: [D] }), art('b', { retira: [X] })])], [D]);
  assert.deepEqual(nombres(r), ['b']);
  const otro = 'did:key:zE';
  const s = elegirRelease([rel('1', 1, [art('a', { retira: [otro] }), art('b')])], [D, otro]);
  assert.deepEqual(nombres(s), ['b']);
});
test('solo direcciones https', () => {
  const r = elegirRelease([rel('1', 1, [art('a', { urls: ['radiroh://x', 'http://a.test/a', 'https://b.test/a'] })])], [D]);
  assert.deepEqual(r.artefactos[0].urls, ['https://b.test/a']);
  assert.deepEqual(elegirRelease([rel('1', 1, [art('a', { urls: ['radiroh://x'] })])], [D]).artefactos[0].urls, []);
});
test('la firma cambia al añadir una dirección y no con el orden', () => {
  const f = (arts) => elegirRelease([rel('1', 1, arts)], [D]).firma;
  assert.equal(f([art('a'), art('b')]), f([art('b'), art('a')]));
  const dos = ['https://a.test/a', 'https://m.test/a'];
  assert.equal(f([art('a', { urls: dos })]), f([art('a', { urls: [...dos].reverse() })]));
  assert.notEqual(f([art('a')]), f([art('a', { urls: dos })]));
});
test('respuestas raras no revientan', () => {
  const casos = [
    null, {}, 'x', [], [null], [{}], [rel('1', 1, null)], [rel('1', 1, [{ name: 'a' }])],
    [rel('1', 1, [null])], [rel('1', 1e20, [art('a')])], [rel('1', '1', [art('a')])],
    [rel('1', 1, [{ ...art('a'), name: 7 }])], [rel('1', 1, [{ ...art('a'), cid: null }])],
  ];
  for (const r of casos) assert.equal(elegirRelease(r, [D]), null, JSON.stringify(r));
  assert.equal(elegirRelease([rel('1', 1, [art('a')])], []), null);
  assert.equal(elegirRelease([rel('1', 1, [art('a')])], undefined), null);
  const raro = { ...art('a'), locations: [null, { url: 7 }], redactions: 'x' };
  assert.deepEqual(elegirRelease([rel('1', 1, [raro])], [D]).artefactos[0].urls, []);
  const { tagName, ...sinTag } = rel('1', 1, [art('a')]);
  for (const oid of [{ toString: 1, valueOf: 1 }, ['abc'], 7, null]) {
    assert.equal(elegirRelease([{ ...sinTag, oid }], [D]).tag, '', JSON.stringify(oid));
  }
});
test('las direcciones con espacios en blanco se descartan', () => {
  const urls = ['https://a.test/a https://m.test/a', 'https://a.test/\nx', 'https://a.test/\tx', 'https://b.test/a'];
  assert.deepEqual(elegirRelease([rel('1', 1, [art('a', { urls })])], [D]).artefactos[0].urls, ['https://b.test/a']);
});
test('a igual fecha decide el id, no el orden de la lista', () => {
  const a = rel('1', 5, [art('a')]), b = rel('2', 5, [art('b')]);
  assert.equal(elegirRelease([a, b], [D]).id, '2');
  assert.equal(elegirRelease([b, a], [D]).id, '2');
});
test('cumpleCid: BLAKE3 del fichero vacío (vector conocido)', async () => {
  const cid = cidDe('af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262');
  const dir = await tmp();
  const vacio = path.join(dir, 'vacio');
  const otro = path.join(dir, 'otro');
  await fs.writeFile(vacio, '');
  await fs.writeFile(otro, 'x');
  assert.equal(await cumpleCid(vacio, cid), true);
  assert.equal(await cumpleCid(otro, cid), false);
  for (const malo of ['bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi', 'basura', '', undefined]) {
    assert.equal(await cumpleCid(vacio, malo), false, String(malo));
  }
});
test('cumpleCid: un fichero que llega en varios trozos', async () => {
  const datos = Buffer.alloc(300_000, 7);
  const f = path.join(await tmp(), 'grande');
  await fs.writeFile(f, datos);
  const cid = cidDe(Buffer.from(blake3(datos)).toString('hex'));
  assert.equal(await cumpleCid(f, cid), true);
});

test('retirados: los cid retirados por su autor o un responsable, solo del release elegido', () => {
  const E = 'did:key:zE';
  const r = elegirRelease([
    rel('1', 1, [art('viejo', { retira: [D] })]),
    rel('2', 2, [
      art('a'), art('propia', { retira: [D] }), art('otro', { retira: [E] }),
      art('tercero', { retira: [X] }), art('ajeno', { autor: X, retira: [X, D] }),
    ]),
  ], [D, E]);
  assert.deepEqual(r.retirados, ['c-propia', 'c-otro']);
});
