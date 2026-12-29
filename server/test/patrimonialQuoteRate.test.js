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

/** Misma fecha de referencia (America/Caracas) que usa fetchCurrentBcvUsdRate. */
function todayCaracas() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Caracas' }).format(new Date());
}

function shiftDays(ymd, delta) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) + delta * 86_400_000).toISOString().slice(0, 10);
}

function fechaFromUrl(url) {
  return new URL(url).searchParams.get('fecha');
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

test('quoteGeneralRisks: si moneda/tasa-bcv responde 404 (feriado) hoy y en el lookback, usa fallback reaseguro/tasa-bcv', async () => {
  const gets = [];
  let postedBody = null;
  const today = todayCaracas();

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
          data: { moneda: 'USD', tasa: 935.4819, fecha: today, fechaTasa: shiftDays(today, -1) },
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

  // hoy + 5 días de lookback en moneda/tasa-bcv, luego el respaldo reaseguro/tasa-bcv
  assert.equal(gets.length, 7);
  const monedaFechas = gets.slice(0, 6).map((u) => {
    assert.match(u, /\/api\/v1\/moneda\/tasa-bcv\?fecha=/);
    return fechaFromUrl(u);
  });
  assert.deepEqual(monedaFechas, [0, 1, 2, 3, 4, 5].map((n) => shiftDays(today, -n)));
  assert.match(gets[6], /^http:\/\/nest-api\.test\/api\/v1\/reaseguro\/tasa-bcv\?fecha=\d{4}-\d{2}-\d{2}&moneda=USD$/);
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
          data: { moneda: 'USD', tasa: 935.4819, fecha: todayCaracas(), fechaTasa: todayCaracas() },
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

test('handleEmit: tasa del cliente dentro de tolerancia emite con la tasa BCV vigente del servidor', async () => {
  const origQuote = patrimonialClient.quoteGeneralRisks;
  const origFetch = patrimonialClient.fetchCurrentBcvUsdRate;
  const origFind = patrimonialClient.findRecentBcvUsdRateMatching;
  let capturedArgs = null;
  let lookbackCalls = 0;

  patrimonialClient.fetchCurrentBcvUsdRate = async () => 936.2;
  patrimonialClient.findRecentBcvUsdRateMatching = async () => { lookbackCalls += 1; return 0; };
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

    // 935.4819 vs 936.2 difiere < 0.5%: no bloquea, pero cotiza con la tasa del servidor.
    assert.equal(capturedArgs.ptasamon, 936.2);
    // Dentro de tolerancia no se consultan tasas de días previos.
    assert.equal(lookbackCalls, 0);
  } finally {
    patrimonialClient.quoteGeneralRisks = origQuote;
    patrimonialClient.fetchCurrentBcvUsdRate = origFetch;
    patrimonialClient.findRecentBcvUsdRateMatching = origFind;
  }
});

test('handleEmit: tasa del cliente manipulada (sin coincidencia en días previos) o inválida responde 409 STALE_QUOTE_RATE sin cotizar ni emitir', async () => {
  const origQuote = patrimonialClient.quoteGeneralRisks;
  const origEmit = patrimonialClient.createEmissionGeneralRisk;
  const origFetch = patrimonialClient.fetchCurrentBcvUsdRate;
  let quoteCalls = 0;
  let emitCalls = 0;

  patrimonialClient.fetchCurrentBcvUsdRate = async () => 935.4819;
  patrimonialClient.quoteGeneralRisks = async () => { quoteCalls += 1; return {}; };
  patrimonialClient.createEmissionGeneralRisk = async () => { emitCalls += 1; return {}; };

  const cases = [
    { name: 'quote.ptasa manipulada (10)', quote: { mprima: 1200, mprimaext: 120, ptasa: 10 } },
    { name: 'quote.ptasa sin coincidencia en días previos (900)', quote: { mprima: 108000, mprimaext: 120, ptasa: 900 } },
    { name: 'state.ptasamon manipulada', ptasamon: 500 },
    { name: 'quote.ptasa no numérica', quote: { mprima: 112257.83, mprimaext: 120, ptasa: 'abc' } },
    { name: 'quote.ptasa en notación no canónica', quote: { mprima: 112257.83, mprimaext: 120, ptasa: '9.354819e2' } },
    { name: 'quote.ptasa booleana', quote: { mprima: 112257.83, mprimaext: 120, ptasa: true } },
  ];

  try {
    await withMockedAxios(
      {
        // Todos los días previos publican la misma tasa oficial: ninguna coincide con la manipulada.
        onGet: async (url) => {
          assert.match(url, /\/api\/v1\/moneda\/tasa-bcv\?fecha=/);
          return { status: 200, headers: {}, data: { status: true, data: { ptasa: 935.4819 } } };
        },
      },
      async () => {
        for (const c of cases) {
          const res = fakeRes();
          const state = {
            tomador: { tipoDoc: 'V', identificacion: '123' },
            selectedPlan: { cplan: 'RCE9' },
            cramo: 20,
          };
          if (c.quote) state.quote = c.quote;
          if (c.ptasamon != null) state.ptasamon = c.ptasamon;
          await handleEmit(
            { nexusMetadata: { origen: 'backoffice', crol: 1, cproductor: '80080' }, query: {}, body: { state } },
            res,
          );
          assert.equal(res.statusCode, 409, c.name);
          assert.equal(res.body.code, 'STALE_QUOTE_RATE', c.name);
          assert.equal(res.body.stage, 'emit', c.name);
        }
      },
    );
    assert.equal(quoteCalls, 0);
    assert.equal(emitCalls, 0);
  } finally {
    patrimonialClient.quoteGeneralRisks = origQuote;
    patrimonialClient.createEmissionGeneralRisk = origEmit;
    patrimonialClient.fetchCurrentBcvUsdRate = origFetch;
  }
});

test('handleEmit: tasa del cliente igual a la oficial de ayer (pago tras cruzar de día) emite con la tasa oficial de ayer', async (t) => {
  const today = todayCaracas();
  const yesterday = shiftDays(today, -1);
  const gets = [];
  t.mock.method(patrimonialClient, 'fetchCurrentBcvUsdRate', async () => 950.1234);
  t.mock.method(axios, 'get', async (url) => {
    gets.push(url);
    if (fechaFromUrl(url) === yesterday) {
      return { status: 200, headers: {}, data: { status: true, data: { ptasa: 935.4819 } } };
    }
    return { status: 404, headers: {}, data: { status: false } };
  });
  const quote = t.mock.method(patrimonialClient, 'quoteGeneralRisks', async () => ({
    mprima: 112257.83, mprimaext: 120, ptasa: 935.4819, coberturas: [],
  }));
  const emit = t.mock.method(patrimonialClient, 'createEmissionGeneralRisk', async () => ({
    status: true, cnpoliza: 'P1', lapso: 2026, mes: 12,
  }));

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
          // 935.2 está dentro de 0.5% de la oficial de ayer: se emite con la OFICIAL, no con el valor del cliente.
          quote: { mprima: 112224, mprimaext: 120, ptasa: 935.2 },
        },
      },
    },
    res,
  );

  assert.equal(res.statusCode, 201);
  assert.equal(quote.mock.callCount(), 1);
  assert.equal(quote.mock.calls[0].arguments[0].ptasamon, 935.4819);
  assert.equal(emit.mock.callCount(), 1);
  assert.deepEqual(gets.map(fechaFromUrl), [yesterday]);
});

