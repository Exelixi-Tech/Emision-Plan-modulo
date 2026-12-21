const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { getValrepBrokers } = require('../src/services/nestApiClient');

function stubPost(impl) {
  const orig = axios.post;
  const calls = [];
  axios.post = async (url, body, opts) => { calls.push({ url, opts }); return impl(url, body, opts); };
  return { calls, restore: () => { axios.post = orig; } };
}

test('productores: una sola llamada al nest-api, con apikey, y ordena por nombre', async () => {
  process.env.NEST_API_URL = 'http://nest.local';
  process.env.NEST_API_KEY = 'k-test';
  const s = stubPost(async () => ({
    status: 200,
    data: { data: { broker: [
      { cproductor: 1271, xproductor: 'ACUÑA , ALFREDO JOSE' },
      { cproductor: 5, xproductor: '  ' },
      { cproductor: 9, xproductor: 'BETA' },
    ] } },
  }));
  try {
    const items = await getValrepBrokers();
    assert.equal(s.calls.length, 1);
    assert.match(s.calls[0].url, /^http:\/\/nest\.local\/api\/v1\/valrep\/brokers$/);
    assert.ok(s.calls[0].opts.headers.apikey || s.calls[0].opts.headers.Authorization, 'debe ir autenticada');
    assert.deepEqual(items.map((i) => i.code), [1271, 9]);
  } finally { s.restore(); }
});

test('productores: si el nest-api rechaza (401) falla, sin caer a otro ambiente', async () => {
  process.env.NEST_API_URL = 'http://nest.local';
  const s = stubPost(async () => ({ status: 401, data: { message: 'Autenticación requerida' } }));
  try {
    await assert.rejects(() => getValrepBrokers(), (e) => e.response?.status === 401);
    assert.equal(s.calls.length, 1);
  } finally { s.restore(); }
});
