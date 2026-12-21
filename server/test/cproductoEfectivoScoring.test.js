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

test('cproducto vacío del SSO cuenta como ausente: usa el respaldo (mismo producto que puntuó el cliente)', () => {
  assert.equal(cproductoEfectivo({ cproducto: '', xproducto: 'Salud Individual' }, '14'), '14');
  assert.equal(cproductoEfectivo({ cproducto: '  ' }, '51'), '51');
  assert.equal(cproductoEfectivo({ cproducto: '', xproducto: 'Salud Individual' }), 'otro');
});

test('Salud (7) y Combinado (51) sin cproducto: la emisión busca el cuestionario del ramo en el panel', () => {
  const { catalogForConsultedRamo } = require('../src/config/healthQuestionsByRamo');
  assert.deepEqual(catalogForConsultedRamo(7), { kind: 'salud', questions: [] });
  assert.deepEqual(catalogForConsultedRamo(51), { kind: 'combinado', questions: [] });
  assert.equal(catalogForConsultedRamo(18), null);
  assert.equal(catalogForConsultedRamo(1).kind, 'vida');
});

test('resolveQuestionsForPlan: ramo 7 sin producto usa el panel; "otro" y un producto ajeno no', async () => {
  const nexus = require('../src/services/nexusProductConfig');
  const original = nexus.fetchProductConfig;
  const preguntaPanel = { id: 'p1', type: 'boolean', label: 'Pregunta del panel', recargoIfTrue: 10 };
  nexus.fetchProductConfig = async () => ({ healthQuestionsByRamo: { 7: [preguntaPanel] } });
  try {
    const { resolveQuestionsForPlan } = require('../src/config/funeralHealthQuestions');
    const base = { empresaId: 1, metadata: {}, cramo: 7 };
    const sinProd = await resolveQuestionsForPlan('PLAN7', { ...base, cproducto: '' });
    assert.deepEqual(sinProd.questions.map((q) => q.id), ['p1']);
    const otro = await resolveQuestionsForPlan('PLAN7', { ...base, cproducto: 'otro' });
    assert.equal(otro.questions.length, 0);
    const ajeno = await resolveQuestionsForPlan('PLAN7', { ...base, cproducto: '77' });
    assert.equal(ajeno.questions.length, 0);
  } finally {
    nexus.fetchProductConfig = original;
  }
});

test('emisión: cproductoCuestionario del snapshot manda sobre selectedPlan.cproducto', () => {
  const { cproductoParaEmision } = require('../src/routes/personas')._internal;
  assert.equal(cproductoParaEmision({}, { selectedPlan: { cproducto: '0', cproductoCuestionario: '14' } }), '14');
  assert.equal(cproductoParaEmision({}, { selectedPlan: { cproducto: '76' } }), '76');
  assert.equal(cproductoParaEmision({}, { selectedPlan: {} }), '');
  assert.equal(
    cproductoParaEmision({ xproducto: 'Viajero' }, { selectedPlan: { cproductoCuestionario: 'otro' } }),
    'otro',
  );
});
