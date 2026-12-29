const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const client = require('../src/services/patrimonialClient');
const { mapWizardToGeneralRisksEmitDto } = require('../src/services/patrimonialMapper');
const { handleEmit } = require('../src/routes/patrimonial');

const SYSIP_ENV_KEYS = ['LAMUNDIAL_CARDS_URL', 'LAMUNDIAL_EMISSION_URL', 'LAMUNDIAL_BASE_URL'];

/** Fija las variables de SysIP-backend para el test y las restaura al terminar. */
function useSysipEnv(t, values) {
  const prev = Object.fromEntries(SYSIP_ENV_KEYS.map(k => [k, process.env[k]]));
  for (const k of SYSIP_ENV_KEYS) {
    if (values[k] === undefined) delete process.env[k];
    else process.env[k] = values[k];
  }
  t.after(() => {
    for (const k of SYSIP_ENV_KEYS) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  });
}

const KEYS = { cnpoliza: 'P1', fanopol: 2026, fmespol: '12' };
const AUTH_TOKEN = 'nexus-jwt-token-test';

test('observación vacía, truncamiento y fallos HTTP best-effort', async t => {
  useSysipEnv(t, { LAMUNDIAL_CARDS_URL: 'https://sysip.test/' });
  let captured;
  t.mock.method(axios, 'post', async (url, body, config) => {
    captured = { url, body, config };
    return { data: { status: true } };
  });
  assert.equal((await client.savePolicyObservacion({ xobserva: '  ', authToken: AUTH_TOKEN })).skipped, true);
  assert.equal(captured, undefined);
  assert.equal(
    (await client.savePolicyObservacion({ ...KEYS, xobserva: '  ' + 'x'.repeat(300), authToken: AUTH_TOKEN })).saved,
    true,
  );
  assert.equal(captured.url, 'https://sysip.test/api/v1/changes/poliza/observacion');
  assert.equal(captured.body.xobserva.length, 255);
  assert.equal(captured.config.timeout, 3000);
  assert.deepEqual(captured.config.headers, { Authorization: `Bearer ${AUTH_TOKEN}` });

  // Normaliza prefijo Bearer si ya viene incluido en authToken.
  assert.equal(
    (await client.savePolicyObservacion({ ...KEYS, xobserva: 'texto', authToken: `Bearer ${AUTH_TOKEN}` })).saved,
    true,
  );
  assert.deepEqual(captured.config.headers, { Authorization: `Bearer ${AUTH_TOKEN}` });

  t.mock.method(axios, 'post', async () => { throw Error('HTTP down'); });
  assert.equal((await client.savePolicyObservacion({ ...KEYS, xobserva: 'texto', authToken: AUTH_TOKEN })).saved, false);
});

test('sin authToken no llama a axios.post y retorna MISSING_AUTH_TOKEN', async t => {
  useSysipEnv(t, { LAMUNDIAL_CARDS_URL: 'https://sysip.test' });
  const post = t.mock.method(axios, 'post', async () => ({ data: { status: true } }));
  for (const authToken of [undefined, null, '', '   ', 'Bearer   ']) {
    const result = await client.savePolicyObservacion({ ...KEYS, xobserva: 'texto', authToken });
    assert.deepEqual(result, { saved: false, reason: 'MISSING_AUTH_TOKEN' });
  }
  assert.equal(post.mock.callCount(), 0);
});

test('sin LAMUNDIAL_CARDS_URL/LAMUNDIAL_EMISSION_URL no llama a QA por defecto y retorna saved: false', async t => {
  useSysipEnv(t, {});
  const post = t.mock.method(axios, 'post', async () => ({ data: { status: true } }));
  const result = await client.savePolicyObservacion({ ...KEYS, xobserva: 'texto', authToken: AUTH_TOKEN });
  assert.equal(result.saved, false);
  assert.equal(result.reason, 'MISSING_SYSIP_URL');
  assert.equal(post.mock.callCount(), 0);
});

