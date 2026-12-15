/**
 * Seguridad del productor en la emisión:
 *  1. El bypass por Origin/Referer (WHITELISTED_ORIGINS) no acredita identidad: un JWT forjado no aporta metadata.
 *  2. RCV: el permiso de elegir productor sale solo del token, nunca de lo que el cliente ponga en metadataCanal.
 */
process.env.NEXUS_AUTH_ENABLED = 'true';
process.env.TENANT_TOKEN_SECRET = 'secreto-de-prueba';
process.env.JWT_SECRET = 'secreto-de-prueba';
process.env.WHITELISTED_ORIGINS = 'qa.ejemplo.test';
process.env.CROL_PRODUCTOR = '3,7';

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const nexusAuth = require('../src/middleware/nexusAuth');
const { withNexusMetadata } = require('../src/routes/emision');

function run(req) {
  return new Promise((resolve) => {
    const res = {
      status(c) { this.code = c; return this; },
      json() { resolve({ code: this.code }); return this; },
      setHeader() {},
    };
    const full = { headers: {}, query: {}, socket: { remoteAddress: '10.0.0.5' }, method: 'POST', path: '/emit', ...req };
    nexusAuth(full, res, () => resolve({ code: 200, req: full }));
  });
}

const META_ADMIN = { origen: 'backoffice', crol: 1, cproductor: '80080', centidad: 'P', citem: '80080' };
const firmado = jwt.sign({ empresaId: 1, submoduloId: 17, type: 'tenant_access', metadata: META_ADMIN }, 'secreto-de-prueba');
const forjado = jwt.sign({ empresaId: 1, submoduloId: 17, type: 'tenant_access', metadata: META_ADMIN }, 'otra-clave-que-no-es');
const sinFirma = (() => {
  const h = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify({ metadata: META_ADMIN })).toString('base64url');
  return `${h}.${p}.`;
})();
const BYPASS = { headers: { origin: 'https://qa.ejemplo.test' } };

test('bypass por origen: JWT firmado con la clave de Nexus conserva su metadata', async () => {
  const r = await run({ ...BYPASS, headers: { ...BYPASS.headers, authorization: `Bearer ${firmado}` } });
  assert.equal(r.code, 200);
  assert.equal(r.req.nexusMetadataSinFirma, false);
  assert.equal(r.req.nexusMetadata.origen, 'backoffice');
  assert.equal(r.req.nexusMetadataToken.cproductor, '80080');
});

test('bypass por origen: JWT forjado (otra clave) no aporta metadata', async () => {
  const r = await run({ ...BYPASS, headers: { ...BYPASS.headers, authorization: `Bearer ${forjado}` } });
  assert.equal(r.code, 200);
  assert.equal(r.req.nexusMetadataSinFirma, true);
  assert.deepEqual(r.req.nexusMetadata, {});
  assert.deepEqual(r.req.nexusMetadataToken, {});
});

test('bypass por origen: JWT sin firma (alg none) no aporta metadata', async () => {
  const r = await run({ ...BYPASS, headers: { ...BYPASS.headers, authorization: `Bearer ${sinFirma}` } });
  assert.equal(r.code, 200);
  assert.deepEqual(r.req.nexusMetadata, {});
});

test('sin origen permitido y sin token sigue respondiendo 401', async () => {
  const r = await run({});
  assert.equal(r.code, 401);
});

const baseState = (metadataCanal) => ({ vehicle: {}, metadataCanal });

test('RCV: el cliente no puede darse origen/crol de backoffice para elegir productor', () => {
  // Token de un productor normal, sin origen ni crol; el cliente los inventa en metadataCanal.
  const out = withNexusMetadata(
    baseState({ origen: 'backoffice', crol: 1, productorSeleccionado: true, cproductor: '99999', centidad: 'P', citem: '99999' }),
    { cproductor: '80080', centidad: 'P', citem: '80080' },
  );
  assert.equal(out.metadataCanal.cproductor, '80080');
  assert.equal(out.metadataCanal.citem, '80080');
});

test('RCV: con permiso real en el token la selección sigue funcionando', () => {
  const out = withNexusMetadata(
    baseState({ productorSeleccionado: true, cproductor: '12345', centidad: 'P', citem: '12345' }),
    META_ADMIN,
  );
  assert.equal(out.metadataCanal.cproductor, '12345');
});

test('RCV: con token sin firma (bypass) nunca se acepta el productor elegido', () => {
  const out = withNexusMetadata(
    baseState({ productorSeleccionado: true, cproductor: '12345', centidad: 'P', citem: '12345' }),
    META_ADMIN,
    { sinFirma: true },
  );
  assert.notEqual(out.metadataCanal.cproductor, '12345');
});
