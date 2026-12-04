/**
 * Verifica que las cotizaciones patrimoniales (Riesgos Generales / Embarcaciones)
 * resuelvan la tasa BCV USD vigente en nest-api cuando no viene ptasamon explícito,
 * rechacen fallos de BCV (503) o tasas heredadas inconsistentes (409), y que
 * aggregateQuoteData nunca devuelva ptasa=1 artificial.
 */
process.env.NEST_AUTH_USE_TOKEN = 'false';
process.env.NEST_API_URL = 'http://nest-api.test';
process.env.CROL_PRODUCTOR = '3,7';

const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const patrimonialClient = require('../src/services/patrimonialClient');
const { handleQuote, handleEmit } = require('../src/routes/patrimonial');

const { aggregateQuoteData, quoteGeneralRisks } = patrimonialClient;

function fakeRes() {
  return {
    statusCode: 200,
    body: undefined,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

async function withMockedAxios({ onGet, onPost }, fn) {
  const origGet = axios.get;
  const origPost = axios.post;
  axios.get = onGet || (async (url) => { throw new Error(`Unexpected GET ${url}`); });
  axios.post = onPost || (async (url) => { throw new Error(`Unexpected POST ${url}`); });
  try {
    return await fn();
  } finally {
    axios.get = origGet;
    axios.post = origPost;
  }
}

test('aggregateQuoteData: deriva ptasa desde mprima / mprimaext si no hay fallback ni row.ptasa', () => {
  const res = aggregateQuoteData([
    { xcobertura: 'RC', mprima: 112257.83, mprimaext: 120, msumaasegext: 50000 },
  ]);
  assert.equal(res.mprima, 112257.83);
  assert.equal(res.mprimaext, 120);
  assert.equal(res.ptasa, 935.4819);
});

test('aggregateQuoteData: respeta row.ptasa incluso sin ptasamonFallback', () => {
  const res = aggregateQuoteData([
    { xcobertura: 'RC', mprima: 112257.83, mprimaext: 120, ptasa: 935.4819 },
  ]);
  assert.equal(res.ptasa, 935.4819);
});

test('aggregateQuoteData: usa ptasamonFallback positivo cuando las filas no traen ptasa', () => {
  const res = aggregateQuoteData(
    [{ xcobertura: 'RC', mprima: 112257.83, mprimaext: 120 }],
    935.4819,
  );
  assert.equal(res.ptasa, 935.4819);
});

test('aggregateQuoteData: objeto pre-calculado deriva ptasa si no viene informada', () => {
  const res = aggregateQuoteData({ mprima: 112257.83, mprimaext: 120, sumaAsegurada: 50000 });
  assert.equal(res.ptasa, 935.4819);
});

test('aggregateQuoteData: objeto pre-calculado conserva ptasa de cobertura en primas pequenas', () => {
  const res = aggregateQuoteData({
    mprima: 9.35,
    mprimaext: 0.01,
    coberturas: [{ xcobertura: 'RC', mprima: 9.35, mprimaext: 0.01, ptasa: 935.4819 }],
  });
  assert.equal(res.ptasa, 935.4819);
});

test('aggregateQuoteData: rawData nulo devuelve ptasa=0 (no 1 artificial)', () => {
  const res = aggregateQuoteData(null);
  assert.equal(res.ptasa, 0);
  assert.equal(res.mprima, 0);
  assert.equal(res.mprimaext, 0);
});

test('quoteGeneralRisks: sin ptasamon consulta /api/v1/moneda/tasa-bcv y envia tasa real', async () => {
  const gets = [];
  let postedBody = null;

  const res = await withMockedAxios(
    {
      onGet: async (url) => {
        gets.push(url);
        return {
          status: 200,
          headers: {},
          data: { status: true, data: { ptasa: 935.4819, fecha: '2026-12-04', source: 'mavamoneda' } },
        };
      },
      onPost: async (url, body) => {
        assert.equal(url, 'http://nest-api.test/api/v1/partner/starter/patrimonial/quote');
        postedBody = body;
        return {
          status: 200,
          headers: {},
          data: {
            status: true,
            data: [{ xcobertura: 'RC', mprima: 112257.83, mprimaext: 120, msumaasegext: 50000 }],
          },
        };
      },
    },
    () => quoteGeneralRisks({ cramo: 20, cplan: 'RCE9', cproductor: '207', centidad: 'P', citem: '207' }),
  );

  assert.equal(gets.length, 1);
  assert.match(gets[0], /^http:\/\/nest-api\.test\/api\/v1\/moneda\/tasa-bcv\?fecha=\d{4}-\d{2}-\d{2}$/);
  assert.equal(postedBody.ptasamon, 935.4819);
  assert.equal(res.ptasa, 935.4819);
  assert.equal(res.mprima, 112257.83);
  assert.equal(res.mprimaext, 120);
});

test('quoteGeneralRisks: si moneda/tasa-bcv responde 404 (feriado), usa fallback reaseguro/tasa-bcv', async () => {
  const gets = [];
  let postedBody = null;

  const res = await withMockedAxios(
    {
      onGet: async (url) => {
        gets.push(url);
        if (url.includes('/api/v1/moneda/tasa-bcv')) {
          return { status: 404, headers: {}, data: { status: false, message: 'No encontrada' } };
        }
        return {
          status: 200,
          headers: {},
          data: { moneda: 'USD', tasa: 935.4819, fecha: '2026-12-05', fechaTasa: '2026-12-04' },
        };
      },
      onPost: async (_url, body) => {
        postedBody = body;
        return {
          status: 200,
          headers: {},
          data: {
            status: true,
            data: [{ xcobertura: 'RC', mprima: 112257.83, mprimaext: 120, msumaasegext: 50000 }],
          },
        };
      },
    },
    () => quoteGeneralRisks({ cramo: 20, cplan: 'RCE9' }),
  );

  assert.equal(gets.length, 2);
  assert.match(gets[1], /^http:\/\/nest-api\.test\/api\/v1\/reaseguro\/tasa-bcv\?fecha=\d{4}-\d{2}-\d{2}&moneda=USD$/);
  assert.equal(postedBody.ptasamon, 935.4819);
  assert.equal(res.ptasa, 935.4819);
});

test('quoteGeneralRisks: si moneda/tasa-bcv lanza ECONNABORTED, intenta reaseguro/tasa-bcv', async () => {
  const gets = [];
  let postedBody = null;

  const res = await withMockedAxios(
    {
      onGet: async (url) => {
        gets.push(url);
        if (url.includes('/api/v1/moneda/tasa-bcv')) {
          const timeoutErr = new Error('timeout of 4000ms exceeded');
          timeoutErr.code = 'ECONNABORTED';
          throw timeoutErr;
        }
        return {
          status: 200,
          headers: {},
          data: { moneda: 'USD', tasa: 935.4819, fecha: '2026-12-04', fechaTasa: '2026-12-04' },
        };
      },
      onPost: async (_url, body) => {
        postedBody = body;
        return {
          status: 200,
          headers: {},
          data: {
            status: true,
            data: [{ xcobertura: 'RC', mprima: 112257.83, mprimaext: 120 }],
          },
        };
      },
    },
    () => quoteGeneralRisks({ cramo: 20, cplan: 'RCE9' }),
  );

  assert.equal(gets.length, 2);
  assert.equal(postedBody.ptasamon, 935.4819);
  assert.equal(res.ptasa, 935.4819);
});

test('quoteGeneralRisks: con ptasamon explicito no consulta BCV y respeta el valor enviado', async () => {
  let getCalls = 0;
  let postedBody = null;

  const res = await withMockedAxios(
    {
      onGet: async () => {
        getCalls += 1;
        return { status: 200, headers: {}, data: { ptasa: 999 } };
      },
      onPost: async (_url, body) => {
        postedBody = body;
        return {
          status: 200,
          headers: {},
          data: {
            status: true,
            data: [{ xcobertura: 'RC', mprima: 112257.83, mprimaext: 120 }],
          },
        };
      },
    },
    () => quoteGeneralRisks({ cramo: 20, cplan: 'RCE9', ptasamon: 935.4819 }),
  );

  assert.equal(getCalls, 0);
  assert.equal(postedBody.ptasamon, 935.4819);
  assert.equal(res.ptasa, 935.4819);
});

test('quoteGeneralRisks: si ambos endpoints BCV fallan, rechaza con 503 BCV_RATE_UNAVAILABLE sin enviar POST', async () => {
  let postCalls = 0;

  await assert.rejects(
    () => withMockedAxios(
      {
        onGet: async () => ({ status: 500, headers: {}, data: { message: 'Error BCV' } }),
        onPost: async () => {
          postCalls += 1;
          return { status: 200, headers: {}, data: { status: true, data: [] } };
        },
      },
      () => quoteGeneralRisks({ cramo: 20, cplan: 'RCE9' }),
    ),
    (err) => {
      assert.equal(err.code, 'BCV_RATE_UNAVAILABLE');
      assert.equal(err.httpStatus, 503);
      return true;
    },
  );

  assert.equal(postCalls, 0);
});

test('handleQuote y handleEmit: si BCV falla, responden 503 BCV_RATE_UNAVAILABLE sin emitir', async () => {
  let postCalls = 0;

  await withMockedAxios(
    {
      onGet: async () => ({ status: 503, headers: {}, data: { message: 'BCV down' } }),
      onPost: async () => {
        postCalls += 1;
        return { status: 200, headers: {}, data: { status: true, data: [] } };
      },
    },
    async () => {
      const qRes = fakeRes();
      await handleQuote(
        { nexusMetadata: { origen: 'backoffice', crol: 1, cproductor: '80080' }, query: {}, body: { cplan: 'RCE9', cramo: 20 } },
        qRes,
      );
      assert.equal(qRes.statusCode, 503);
      assert.equal(qRes.body.code, 'BCV_RATE_UNAVAILABLE');

      const eRes = fakeRes();
      await handleEmit(
        {
          nexusMetadata: { origen: 'backoffice', crol: 1, cproductor: '80080' },
          query: {},
          body: { state: { tomador: { tipoDoc: 'V', identificacion: '123' }, selectedPlan: { cplan: 'RCE9' }, cramo: 20 } },
        },
        eRes,
      );
      assert.equal(eRes.statusCode, 503);
      assert.equal(eRes.body.code, 'BCV_RATE_UNAVAILABLE');
    },
  );

  assert.equal(postCalls, 0);
});

test('handleEmit: rechaza con 409 STALE_QUOTE_RATE una cotizacion heredada con ptasa=1 inconsistente', async () => {
  const origQuote = patrimonialClient.quoteGeneralRisks;
  const origEmit = patrimonialClient.createEmissionGeneralRisk;
  let quoteCalls = 0;
  let emitCalls = 0;

  patrimonialClient.quoteGeneralRisks = async () => { quoteCalls += 1; return {}; };
  patrimonialClient.createEmissionGeneralRisk = async () => { emitCalls += 1; return {}; };

  try {
    const res = fakeRes();
    await handleEmit(
      {
        nexusMetadata: { origen: 'backoffice', crol: 1, cproductor: '80080' },
        query: {},
        body: {
          state: {
            tomador: { tipoDoc: 'V', identificacion: '123' },
            selectedPlan: { cplan: 'RCE9' },
            cramo: 20,
            quote: { mprima: 60000, mprimaext: 120, ptasa: 1 },
          },
        },
      },
      res,
    );

    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, 'STALE_QUOTE_RATE');
    assert.equal(quoteCalls, 0);
    assert.equal(emitCalls, 0);
  } finally {
    patrimonialClient.quoteGeneralRisks = origQuote;
    patrimonialClient.createEmissionGeneralRisk = origEmit;
  }
});

test('handleEmit: conserva tasa explicita coherente en state.quote', async () => {
  const origQuote = patrimonialClient.quoteGeneralRisks;
  let capturedArgs = null;

  patrimonialClient.quoteGeneralRisks = async (args) => {
    capturedArgs = args;
    const err = new Error('stub');
    err.httpStatus = 599;
    throw err;
  };

  try {
    const res = fakeRes();
    await handleEmit(
      {
        nexusMetadata: { origen: 'backoffice', crol: 1, cproductor: '80080' },
        query: {},
        body: {
          state: {
            tomador: { tipoDoc: 'V', identificacion: '123' },
            selectedPlan: { cplan: 'RCE9' },
            cramo: 20,
            quote: { mprima: 112257.83, mprimaext: 120, ptasa: 935.4819 },
          },
        },
      },
      res,
    );

    assert.equal(capturedArgs.ptasamon, 935.4819);
  } finally {
    patrimonialClient.quoteGeneralRisks = origQuote;
  }
});

test('handleQuote: ignora ptasa=1 y state.ptasamon=1 heredados inconsistentes y recotiza con BCV', async () => {
  const gets = [];
  let postedBody = null;

  await withMockedAxios(
    {
      onGet: async (url) => {
        gets.push(url);
        return {
          status: 200,
          headers: {},
          data: { status: true, data: { ptasa: 935.4819, fecha: '2026-12-04' } },
        };
      },
      onPost: async (_url, body) => {
        postedBody = body;
        return {
          status: 200,
          headers: {},
          data: {
            status: true,
            data: [{ xcobertura: 'RC', mprima: 112257.83, mprimaext: 120 }],
          },
        };
      },
    },
    async () => {
      const res = fakeRes();
      await handleQuote(
        {
          nexusMetadata: { origen: 'backoffice', crol: 1, cproductor: '80080' },
          query: {},
          body: {
            cplan: 'RCE9',
            cramo: 20,
            state: {
              ptasamon: 1,
              quote: { mprima: 60000, mprimaext: 120, ptasa: 1 },
            },
          },
        },
        res,
      );
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.ptasa, 935.4819);
    },
  );

  assert.equal(gets.length, 1);
  assert.equal(postedBody.ptasamon, 935.4819);
});