test('faltan llaves de póliza (cnpoliza/fanopol/fmespol): no hace POST', async t => {
  useSysipEnv(t, { LAMUNDIAL_CARDS_URL: 'https://sysip.test' });
  const post = t.mock.method(axios, 'post', async () => ({ data: { status: true } }));
  const invalid = [
    { ...KEYS, fanopol: undefined },
    { ...KEYS, fanopol: 0 },
    { ...KEYS, fanopol: 'abc' },
    { ...KEYS, fmespol: undefined },
    { ...KEYS, fmespol: '' },
    { ...KEYS, fmespol: '13' },
    { ...KEYS, fmespol: 0 },
    { ...KEYS, cnpoliza: '' },
    { ...KEYS, cnpoliza: undefined },
  ];
  for (const keys of invalid) {
    const result = await client.savePolicyObservacion({ ...keys, xobserva: 'texto', authToken: AUTH_TOKEN });
    assert.equal(result.saved, false, JSON.stringify(keys));
    assert.equal(result.reason, 'MISSING_POLICY_KEYS', JSON.stringify(keys));
  }
  assert.equal(post.mock.callCount(), 0);
  // Mes numérico 1..12 y '01'..'12' son válidos.
  assert.equal((await client.savePolicyObservacion({ ...KEYS, fmespol: 1, xobserva: 'texto', authToken: AUTH_TOKEN })).saved, true);
  assert.equal((await client.savePolicyObservacion({ ...KEYS, fmespol: '01', xobserva: 'texto', authToken: AUTH_TOKEN })).saved, true);
});

test('updated: 0 retorna saved: false y updated: 1 retorna saved: true', async t => {
  useSysipEnv(t, { LAMUNDIAL_CARDS_URL: 'https://sysip.test' });
  let response = { data: { status: true, data: { updated: 0 } } };
  t.mock.method(axios, 'post', async () => response);
  assert.deepEqual(await client.savePolicyObservacion({ ...KEYS, xobserva: 'texto', authToken: AUTH_TOKEN }), { saved: false, updated: 0 });
  response = { data: { status: true, updated: [0] } };
  assert.deepEqual(await client.savePolicyObservacion({ ...KEYS, xobserva: 'texto', authToken: AUTH_TOKEN }), { saved: false, updated: 0 });
  response = { data: { status: true, data: { updated: 1 } } };
  assert.deepEqual(await client.savePolicyObservacion({ ...KEYS, xobserva: 'texto', authToken: AUTH_TOKEN }), { saved: true, updated: 1 });
  response = { data: { status: true, updated: [1] } };
  assert.deepEqual(await client.savePolicyObservacion({ ...KEYS, xobserva: 'texto', authToken: AUTH_TOKEN }), { saved: true, updated: 1 });
  response = { data: { status: false, data: { updated: 1 } } };
  assert.equal((await client.savePolicyObservacion({ ...KEYS, xobserva: 'texto', authToken: AUTH_TOKEN })).saved, false);
});

test('fallo al guardar la observación conserva la emisión y el DTO de Nest', async t => {
  let payload;
  t.mock.method(client, 'fetchCurrentBcvUsdRate', async () => 100);
  t.mock.method(client, 'quoteGeneralRisks', async () => ({ mprima: 100, mprimaext: 1, ptasa: 100 }));
  t.mock.method(client, 'createEmissionGeneralRisk', async dto => {
    payload = dto;
    return { status: true, cnpoliza: 'P1', lapso: 2026, mes: 12 };
  });
  t.mock.method(client, 'savePolicyObservacion', async input => {
    assert.equal(input.xobserva, 'texto interno');
    assert.equal(input.authToken, AUTH_TOKEN);
    throw Error('save failed');
  });
  const state = { tomador: {}, selectedPlan: { cplan: 'EMB' }, patrimoniales: { observacion: ' texto interno ' } };
  const mapped = mapWizardToGeneralRisksEmitDto(state);
  assert.equal(JSON.stringify(mapped.payload).includes('observacion'), false);
  assert.equal(JSON.stringify(mapped.payload).includes('xobserva'), false);
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await handleEmit({ body: { state }, query: {}, nexusMetadata: {}, nexusToken: AUTH_TOKEN }, res);
  assert.equal(res.code, 201);
  assert.equal(res.body.cnpoliza, 'P1');
  assert.equal(res.body.observacionSaved, false);
  assert.deepEqual(res.body.warnings, ['No se pudo guardar la observación técnica de la póliza.']);
  assert.equal(JSON.stringify(payload).includes('texto interno'), false);
});

