const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const client = require('../src/services/patrimonialClient');
const { mapWizardToGeneralRisksEmitDto } = require('../src/services/patrimonialMapper');
const { handleEmit } = require('../src/routes/patrimonial');

test('observación vacía, truncamiento y fallos HTTP best-effort', async t => {
  let captured;
  t.mock.method(axios, 'post', async (url, body, config) => {
    captured = { url, body, config };
    return { data: { status: true } };
  });
  assert.equal((await client.savePolicyObservacion({ xobserva: '  ' })).skipped, true);
  assert.equal(captured, undefined);
  assert.equal((await client.savePolicyObservacion({ cnpoliza: 'P1', xobserva: '  ' + 'x'.repeat(300) })).saved, true);
  assert.equal(captured.body.xobserva.length, 255);
  assert.equal(captured.config.timeout, 5000);
  t.mock.method(axios, 'post', async () => { throw Error('HTTP down'); });
  assert.equal((await client.savePolicyObservacion({ xobserva: 'texto' })).saved, false);
});

test('fallo al guardar la observación conserva la emisión y el DTO de Nest', async t => {
  let payload;
  t.mock.method(client, 'quoteGeneralRisks', async () => ({ mprima: 100, mprimaext: 1, ptasa: 100 }));
  t.mock.method(client, 'createEmissionGeneralRisk', async dto => {
    payload = dto;
    return { status: true, cnpoliza: 'P1', lapso: 2026, mes: 12 };
  });
  t.mock.method(client, 'savePolicyObservacion', async input => {
    assert.equal(input.xobserva, 'texto interno');
    throw Error('save failed');
  });
  const state = { tomador: {}, selectedPlan: { cplan: 'EMB' }, patrimoniales: { observacion: ' texto interno ' } };
  const mapped = mapWizardToGeneralRisksEmitDto(state);
  assert.equal(JSON.stringify(mapped.payload).includes('observacion'), false);
  assert.equal(JSON.stringify(mapped.payload).includes('xobserva'), false);
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await handleEmit({ body: { state }, query: {}, nexusMetadata: {} }, res);
  assert.equal(res.code, 201);
  assert.equal(res.body.cnpoliza, 'P1');
  assert.equal(JSON.stringify(payload).includes('texto interno'), false);
});
