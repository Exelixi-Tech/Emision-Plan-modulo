const test = require('node:test');
const assert = require('node:assert/strict');
const svc = require('../src/services/rcvFraccionadoService');

const PARAM = JSON.stringify({
  planes: [
    { cramo: 18, cplan: 'BUSES', productores: [628] },
    { cramo: 18, cplan: 'TAXI ESP' },
  ],
});

function withParam(raw) {
  let calls = 0;
  svc.__setLoaderForTests(async () => { calls += 1; return typeof raw === 'function' ? raw() : raw; });
  return () => calls;
}

test('plan en el parámetro con productor que coincide => true', async () => {
  withParam(PARAM);
  assert.equal(await svc.isRcvFraccionado({ cplan: 'BUSES', cproductor: '628' }), true);
  assert.equal(await svc.isRcvFraccionado({ cplan: 'BUSES', cproductor: 628 }), true);
});

test('productor que no coincide, o ausente con lista => false', async () => {
  withParam(PARAM);
  assert.equal(await svc.isRcvFraccionado({ cplan: 'BUSES', cproductor: '80080' }), false);
  assert.equal(await svc.isRcvFraccionado({ cplan: 'BUSES' }), false);
});

test('sin productores en la entrada => cualquier productor; cplan sin espacios y sin mayúsculas', async () => {
  withParam(PARAM);
  assert.equal(await svc.isRcvFraccionado({ cplan: 'taxiesp', cproductor: '1' }), true);
  assert.equal(await svc.isRcvFraccionado({ cplan: ' Taxi  Esp ' }), true);
});

test('plan no listado o ramo distinto => false', async () => {
  withParam(PARAM);
  assert.equal(await svc.isRcvFraccionado({ cplan: 'RCVBAS', cproductor: '628' }), false);
  assert.equal(await svc.isRcvFraccionado({ cramo: 17, cplan: 'TAXIESP' }), false);
  assert.equal(await svc.isRcvFraccionado({ cplan: '' }), false);
});

test('parámetro inactivo (sin fila), vacío o JSON inválido => false', async () => {
  for (const raw of [null, '', '{no es json', '{"planes":"x"}', '[]']) {
    withParam(raw);
    assert.equal(await svc.isRcvFraccionado({ cplan: 'BUSES', cproductor: '628' }), false, String(raw));
  }
});

test('error de BD => false (fallo seguro) sin lanzar', async () => {
  const warn = console.warn;
  const msgs = [];
  console.warn = (m) => msgs.push(m);
  try {
    withParam(() => { throw new Error('ETIMEOUT'); });
    assert.equal(await svc.isRcvFraccionado({ cplan: 'TAXIESP' }), false);
  } finally {
    console.warn = warn;
  }
  assert.equal(msgs.length, 1);
});

test('caché: una sola consulta para varias llamadas seguidas', async () => {
  const calls = withParam(PARAM);
  await svc.isRcvFraccionado({ cplan: 'BUSES', cproductor: '628' });
  await svc.isRcvFraccionado({ cplan: 'TAXIESP' });
  await Promise.all([svc.isRcvFraccionado({ cplan: 'X' }), svc.isRcvFraccionado({ cplan: 'Y' })]);
  assert.equal(calls(), 1);
});

test('resolvePrimaCuotaInicial: con parámetro => 0; sin parámetro => sin cambio; valor 0 queda igual', async () => {
  withParam(PARAM);
  assert.equal(await svc.resolvePrimaCuotaInicial(36.98, { cplan: 'BUSES', cproductor: '628' }), 0);
  assert.equal(await svc.resolvePrimaCuotaInicial(36.98, { cplan: 'RCVBAS', cproductor: '628' }), 36.98);
  assert.equal(await svc.resolvePrimaCuotaInicial(36.98, { cplan: 'BUSES', cproductor: '1' }), 36.98);
  assert.equal(await svc.resolvePrimaCuotaInicial(0, { cplan: 'BUSES', cproductor: '628' }), 0);
});
