const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const svc = require('../src/services/rcvFraccionadoService');
const { normalizePlanRow } = require('../src/services/planesClient');

/** planes/v2 simulado: COMCAS y BOLIP3 marcados para 628; BOLIP1 para 80080. */
const MARCADOS = Object.freeze({ 628: ['COMCAS', 'BOLIP3'], 80080: ['BOLIP1'] });

function withPlanes(fn) {
  const consultas = [];
  svc.__setLoaderForTests(async (consulta) => {
    consultas.push(consulta);
    if (fn) return fn(consulta);
    const marcados = MARCADOS[consulta.meta.cproductor] ?? [];
    return ['COMCAS', 'BOLIP3', 'BOLIP1', 'RCVBAS'].map((cplan) => ({ cplan, brcvFraccionado: marcados.includes(cplan) }));
  });
  return consultas;
}

async function sinWarnings(fn) {
  const { warn } = console;
  const msgs = [];
  console.warn = (m) => msgs.push(m);
  try { await fn(); } finally { console.warn = warn; }
  return msgs;
}

test('decide con la marca del plan para el productor que emite', async () => {
  withPlanes();
  assert.equal(await svc.isRcvFraccionado({ cplan: 'COMCAS', cproductor: '628' }), true);
  assert.equal(await svc.isRcvFraccionado({ cplan: ' comcas ', cproductor: 628 }), true);
  assert.equal(await svc.isRcvFraccionado({ cplan: 'BOLIP1', cproductor: 628 }), false);
  assert.equal(await svc.isRcvFraccionado({ cplan: 'BOLIP1', cproductor: 80080 }), true);
});

test('plan que no está en la lista, ramo distinto, sin plan o sin productor => false', async () => {
  const consultas = withPlanes();
  assert.equal(await svc.isRcvFraccionado({ cplan: 'OTRO', cproductor: 628 }), false);
  consultas.length = 0;
  assert.equal(await svc.isRcvFraccionado({ cramo: 28, cplan: 'COMCAS', cproductor: 628 }), false);
  assert.equal(await svc.isRcvFraccionado({ cplan: '', cproductor: 628 }), false);
  assert.equal(await svc.isRcvFraccionado({ cplan: 'COMCAS' }), false);
  assert.equal(consultas.length, 0);
});

test('API sin el campo (SP anterior al pase) => regla estándar', async () => {
  withPlanes(() => [normalizePlanRow({ cplan: 'COMCAS' }, 18)]);
  assert.equal(await svc.isRcvFraccionado({ cplan: 'COMCAS', cproductor: 628 }), false);
});

test('normalizePlanRow: brcv_fraccionado booleano o bit', () => {
  assert.equal(normalizePlanRow({ cplan: 'A', brcv_fraccionado: true }, 18).brcvFraccionado, true);
  assert.equal(normalizePlanRow({ cplan: 'A', brcv_fraccionado: 1 }, 18).brcvFraccionado, true);
  assert.equal(normalizePlanRow({ cplan: 'A', brcv_fraccionado: false }, 18).brcvFraccionado, false);
  assert.equal(normalizePlanRow({ cplan: 'A' }, 18).brcvFraccionado, false);
});

test('error de la API => false (fallo seguro) con un aviso y sin lanzar', async () => {
  withPlanes(() => { throw new Error('ETIMEOUT'); });
  const msgs = await sinWarnings(async () => {
    assert.equal(await svc.isRcvFraccionado({ cplan: 'COMCAS', cproductor: 628 }), false);
  });
  assert.equal(msgs.length, 1);
});

test('caché: una consulta por productor y tipo de vehículo', async () => {
  const consultas = withPlanes();
  await svc.isRcvFraccionado({ cplan: 'COMCAS', cproductor: 628, ctipo: 1 });
  await Promise.all([
    svc.isRcvFraccionado({ cplan: 'BOLIP3', cproductor: '628', ctipo: '1' }),
    svc.isRcvFraccionado({ cplan: 'X', cproductor: 628, ctipo: 1 }),
  ]);
  assert.equal(consultas.length, 1);
  await svc.isRcvFraccionado({ cplan: 'COMCAS', cproductor: 628, ctipo: 6 });
  await svc.isRcvFraccionado({ cplan: 'COMCAS', cproductor: 80080, ctipo: 1 });
  assert.equal(consultas.length, 3);
});