test('handleEmit: varias tasas del cliente que resuelven a tasas oficiales distintas responden 409', async (t) => {
  const yesterday = shiftDays(todayCaracas(), -1);
  t.mock.method(patrimonialClient, 'fetchCurrentBcvUsdRate', async () => 950.1234);
  t.mock.method(axios, 'get', async (url) => (fechaFromUrl(url) === yesterday
    ? { status: 200, headers: {}, data: { status: true, data: { ptasa: 935.4819 } } }
    : { status: 404, headers: {}, data: { status: false } }));
  const quote = t.mock.method(patrimonialClient, 'quoteGeneralRisks', async () => ({}));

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
          ptasamon: 950.1234,
        },
      },
    },
    res,
  );

  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'STALE_QUOTE_RATE');
  assert.equal(quote.mock.callCount(), 0);
});

test('findRecentBcvUsdRateMatching: salta días previos con 404 o error y encuentra el siguiente que coincide', async () => {
  const today = todayCaracas();
  const gets = [];

  const rate = await withMockedAxios(
    {
      onGet: async (url) => {
        gets.push(url);
        const fecha = fechaFromUrl(url);
        if (fecha === shiftDays(today, -1)) return { status: 404, headers: {}, data: { status: false } };
        if (fecha === shiftDays(today, -2)) throw new Error('socket hang up');
        if (fecha === shiftDays(today, -3)) return { status: 200, headers: {}, data: { status: true, data: { ptasa: '930.5' } } };
        throw new Error(`Unexpected GET ${url}`);
      },
    },
    () => patrimonialClient.findRecentBcvUsdRateMatching(931, { tolerance: 0.005, base: 'http://nest-api.test' }),
  );

  assert.equal(rate, 930.5);
  assert.deepEqual(gets.map(fechaFromUrl), [1, 2, 3].map((n) => shiftDays(today, -n)));
  assert.ok(gets.every((u) => u.startsWith('http://nest-api.test/api/v1/moneda/tasa-bcv?fecha=')));

  // Sin coincidencia en el lookback (p. ej. tasa 10) devuelve 0.
  const none = await withMockedAxios(
    { onGet: async () => ({ status: 200, headers: {}, data: { status: true, data: { ptasa: 935.4819 } } }) },
    () => patrimonialClient.findRecentBcvUsdRateMatching(10, { base: 'http://nest-api.test' }),
  );
  assert.equal(none, 0);
});

