const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { evaluatePanelTokenRequest, createRateLimiter } = require('../src/lib/panelTokenGuard');

const SECRET = 'secreto-de-prueba';
const env = (extra = {}) => ({ TENANT_TOKEN_SECRET: SECRET, ...extra });

test('modo por defecto: acepta funerario/emision y toma empresaId del query', () => {
  const r = evaluatePanelTokenRequest({ query: { empresaId: '7' }, env: env() });
  assert.deepEqual(r, { ok: true, empresaId: 7, producto: 'funerario', modulo: 'emision' });
});

test('rechaza producto o módulo fuera de la lista', () => {
  assert.equal(evaluatePanelTokenRequest({ query: { producto: 'rcv' }, env: env() }).code, 'PANEL_TOKEN_SCOPE_DENIED');
  assert.equal(evaluatePanelTokenRequest({ query: { modulo: 'pagos' }, env: env() }).code, 'PANEL_TOKEN_SCOPE_DENIED');
  assert.equal(
    evaluatePanelTokenRequest({ query: { producto: 'rcv' }, env: env({ PANEL_TOKEN_PRODUCTOS: 'funerario,rcv' }) }).ok,
    true,
  );
});

test('PANEL_TOKEN_EMPRESAS limita las empresas', () => {
  const e = env({ PANEL_TOKEN_EMPRESAS: '1,7' });
  assert.equal(evaluatePanelTokenRequest({ query: { empresaId: '7' }, env: e }).ok, true);
  assert.equal(evaluatePanelTokenRequest({ query: { empresaId: '9' }, env: e }).code, 'PANEL_TOKEN_EMPRESA_DENIED');
});

test('modo estricto: sin token → 401', () => {
  const r = evaluatePanelTokenRequest({ query: {}, env: env({ PANEL_TOKEN_REQUIRE_NEXUS: 'true' }) });
  assert.equal(r.status, 401);
  assert.equal(r.code, 'NEXUS_TOKEN_MISSING');
});

test('modo estricto: firma inválida → 401', () => {
  const bad = jwt.sign({ empresaId: 7 }, 'otro-secreto');
  const r = evaluatePanelTokenRequest({
    query: {},
    headers: { authorization: `Bearer ${bad}` },
    env: env({ PANEL_TOKEN_REQUIRE_NEXUS: 'true' }),
  });
  assert.equal(r.code, 'NEXUS_TOKEN_INVALID');
});

test('modo estricto: token válido (aunque expirado) fija la empresa y no deja pedir otra', () => {
  const expired = jwt.sign({ empresaId: 7 }, SECRET, { expiresIn: -60 });
  const e = env({ PANEL_TOKEN_REQUIRE_NEXUS: 'true' });
  const ok = evaluatePanelTokenRequest({ query: {}, headers: { authorization: `Bearer ${expired}` }, env: e });
  assert.equal(ok.ok, true);
  assert.equal(ok.empresaId, 7);
  const otra = evaluatePanelTokenRequest({ query: { empresaId: '9' }, headers: { authorization: `Bearer ${expired}` }, env: e });
  assert.equal(otra.code, 'PANEL_TOKEN_EMPRESA_MISMATCH');
});

test('límite por IP: la petición 3 dentro de la ventana se rechaza y luego se libera', () => {
  let t = 0;
  const allow = createRateLimiter({ max: 2, windowMs: 1000, now: () => t });
  assert.equal(allow('a'), true);
  assert.equal(allow('a'), true);
  assert.equal(allow('a'), false);
  assert.equal(allow('b'), true);
  t = 1500;
  assert.equal(allow('a'), true);
});