test('consulta: productor elegido en el selector => entidad P de ese productor; mismo productor => canal de la sesión', async () => {
  const consultas = withPlanes();
  await svc.isRcvFraccionado({ cplan: 'COMCAS', cproductor: '628', meta: { cproductor: '80080', centidad: 'G', citem: '9', cproducto: '24' } });
  assert.deepEqual(
    (({ centidad, citem, cproductor, cproducto }) => ({ centidad, citem, cproductor, cproducto }))(consultas[0].meta),
    { centidad: 'P', citem: '628', cproductor: '628', cproducto: undefined },
  );
  await svc.isRcvFraccionado({ cplan: 'COMCAS', cproductor: '628', meta: { cproductor: 628, centidad: 'C', citem: '22' } });
  assert.equal(consultas[1].meta.centidad, 'C');
  assert.equal(consultas[1].meta.citem, '22');
  assert.equal(consultas[1].ctipo, 1);
});

test('resolvePrimaCuotaInicial: marcado => 0; no marcado => sin cambio; valor 0 no consulta', async () => {
  const consultas = withPlanes();
  assert.equal(await svc.resolvePrimaCuotaInicial(36.98, { cplan: 'COMCAS', cproductor: '628' }), 0);
  assert.equal(await svc.resolvePrimaCuotaInicial(36.98, { cplan: 'RCVBAS', cproductor: '628' }), 36.98);
  consultas.length = 0;
  assert.equal(await svc.resolvePrimaCuotaInicial(0, { cplan: 'COMCAS', cproductor: '1' }), 0);
  assert.equal(consultas.length, 0);
});

test('resolveProductorSesion: el productor elegido en el selector (state.rcv) manda sobre el del canal y el del cuerpo', () => {
  assert.equal(svc.resolveProductorSesion({ rcv: { cproductor: '628' }, metadataCanal: { cproductor: '80080' } }, { cproductor: 215 }), '628');
  assert.equal(svc.resolveProductorSesion({ metadataCanal: { cproductor: '80080' } }, { cproductor: 215 }), '80080');
  assert.equal(svc.resolveProductorSesion({}, { cproductor: 215 }), 215);
  assert.equal(svc.resolveProductorSesion({ rcv: { cproductor: '  ' } }, undefined), undefined);
});

test('de punta a punta contra planes/v2 (HTTP): manda el productor y lee brcv_fraccionado', async () => {
  const bodies = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      bodies.push({ url: req.url, body: JSON.parse(raw) });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ status: true, data: { plan: [{ cplan: 'BOLIP3', cramo: 18, brcv_fraccionado: true }] } }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const previa = process.env.PLANES_API_URL;
  process.env.PLANES_API_URL = `http://127.0.0.1:${server.address().port}`;
  svc.__setLoaderForTests(null);
  try {
    assert.equal(await svc.resolvePrimaCuotaInicial(35.21, { cplan: 'BOLIP3', cproductor: '628', ctipo: 1, iplaca: 'N' }), 0);
    assert.equal(bodies[0].url, '/api/v1/valrep/planes/v2');
    const { cramo, cproductor, ctipo, iplaca, centidad, citem } = bodies[0].body;
    assert.deepEqual({ cramo, cproductor, ctipo, iplaca, centidad, citem }, { cramo: 18, cproductor: 628, ctipo: 1, iplaca: 'N', centidad: 'P', citem: '628' });
  } finally {
    if (previa === undefined) delete process.env.PLANES_API_URL; else process.env.PLANES_API_URL = previa;
    svc.__setLoaderForTests(async () => []);
    await new Promise((resolve) => server.close(resolve));
  }
});