test('handleQuote: rechaza ptasamon booleano (true) y si BCV falla responde 503 sin enviar POST', async () => {
  let postCalls = 0;

  await withMockedAxios(
    {
      onGet: async () => ({ status: 503, headers: {}, data: { message: 'BCV down' } }),
      onPost: async () => {
        postCalls += 1;
        return { status: 200, headers: {}, data: { status: true, data: [] } };
      },
    },
    async () => {
      const res = fakeRes();
      await handleQuote(
        {
          nexusMetadata: { origen: 'backoffice', crol: 1, cproductor: '80080' },
          query: {},
          body: { cplan: 'RCE9', cramo: 20, ptasamon: true },
        },
        res,
      );
      assert.equal(res.statusCode, 503);
      assert.equal(res.body.code, 'BCV_RATE_UNAVAILABLE');
    },
  );

  assert.equal(postCalls, 0);
});

test('fetchCurrentBcvUsdRate: acota la espera de renovacion de token dentro del presupuesto', async () => {
  const prevAuth = process.env.NEST_AUTH_USE_TOKEN;
  const prevKey = process.env.NEST_API_KEY;
  const prevTimeout = process.env.LAMUNDIAL_TIMEOUT_MS;

  process.env.NEST_AUTH_USE_TOKEN = 'true';
  process.env.NEST_API_KEY = 'test-key-for-budget';
  process.env.LAMUNDIAL_TIMEOUT_MS = '120';

  let releaseAuth;
  const authDone = new Promise((resolve) => { releaseAuth = resolve; });

  try {
    const t0 = Date.now();
    const rate = await withMockedAxios(
      {
        onPost: async (url) => {
          assert.match(url, /\/api\/v1\/auth\/token$/);
          await authDone;
          return {
            status: 200,
            headers: {},
            data: { access_token: 'late-tok', refresh_token: 'late-ref', expires_in: 900 },
          };
        },
      },
      () => patrimonialClient.fetchCurrentBcvUsdRate('http://nest-api.test'),
    );
    const elapsed = Date.now() - t0;

    assert.equal(rate, 0);
    assert.ok(elapsed < 1000, `esperaba corte acotado (<1000ms), tardo ${elapsed}ms`);
  } finally {
    releaseAuth();
    // Esperar a que la promesa compartida de token drene limpiamente
    await new Promise((r) => setTimeout(r, 20));
    process.env.NEST_AUTH_USE_TOKEN = prevAuth;
    if (prevKey === undefined) delete process.env.NEST_API_KEY;
    else process.env.NEST_API_KEY = prevKey;
    if (prevTimeout === undefined) delete process.env.LAMUNDIAL_TIMEOUT_MS;
    else process.env.LAMUNDIAL_TIMEOUT_MS = prevTimeout;
  }
});