test('handleQuote: ignora body.ptasamon, body.ptasa y state.quote.ptasa enviados por el cliente y cotiza con BCV', async () => {
  const gets = [];
  let postedBody = null;

  await withMockedAxios(
    {
      onGet: async (url) => {
        gets.push(url);
        return {
          status: 200,
          headers: {},
          data: { status: true, data: { ptasa: 935.4819, fecha: todayCaracas() } },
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
            ptasamon: 2,
            ptasa: 3,
            state: { ptasamon: 4, quote: { mprima: 600, mprimaext: 120, ptasa: 5 } },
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

test('fetchCurrentBcvUsdRate: sin publicación hoy (404) ni ayer (200 sin tasa) usa el día hábil previo de moneda/tasa-bcv', async () => {
  const gets = [];
  const today = todayCaracas();

  const rate = await withMockedAxios(
    {
      onGet: async (url) => {
        gets.push(url);
        const fecha = fechaFromUrl(url);
        if (url.includes('/api/v1/moneda/tasa-bcv') && fecha === today) {
          return { status: 404, headers: {}, data: { status: false } };
        }
        if (url.includes('/api/v1/moneda/tasa-bcv') && fecha === shiftDays(today, -1)) {
          return { status: 200, headers: {}, data: { status: true, data: { ptasa: null } } };
        }
        if (url.includes('/api/v1/moneda/tasa-bcv') && fecha === shiftDays(today, -2)) {
          return { status: 200, headers: {}, data: { status: true, data: { ptasa: '930.5' } } };
        }
        throw new Error(`Unexpected GET ${url}`);
      },
    },
    () => patrimonialClient.fetchCurrentBcvUsdRate('http://nest-api.test'),
  );

  assert.equal(rate, 930.5);
  assert.equal(gets.length, 3);
  assert.ok(gets.every((u) => u.includes('/api/v1/moneda/tasa-bcv')));
});

test('fetchCurrentBcvUsdRate: si moneda/tasa-bcv responde 401 corta el lookback y usa reaseguro/tasa-bcv', async () => {
  const gets = [];
  const today = todayCaracas();

  const rate = await withMockedAxios(
    {
      onGet: async (url) => {
        gets.push(url);
        if (url.includes('/api/v1/moneda/tasa-bcv')) {
          return { status: 401, headers: {}, data: { message: 'Unauthorized' } };
        }
        return { status: 200, headers: {}, data: { moneda: 'USD', tasa: 935.4819, fechaTasa: shiftDays(today, -3) } };
      },
    },
    () => patrimonialClient.fetchCurrentBcvUsdRate('http://nest-api.test'),
  );

  assert.equal(rate, 935.4819);
  assert.equal(gets.length, 2);
  assert.match(gets[1], /\/api\/v1\/reaseguro\/tasa-bcv\?/);
});

test('fetchCurrentBcvUsdRate: descarta reaseguro/tasa-bcv con fechaTasa de más de 7 días o inválida', async () => {
  const today = todayCaracas();
  for (const fechaTasa of [shiftDays(today, -8), shiftDays(today, -30), shiftDays(today, 3), 'no-es-fecha']) {
    const rate = await withMockedAxios(
      {
        onGet: async (url) => {
          if (url.includes('/api/v1/moneda/tasa-bcv')) {
            return { status: 404, headers: {}, data: { status: false } };
          }
          return { status: 200, headers: {}, data: { moneda: 'USD', tasa: 935.4819, fechaTasa } };
        },
      },
      () => patrimonialClient.fetchCurrentBcvUsdRate('http://nest-api.test'),
    );
    assert.equal(rate, 0, String(fechaTasa));
  }

  // Límite: exactamente 7 días (fecha_tasa en snake_case) sigue siendo válida.
  const rate = await withMockedAxios(
    {
      onGet: async (url) => {
        if (url.includes('/api/v1/moneda/tasa-bcv')) {
          return { status: 404, headers: {}, data: { status: false } };
        }
        return { status: 200, headers: {}, data: { moneda: 'USD', tasa: 935.4819, fecha_tasa: shiftDays(today, -7) } };
      },
    },
    () => patrimonialClient.fetchCurrentBcvUsdRate('http://nest-api.test'),
  );
  assert.equal(rate, 935.4819);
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
