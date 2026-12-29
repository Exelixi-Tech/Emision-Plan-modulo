/**
 * Productores habilitados para Embarcaciones (EMB):
 * - getValrepBrokers('EMB') falla cerrado si no obtiene una lista filtrada (sin default a QA).
 * - handleEmit revalida en servidor que el productor elegido por un técnico (selección aplicada)
 *   esté habilitado para EMB; sin selección no consulta la lista ni bloquea.
 */
process.env.NEST_AUTH_USE_TOKEN = 'false';
process.env.NEST_API_URL = 'http://nest-api.test';
process.env.CROL_PRODUCTOR = '3,7';

const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const nestApiClient = require('../src/services/nestApiClient');
const patrimonialClient = require('../src/services/patrimonialClient');
const { handleEmit, isEmbarcacionesFlow } = require('../src/routes/patrimonial');

const SYSIP_ENV_KEYS = ['LAMUNDIAL_CARDS_URL', 'LAMUNDIAL_EMISSION_URL', 'LAMUNDIAL_BASE_URL'];

function useSysipEnv(t, values) {
  const prev = Object.fromEntries(SYSIP_ENV_KEYS.map((k) => [k, process.env[k]]));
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

function fakeRes() {
  return {
    statusCode: 200,
    body: undefined,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

const FULL_LIST = [
  { cproductor: 207, xproductor: 'NAMIAS MEZA, PEDRO' },
  { cproductor: 348, xproductor: 'CORREDOR NO HABILITADO' },
  { cproductor: 80080, xproductor: 'LA MUNDIAL DE SEGUROS' },
];

test("getValrepBrokers('EMB') sin filtered: true falla con BROKERS_FILTER_UNAVAILABLE y nunca pega a QA por defecto", async (t) => {
  for (const env of [{}, { LAMUNDIAL_CARDS_URL: 'https://sysip.test' }]) {
    await t.test(env.LAMUNDIAL_CARDS_URL ? 'con SysIP configurado' : 'sin SysIP configurado', async (st) => {
      useSysipEnv(st, env);
      const urls = [];
      st.mock.method(axios, 'post', async (url, body) => {
        urls.push(url);
        assert.deepEqual(body, { cproducto: 'EMB' });
        // Lista completa sin la marca filtered: no debe aceptarse.
        return { status: 200, data: { status: true, data: { broker: FULL_LIST } } };
      });

      await assert.rejects(
        () => nestApiClient.getValrepBrokers('EMB'),
        (err) => {
          assert.equal(err.code, 'BROKERS_FILTER_UNAVAILABLE');
          assert.equal(err.httpStatus, 502);
          assert.match(err.message, /EMB/);
          return true;
        },
      );
      assert.ok(urls.length > 0);
      assert.ok(urls.every((u) => !u.includes('apisys2000.lamundialdeseguros.com')), urls.join(', '));
      const expected = env.LAMUNDIAL_CARDS_URL
        ? ['https://sysip.test/api/v1/valrep/brokers', 'http://nest-api.test/api/v1/valrep/brokers']
        : ['http://nest-api.test/api/v1/valrep/brokers'];
      assert.deepEqual(urls, expected);
    });
  }
});

test("getValrepBrokers('EMB') con error de red tambien falla cerrado con detalle", async (t) => {
  useSysipEnv(t, {});
  t.mock.method(axios, 'post', async () => { throw new Error('ECONNREFUSED'); });
  await assert.rejects(
    () => nestApiClient.getValrepBrokers('EMB'),
    (err) => {
      assert.equal(err.code, 'BROKERS_FILTER_UNAVAILABLE');
      assert.equal(err.httpStatus, 502);
      assert.match(err.message, /ECONNREFUSED/);
      return true;
    },
  );
});

test("getValrepBrokers('EMB') con filtered: true devuelve solo los productores habilitados", async (t) => {
  useSysipEnv(t, { LAMUNDIAL_CARDS_URL: 'https://sysip.test/' });
  const urls = [];
  t.mock.method(axios, 'post', async (url) => {
    urls.push(url);
    return {
      status: 200,
      data: { status: true, data: { filtered: true, broker: [FULL_LIST[0]] } },
    };
  });

  const items = await nestApiClient.getValrepBrokers('EMB');
  assert.deepEqual(items, [{ code: 207, label: 'NAMIAS MEZA, PEDRO' }]);
  assert.deepEqual(urls, ['https://sysip.test/api/v1/valrep/brokers']);
});

/** Selección aplicada: técnico interno (puedeElegirProductor) con productorSeleccionado true. */
function embEmitRequest(cproductor) {
  return {
    nexusMetadata: { origen: 'backoffice', crol: 1, cproductor: '80080', cproducto: 'EMB' },
    query: {},
    body: {
      state: {
        tomador: { tipoDoc: 'V', identificacion: '123' },
        selectedPlan: { cplan: 'EMB1' },
        cramo: 28,
        metadataCanal: {
          productorSeleccionado: true,
          cproductor,
          centidad: 'P',
          citem: cproductor,
          cproducto: 'EMB',
        },
      },
    },
  };
}

test('handleEmit EMB: rechaza con 403 PRODUCTOR_NOT_ALLOWED_FOR_PRODUCT si el productor no esta habilitado', async (t) => {
  const brokers = t.mock.method(nestApiClient, 'getValrepBrokers', async () => [{ code: 207, label: 'NAMIAS MEZA, PEDRO' }]);
  t.mock.method(patrimonialClient, 'fetchCurrentBcvUsdRate', async () => 935.4819);
  const quote = t.mock.method(patrimonialClient, 'quoteGeneralRisks', async () => ({ mprima: 100, mprimaext: 1, ptasa: 100 }));
  const emit = t.mock.method(patrimonialClient, 'createEmissionGeneralRisk', async () => ({ cnpoliza: 'P1' }));

  const res = fakeRes();
  await handleEmit(embEmitRequest('348'), res);

  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, 'PRODUCTOR_NOT_ALLOWED_FOR_PRODUCT');
  assert.equal(res.body.stage, 'emit');
  assert.equal(brokers.mock.callCount(), 1);
  assert.deepEqual(brokers.mock.calls[0].arguments, ['EMB']);
  assert.equal(quote.mock.callCount(), 0);
  assert.equal(emit.mock.callCount(), 0);
});

test('handleEmit EMB: si no se puede obtener la lista filtrada responde 502 BROKERS_FILTER_UNAVAILABLE sin emitir', async (t) => {
  t.mock.method(nestApiClient, 'getValrepBrokers', async () => {
    const err = new Error('No se pudo obtener la lista filtrada de productores para el producto EMB');
    err.code = 'BROKERS_FILTER_UNAVAILABLE';
    err.httpStatus = 502;
    throw err;
  });
  t.mock.method(patrimonialClient, 'fetchCurrentBcvUsdRate', async () => 935.4819);
  const quote = t.mock.method(patrimonialClient, 'quoteGeneralRisks', async () => ({ mprima: 100, mprimaext: 1, ptasa: 100 }));
  const emit = t.mock.method(patrimonialClient, 'createEmissionGeneralRisk', async () => ({ cnpoliza: 'P1' }));

  const res = fakeRes();
  await handleEmit(embEmitRequest('207'), res);

  assert.equal(res.statusCode, 502);
  assert.equal(res.body.code, 'BROKERS_FILTER_UNAVAILABLE');
  assert.equal(res.body.stage, 'emit');
  assert.equal(quote.mock.callCount(), 0);
  assert.equal(emit.mock.callCount(), 0);
});

test('handleEmit EMB sin selección aplicada: no consulta la lista ni bloquea al productor del JWT', async (t) => {
  const sinSeleccion = [
    { name: 'marketplace 80080', nexusMetadata: { origen: 'marketplace', cproductor: '80080', cproducto: 'EMB' } },
    { name: 'backoffice interno 80080 sin elegir', nexusMetadata: { origen: 'backoffice', crol: 1, cproductor: '80080', cproducto: 'EMB' } },
    { name: 'productor logueado', nexusMetadata: { origen: 'backoffice', crol: 3, cproductor: '348', centidad: 'P', citem: '348', cproducto: 'EMB' } },
  ];
  const brokers = t.mock.method(nestApiClient, 'getValrepBrokers', async () => [{ code: 207, label: 'NAMIAS MEZA, PEDRO' }]);
  t.mock.method(patrimonialClient, 'fetchCurrentBcvUsdRate', async () => 935.4819);
  t.mock.method(patrimonialClient, 'quoteGeneralRisks', async () => ({ mprima: 93548.19, mprimaext: 100, ptasa: 935.4819 }));
  t.mock.method(patrimonialClient, 'createEmissionGeneralRisk', async () => ({
    status: true, cnpoliza: 'P1', lapso: 2026, mes: 12,
  }));

  for (const c of sinSeleccion) {
    const res = fakeRes();
    await handleEmit({
      nexusMetadata: c.nexusMetadata,
      query: {},
      body: {
        state: {
          tomador: { tipoDoc: 'V', identificacion: '123' },
          selectedPlan: { cplan: 'EMB1' },
          cramo: 28,
          metadataCanal: { cproducto: 'EMB' },
        },
      },
    }, res);
    assert.notEqual(res.statusCode, 403, c.name);
    assert.equal(res.statusCode, 201, c.name);
  }
  assert.equal(brokers.mock.callCount(), 0);
});

test('handleEmit EMB: permite continuar cuando el productor esta en la lista filtrada', async (t) => {
  t.mock.method(nestApiClient, 'getValrepBrokers', async () => [{ code: 207, label: 'NAMIAS MEZA, PEDRO' }]);
  t.mock.method(patrimonialClient, 'fetchCurrentBcvUsdRate', async () => 935.4819);
  const quote = t.mock.method(patrimonialClient, 'quoteGeneralRisks', async () => ({ mprima: 93548.19, mprimaext: 100, ptasa: 935.4819 }));
  const emit = t.mock.method(patrimonialClient, 'createEmissionGeneralRisk', async () => ({
    status: true, cnpoliza: 'P1', lapso: 2026, mes: 12,
  }));

  const res = fakeRes();
  await handleEmit(embEmitRequest('207'), res);

  assert.equal(res.statusCode, 201);
  assert.equal(res.body.cnpoliza, 'P1');
  assert.equal(quote.mock.callCount(), 1);
  const quoteArgs = quote.mock.calls[0].arguments[0];
  assert.equal(quoteArgs.ptasamon, 935.4819);
  assert.equal(quoteArgs.cproductor, '207');
  assert.equal(emit.mock.callCount(), 1);
});

test('isEmbarcacionesFlow: cliente que omite cproducto en state no evade productor EMB ni recaudos > 200', async (t) => {
  const brokers = t.mock.method(nestApiClient, 'getValrepBrokers', async () => [{ code: 207, label: 'NAMIAS MEZA, PEDRO' }]);
  t.mock.method(patrimonialClient, 'fetchCurrentBcvUsdRate', async () => 935.4819);
  const emit = t.mock.method(patrimonialClient, 'createEmissionGeneralRisk', async () => ({ cnpoliza: 'P-NEVER' }));

  // Caso 1: JWT con cproducto: 'EMB' omitiendo state.metadataCanal.cproducto y state.selectedPlan.cproducto
  t.mock.method(patrimonialClient, 'quoteGeneralRisks', async () => ({
    mprima: 233870.48,
    mprimaext: 250,
    ptasa: 935.4819,
  }));
  const resJwtBroker = fakeRes();
  await handleEmit({
    nexusMetadata: { origen: 'backoffice', crol: 1, cproductor: '80080', cproducto: 'EMB' },
    query: {},
    body: {
      state: {
        tomador: { tipoDoc: 'V', identificacion: '123' },
        selectedPlan: { cplan: 'PLANX' },
        cramo: 28,
        metadataCanal: { productorSeleccionado: true, cproductor: '348', centidad: 'P', citem: '348' },
      },
    },
  }, resJwtBroker);
  assert.equal(resJwtBroker.statusCode, 403);
  assert.equal(resJwtBroker.body.code, 'PRODUCTOR_NOT_ALLOWED_FOR_PRODUCT');

  const resJwtDocs = fakeRes();
  await handleEmit({
    nexusMetadata: { origen: 'marketplace', cproductor: '80080', cproducto: 'EMB' },
    query: {},
    body: {
      state: {
        tomador: { tipoDoc: 'V', identificacion: '123' },
        selectedPlan: { cplan: 'PLANX' },
        cramo: 28,
        metadataCanal: {},
      },
    },
  }, resJwtDocs);
  assert.equal(resJwtDocs.statusCode, 400);
  assert.equal(resJwtDocs.body.code, 'MISSING_REQUIRED_DOCS');

  // Caso 2: plan ER1 / EMB1 sin cproducto en JWT ni en state
  for (const cplan of ['ER1', 'EMB1']) {
    const resPlanBroker = fakeRes();
    await handleEmit({
      nexusMetadata: { origen: 'backoffice', crol: 1, cproductor: '80080' },
      query: {},
      body: {
        state: {
          tomador: { tipoDoc: 'V', identificacion: '123' },
          selectedPlan: { cplan },
          cramo: 28,
          metadataCanal: { productorSeleccionado: true, cproductor: '348', centidad: 'P', citem: '348' },
        },
      },
    }, resPlanBroker);
    assert.equal(resPlanBroker.statusCode, 403, cplan);
    assert.equal(resPlanBroker.body.code, 'PRODUCTOR_NOT_ALLOWED_FOR_PRODUCT', cplan);

    const resPlanDocs = fakeRes();
    await handleEmit({
      nexusMetadata: { origen: 'marketplace', cproductor: '80080' },
      query: {},
      body: {
        state: {
          tomador: { tipoDoc: 'V', identificacion: '123' },
          selectedPlan: { cplan },
          cramo: 28,
          metadataCanal: {},
        },
      },
    }, resPlanDocs);
    assert.equal(resPlanDocs.statusCode, 400, cplan);
    assert.equal(resPlanDocs.body.code, 'MISSING_REQUIRED_DOCS', cplan);
  }

  // Caso 3: cotizacion.coberturas[].cproducto === 'EMB' (plan no reconocido en regex y sin cproducto en JWT/state)
  t.mock.method(patrimonialClient, 'quoteGeneralRisks', async () => ({
    mprima: 233870.48,
    mprimaext: 250,
    ptasa: 935.4819,
    coberturas: [{ xcobertura: 'RC Embarcacion', cproducto: 'EMB', mprima: 233870.48, mprimaext: 250 }],
  }));
  const resCotBroker = fakeRes();
  await handleEmit({
    nexusMetadata: { origen: 'backoffice', crol: 1, cproductor: '80080' },
    query: {},
    body: {
      state: {
        tomador: { tipoDoc: 'V', identificacion: '123' },
        selectedPlan: { cplan: 'MARINO1' },
        cramo: 28,
        metadataCanal: { productorSeleccionado: true, cproductor: '348', centidad: 'P', citem: '348' },
      },
    },
  }, resCotBroker);
  assert.equal(resCotBroker.statusCode, 403);
  assert.equal(resCotBroker.body.code, 'PRODUCTOR_NOT_ALLOWED_FOR_PRODUCT');

  const resCotDocs = fakeRes();
  await handleEmit({
    nexusMetadata: { origen: 'marketplace', cproductor: '80080' },
    query: {},
    body: {
      state: {
        tomador: { tipoDoc: 'V', identificacion: '123' },
        selectedPlan: { cplan: 'MARINO1' },
        cramo: 28,
        metadataCanal: {},
      },
    },
  }, resCotDocs);
  assert.equal(resCotDocs.statusCode, 400);
  assert.equal(resCotDocs.body.code, 'MISSING_REQUIRED_DOCS');

  assert.equal(brokers.mock.callCount(), 4);
  assert.equal(emit.mock.callCount(), 0);

  // Con JWT verificado no-EMB, state.metadataCanal.cproducto='EMB' no activa el fallback de cliente.
  assert.equal(
    isEmbarcacionesFlow(
      { metadataCanal: { cproducto: 'EMB' }, selectedPlan: { cplan: 'PAT1' } },
      { nexusMetadata: { origen: 'backoffice', cproducto: '89' } },
      null,
      'PAT1',
    ),
    false,
  );
  // Sin JWT (modo standalone/local), mantiene el fallback a state.
  assert.equal(
    isEmbarcacionesFlow(
      { metadataCanal: { cproducto: 'EMB' }, selectedPlan: { cplan: 'PAT1' } },
      { nexusMetadata: {} },
      null,
      'PAT1',
    ),
    true,
  );
});