test('cotizacion heredada con ptasa=1 y mprima=0 o coberturas sin Bs: recotiza con BCV y bloquea emision con 409', async () => {
  const legacyStates = [
    {
      name: 'precalculado con mprima=0',
      ptasamon: 1,
      quote: { mprima: 0, mprimaext: 120, ptasa: 1 },
    },
    {
      name: 'arreglo sintetizado con coberturas mprima=0',
      ptasamon: 1,
      quote: { mprima: 120, mprimaext: 120, ptasa: 1, coberturas: [{ xcobertura: 'RC', mprima: 0, mprimaext: 120 }] },
    },
  ];

  for (const legacy of legacyStates) {
    const gets = [];
    const posts = [];

    await withMockedAxios(
      {
        onGet: async (url) => {
          gets.push(url);
          return {
            status: 200,
            headers: {},
            data: { status: true, data: { ptasa: 935.4819, fecha: '2026-12-04' } },
          };
        },
        onPost: async (url, body) => {
          posts.push({ url, body });
          return {
            status: 200,
            headers: {},
            data: {
              status: true,
              data: [{ xcobertura: 'RC', mprima: 112257.83, mprimaext: 120 }],
            },
          };
        },
      },
      async () => {
        const qRes = fakeRes();
        await handleQuote(
          {
            nexusMetadata: { origen: 'backoffice', crol: 1, cproductor: '80080' },
            query: {},
            body: { cplan: 'RCE9', cramo: 20, state: legacy },
          },
          qRes,
        );
        assert.equal(qRes.statusCode, 200, legacy.name);
        assert.equal(qRes.body.ptasa, 935.4819, legacy.name);
        assert.equal(gets.length, 1, legacy.name);
        assert.equal(posts.length, 1, legacy.name);
        assert.equal(posts[0].body.ptasamon, 935.4819, legacy.name);

        const eRes = fakeRes();
        await handleEmit(
          {
            nexusMetadata: { origen: 'backoffice', crol: 1, cproductor: '80080' },
            query: {},
            body: {
              state: {
                tomador: { tipoDoc: 'V', identificacion: '123' },
                selectedPlan: { cplan: 'RCE9' },
                cramo: 20,
                ...legacy,
              },
            },
          },
          eRes,
        );
        assert.equal(eRes.statusCode, 409, legacy.name);
        assert.equal(eRes.body.code, 'STALE_QUOTE_RATE', legacy.name);
        // Cero POST adicionales al intentar emitir
        assert.equal(posts.length, 1, legacy.name);
      },
    );
  }
});
