const test = require('node:test');
const assert = require('node:assert/strict');

process.env.NEXUS_AUTH_ENABLED = 'true';
process.env.TENANT_TOKEN_SECRET = 'secreto-de-prueba';
process.env.JWT_SECRET = 'secreto-de-prueba';
process.env.WHITELISTED_ORIGINS = '';
const jwt = require('jsonwebtoken');
const nexusAuth = require('../src/middleware/nexusAuth');

function run(req) {
  return new Promise((resolve) => {
    const res = {
      status(c) { this.code = c; return this; },
      json() { resolve({ code: this.code }); return this; },
    };
    const full = { headers: {}, query: {}, socket: { remoteAddress: '10.0.0.5' }, method: 'GET', ...req };
    nexusAuth(full, res, () => resolve({ code: 200, req: full }));
  });
}
const tok = jwt.sign({ empresaId: 7, scope: 'config-panel', producto: 'funerario' }, 'secreto-de-prueba');

test('config-panel puede leer /personas/productos-scoring', async () => {
  const r = await run({ path: '/productos-scoring', originalUrl: '/api/personas/productos-scoring?nexus_token=x', query: { nexus_token: tok } });
  assert.equal(r.code, 200);
  assert.equal(r.req.empresa.id, 7);
});
test('config-panel sigue pudiendo leer planes', async () => {
  const r = await run({ path: '/planes', originalUrl: '/api/personas/planes', headers: { authorization: `Bearer ${tok}` } });
  assert.equal(r.code, 200);
});
test('config-panel no accede a otros endpoints de personas', async () => {
  for (const [path, method] of [['/cotizar', 'POST'], ['/emitir', 'GET'], ['/productos-scoring', 'POST']]) {
    const r = await run({ path, method, originalUrl: `/api/personas${path}`, headers: { authorization: `Bearer ${tok}` } });
    assert.equal(r.code, 403, path);
  }
});
test('sin token no pasa', async () => {
  const r = await run({ path: '/productos-scoring', originalUrl: '/api/personas/productos-scoring' });
  assert.equal(r.code, 401);
});
