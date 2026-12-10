/**
 * Scoring de personas desde el MarketPlace: cliente, solicitud y emisión eligen el cuestionario
 * con el mismo producto (regla de FuneralPlansApp.questionnaireForPlan).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { cproductoEfectivo } = require('../src/config/funeralHealthQuestions');

test('cproducto real del SSO se respeta', () => {
  assert.equal(cproductoEfectivo({ cproducto: '76', xproducto: 'Vida' }), '76');
  assert.equal(cproductoEfectivo({ cproducto: '14', xproducto: 'Salud Individual' }), '14');
});

test('57 con nombre de producto no funerario = otro (no hereda el funerario)', () => {
  assert.equal(cproductoEfectivo({ cproducto: '57', xproducto: 'Vida Temporal' }), 'otro');
  assert.equal(cproductoEfectivo({ xproducto: 'Viajero' }), 'otro');
});

test('funerario 57 con su nombre se mantiene', () => {
  assert.equal(cproductoEfectivo({ cproducto: '57', xproducto: 'Funerario Plus' }), '57');
});

test('sin nombre ni producto queda vacío (como antes)', () => {
  assert.equal(cproductoEfectivo({}), '');
  assert.equal(cproductoEfectivo({}, '57'), '57');
});

test('emisión: respaldo del plan elegido y sin dato no fuerza otro', () => {
  assert.equal(cproductoEfectivo({ xproducto: 'Vida Individual' }, '76'), '76');
});
