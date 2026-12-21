const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

// Archivo de caché propio de la prueba (no tocar el de /tmp del servidor).
const FILE = path.join(os.tmpdir(), `actor-cache-test-${process.pid}.json`);
process.env.MARKETPLACE_ACTOR_CACHE_FILE = FILE;
const { restoreMarketplaceActor, keysFrom } = require('../src/lib/marketplace-actor-cache');

test.after(() => { try { fs.unlinkSync(FILE); } catch { /* ignore */ } });

const req = (sid, meta) => ({ query: { sid }, headers: {}, body: { state: { metadataCanal: { ...meta } } }, nexusMetadata: { ...meta } });

test('keysFrom: solo la sesión, nunca productor/citem/entidad', () => {
  assert.deepEqual(keysFrom(req('S1', { cproductor: 80080, citem: 215, centidad: 'P' })), ['sid:S1']);
  assert.deepEqual(keysFrom({ query: {}, headers: {}, body: {} }, { cproductor: 80080 }), []);
});

test('el gestor de una sesión (Ariesco) no pasa a otra sesión del mismo productor 80080', () => {
  const ariesco = req('SES-ARIESCO', { centidad: 'C', citem: 30, cproductor: 80080, cgestor: '80080-2166-4540' });
  restoreMarketplaceActor(ariesco);
  assert.equal(ariesco.nexusMetadata.cgestor, '80080-2166-4540');

  const interno = req('SES-3328', { centidad: 'P', citem: 80080, cproductor: 80080, cusuario: 3328 });
  restoreMarketplaceActor(interno);
  assert.equal(interno.nexusMetadata.cgestor, undefined);
  assert.equal(interno.body.state.metadataCanal.cgestor, undefined);
  assert.equal(interno.body.state.cgestor, undefined);
});

test('dentro de la misma sesión el gestor se restaura si el heartbeat lo borra', () => {
  restoreMarketplaceActor(req('SES-X', { cproductor: 533, cgestor: '533-10' }));
  const despues = req('SES-X', { cproductor: 533 });
  restoreMarketplaceActor(despues);
  assert.equal(despues.nexusMetadata.cgestor, '533-10');
});
