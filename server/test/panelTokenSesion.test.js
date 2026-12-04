/**
 * H3: GET /api/revision/panel-token acuñaba un JWT de mesa/parametrizador sin autenticación y con ?empresaId= libre.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');

const SECRET = 'jwt-secret-de-prueba-para-el-panel-0123456789';
const OLD = 'jwt-secret-anterior-del-iframe-de-sysip-012345';
process.env.JWT_SECRET = SECRET;
process.env.TENANT_TOKEN_SECRET = 'tenant-secret-de-prueba-con-32-caracteres!!';
process.env.NEXUS_API_KEY = 'api-key-de-servicio-de-prueba';
process.env.NEXUS_API_URL = 'http://nexus.test';
process.env.WHITELISTED_ORIGINS = 'sysip.test';
delete process.env.REVISION_PANEL_TOKEN_PUBLIC;
delete process.env.PANEL_TOKEN_LEGACY_SECRETS;

const realFetch = global.fetch;
let mintCalls = [];
global.fetch = async (url, init) => {
  const u = String(url);
  if (u.includes('/api/config/token/')) {
    mintCalls.push(u);
    return new Response(JSON.stringify({ token: 'TOKEN-FRESCO', expiresIn: 3600 }), { status: 200 });
  }
  return realFetch(url, init);
};

const app = express();
app.use('/api/revision', require('../src/routes/revisionPanel'));
let server;
let base;
test.before(async () => {
  server = http.createServer(app);
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.close(); global.fetch = realFetch; });
test.beforeEach(() => { mintCalls = []; });

const pedir = (qs = '', headers = {}) => realFetch(`${base}/api/revision/panel-token${qs}`, { headers });
const panel = (extra = {}, secret = SECRET, opts = {}) =>
  jwt.sign({ scope: 'revision-panel', empresaId: 3, ...extra }, secret, opts);

test('sin token no acuña nada (ni desde localhost ni con origen en la lista blanca)', async () => {
  for (const headers of [{}, { origin: 'https://sysip.test', referer: 'https://sysip.test/mesa' }]) {
    const r = await pedir('?empresaId=7&panel=config', headers);
    assert.equal(r.status, 401);
    assert.equal((await r.json()).token, undefined);
  }
  assert.equal(mintCalls.length, 0);
});

test('token con firma ajena, sin firma o del asegurado (tenant_access) no sirve', async () => {
  const ajeno = await pedir('', { authorization: `Bearer ${panel({}, 'otro-secreto-cualquiera-0123456789abcdef')}` });
  assert.equal(ajeno.status, 401);
  const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from('{"scope":"revision-panel","empresaId":3}').toString('base64url')}.`;
  assert.equal((await pedir('', { authorization: `Bearer ${none}` })).status, 401);
  const tenant = jwt.sign({ type: 'tenant_access', empresaId: 3, submoduloId: 19 }, process.env.TENANT_TOKEN_SECRET);
  assert.equal((await pedir('', { authorization: `Bearer ${tenant}` })).status, 403);
  assert.equal(mintCalls.length, 0);
});

test('con token de panel válido acuña para la empresa del token e ignora ?empresaId=', async () => {
  const r = await pedir('?empresaId=7&panel=revision', { authorization: `Bearer ${panel()}` });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.token, 'TOKEN-FRESCO');
  assert.equal(body.empresaId, 3);
  assert.match(mintCalls[0], /\/api\/config\/token\/3\/funerario\/emision\?panel=revision$/);
});

test('el iframe de SysIP sigue renovando: token vencido por ?token= y secreto anterior por PANEL_TOKEN_LEGACY_SECRETS', async () => {
  const vencido = panel({ scope: 'config-panel' }, SECRET, { expiresIn: -3600 });
  const r = await pedir(`?panel=preguntas&token=${encodeURIComponent(vencido)}`);
  assert.equal(r.status, 200);
  assert.match(mintCalls[0], /\/token\/3\/funerario\/emision\?panel=preguntas$/);

  const viejo = panel({}, OLD);
  assert.equal((await pedir('', { 'x-config-token': viejo })).status, 401);
  process.env.PANEL_TOKEN_LEGACY_SECRETS = `otro, ${OLD}`;
  assert.equal((await pedir('', { 'x-config-token': viejo })).status, 200);
  delete process.env.PANEL_TOKEN_LEGACY_SECRETS;
});
