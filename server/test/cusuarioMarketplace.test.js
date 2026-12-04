const test = require('node:test');
const assert = require('node:assert/strict');
const { _internal } = require('../src/services/personasMapper');
const r = _internal.resolveCusuarioEmision;

test('usuario de sesion manda siempre', () => {
  assert.equal(r({ cusuario: '15', origen: 'marketplace' }, { MARKETPLACE_CUSUARIO_ENLACE: '99' }), 15);
});
test('marketplace sin usuario usa la variable', () => {
  assert.equal(r({ origen: 'marketplace' }, { MARKETPLACE_CUSUARIO_ENLACE: '99' }), 99);
});
test('marketplace sin variable o invalida: undefined', () => {
  assert.equal(r({ origen: 'marketplace' }, {}), undefined);
  assert.equal(r({ origen: 'marketplace' }, { MARKETPLACE_CUSUARIO_ENLACE: 'x' }), undefined);
});
test('otros canales no cambian', () => {
  assert.equal(r({ origen: 'backoffice' }, { MARKETPLACE_CUSUARIO_ENLACE: '99' }), undefined);
  assert.equal(r({}, { MARKETPLACE_CUSUARIO_ENLACE: '99' }), undefined);
});