test('handleEmit reenvía req.nexusToken y fallback desde headers como authToken a savePolicyObservacion', async t => {
  t.mock.method(client, 'fetchCurrentBcvUsdRate', async () => 100);
  t.mock.method(client, 'quoteGeneralRisks', async () => ({ mprima: 100, mprimaext: 1, ptasa: 100 }));
  t.mock.method(client, 'createEmissionGeneralRisk', async () => ({
    status: true, cnpoliza: 'P3', lapso: 2026, mes: 12,
  }));
  t.mock.method(axios, 'post', async () => ({ status: 200, data: { success: true, saved: [] } }));

  const receivedTokens = [];
  t.mock.method(client, 'savePolicyObservacion', async input => {
    receivedTokens.push(input.authToken);
    return { saved: true, updated: 1 };
  });

  const state = { tomador: {}, selectedPlan: { cplan: 'EMB1' }, patrimoniales: { observacion: 'nota' } };
  const makeRes = () => ({ status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } });

  await handleEmit({
    body: { state },
    query: {},
    nexusMetadata: {},
    nexusToken: 'token-from-req',
    headers: { authorization: 'Bearer token-from-header' },
  }, makeRes());

  await handleEmit({
    body: { state },
    query: {},
    nexusMetadata: {},
    headers: { authorization: 'Bearer token-from-auth-header' },
  }, makeRes());

  await handleEmit({
    body: { state },
    query: {},
    nexusMetadata: {},
    headers: { 'x-nexus-token': 'token-from-x-header' },
  }, makeRes());

  assert.deepEqual(receivedTokens, [
    'token-from-req',
    'token-from-auth-header',
    'token-from-x-header',
  ]);
});

test('handleEmit agrega warnings y observacionSaved: false cuando savePolicyObservacion retorna saved: false, y los omite si guarda ok', async t => {
  t.mock.method(client, 'fetchCurrentBcvUsdRate', async () => 100);
  t.mock.method(client, 'quoteGeneralRisks', async () => ({ mprima: 100, mprimaext: 1, ptasa: 100 }));
  t.mock.method(client, 'createEmissionGeneralRisk', async () => ({
    status: true, cnpoliza: 'P2', lapso: 2026, mes: 12,
  }));
  t.mock.method(axios, 'post', async () => ({ status: 200, data: { success: true, saved: [] } }));

  const state = { tomador: {}, selectedPlan: { cplan: 'EMB1' }, patrimoniales: { observacion: 'nota tecnica' } };

  t.mock.method(client, 'savePolicyObservacion', async () => ({ saved: false, updated: 0 }));
  const resFail = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await handleEmit({ body: { state }, query: {}, nexusMetadata: {}, nexusToken: AUTH_TOKEN }, resFail);
  assert.equal(resFail.code, 201);
  assert.equal(resFail.body.observacionSaved, false);
  assert.deepEqual(resFail.body.warnings, ['No se pudo guardar la observación técnica de la póliza.']);

  t.mock.method(client, 'savePolicyObservacion', async () => ({ saved: true, updated: 1 }));
  const resOk = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await handleEmit({ body: { state }, query: {}, nexusMetadata: {}, nexusToken: AUTH_TOKEN }, resOk);
  assert.equal(resOk.code, 201);
  assert.equal('warnings' in resOk.body, false);
  assert.equal('observacionSaved' in resOk.body, false);
});
