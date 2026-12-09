const test = require('node:test');
const assert = require('node:assert/strict');
const mapper = require('../src/services/personasMapper');

const state = {
  metadataCanal: { cproductor: '80080', ccanalalt: '203', cscanalalt: '4', cgestor: '99-1-1' },
  tomador: {}, funeral: { asegurados: [{}] }, selectedPlan: { cplan: 'X' },
};
const build = (gestor) => mapper.buildEmissionPersonRequest(state, { mprima: 1, mprimaext: 1, ptasa: 1 }, { plan: 'X', frecuencia: 'M', gestor }).payload;

test('resolvePersonasGestor: compuesto se acepta', () => {
  assert.equal(mapper.resolvePersonasGestor({ cgestor: '80080-2166-4563' }), '80080-2166-4563');
});
test('resolvePersonasGestor: correo se descarta, usa siguiente valido', () => {
  assert.equal(mapper.resolvePersonasGestor({ cgestor_in: 'a@b.com' }), null);
  assert.equal(mapper.resolvePersonasGestor({ cgestor: 'a@b.com', csubitem: '80080-2166-4563' }), '80080-2166-4563');
});
test('resolvePersonasGestor: sin gestor -> null', () => {
  assert.equal(mapper.resolvePersonasGestor({}), null);
  assert.equal(mapper.resolvePersonasGestor(undefined), null);
});
test('payload incluye cgestor y subcanal cuando hay gestor', () => {
  const p = build('80080-2166-4563');
  assert.equal(p.cgestor, '80080-2166-4563');
  assert.equal(p.cscanalalt, 4);
});
test('payload NO incluye cgestor sin gestor del token (ignora state/cache)', () => {
  const p = build(null);
  assert.equal('cgestor' in p, false);
});
