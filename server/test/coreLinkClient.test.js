const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

const { configuracion, usarCore, cuerpoParaCore, crearEnlaceCore } = require('../src/services/coreLinkClient');
const { createPaymentLinksRouter } = require('../src/routes/paymentLinks');

const ENV = { CORE_PAYMENT_LINKS: 'on', CORE_PAYMENT_LINKS_API_KEY: 'k-core', NEST_API_URL: 'http://127.0.0.1:3002/' };
const respuesta = (status, cuerpo) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(cuerpo) });

test('apagado por omisión; se enciende solo con flag, key propia y URL', () => {
  assert.equal(configuracion({}).habilitado, false);
  assert.equal(configuracion({ ...ENV, CORE_PAYMENT_LINKS: 'off' }).habilitado, false);
  assert.equal(configuracion({ ...ENV, CORE_PAYMENT_LINKS_API_KEY: '' }).habilitado, false);
  assert.deepEqual(
    [configuracion(ENV).habilitado, configuracion(ENV).baseUrl],
    [true, 'http://127.0.0.1:3002/api/v1'],
  );
  assert.equal(configuracion({ ...ENV, CORE_PAYMENT_LINKS_URL: 'https://x/nest/api/v1/' }).baseUrl, 'https://x/nest/api/v1');
});

test('usarCore: solo Sis2000 con recibo; el catálogo exelixi nunca', () => {
  const policy = { cnpoliza: '1-101-9', cnrecibo: 'R9' };
  assert.equal(usarCore('rcv', policy, ENV), true);
  assert.equal(usarCore('personas', policy, ENV), true);
  assert.equal(usarCore('exelixi', policy, ENV), false);
  assert.equal(usarCore('rcv', { ...policy, metadata: { exelixiCatalog: true } }, ENV), false);
  assert.equal(usarCore('rcv', { cnpoliza: '1-101-9' }, ENV), false);
  assert.equal(usarCore('rcv', policy, {}), false);
});

test('cuerpoParaCore traduce el request de Nexus: canal, datos de póliza, payer y contacto', () => {
  const checkoutBody = {
    empresaId: 7,
    moduloGroupId: 13,
    payer: { documentType: 'V', documentNumber: '123', name: 'Ana' },
    payload: {
      ifrecuencia: 'M', whatsappPhone: '584241234567', customerEmail: 'a@b.co', cproductor: 80080, crol: 5, cramo: 18,
      internalPolicyId: 'ip-1', url_club_arys: 'https://c', url_conductor_habitual: '', url_anexos: [{ n: 1 }],
      allowedPayers: [{ role: 'Tomador', documentType: 'V', documentNumber: '123' }], notifyUrl: 'https://viejo', exelixiCatalog: false,
    },
  };
  const b = cuerpoParaCore({ checkoutBody, flow: 'rcv', policy: { cnpoliza: ' 1-1 ', cnrecibo: 'R1', urlpoliza: 'https://pdf' }, sessionId: 's1', planName: 'Plan A', insuredName: 'Ana Pérez', publicOriginHint: 'https://qa' });
  assert.equal(b.empresaId, 7);
  assert.equal(b.cnpoliza, '1-1');
  assert.equal(b.frecuencia, 'M');
  assert.equal(b.moduloGroupId, 13);
  assert.deepEqual(b.contact, { insuredName: 'Ana Pérez', whatsappPhone: '584241234567', email: 'a@b.co' });
  assert.deepEqual(b.meta, { cproductor: 80080, crol: 5, cramo: 18, internalPolicyId: 'ip-1', url_club_arys: 'https://c', url_anexos: [{ n: 1 }] });
  assert.equal(b.allowedPayers.length, 1);
  assert.ok(!JSON.stringify(b).includes('viejo'), 'no se manda el notifyUrl de Emisión: el callback va al Core');
});

test('crearEnlaceCore: apikey en el header, acepta respuesta con o sin envoltorio y traduce errores', async () => {
  const llamadas = [];
  const args = { checkoutBody: { empresaId: 7, payload: {} }, flow: 'rcv', policy: { cnpoliza: '1-1', cnrecibo: 'R1' } };
  const ok = await crearEnlaceCore(args, { env: ENV, fetchImpl: async (u, i) => { llamadas.push([u, i.headers.apikey]); return respuesta(201, { deferredLinkId: 'dl_1', paymentUrl: 'https://p/1', whatsapp: { sent: true }, email: { sent: false, skipped: true } }); } });
  assert.deepEqual(llamadas, [['http://127.0.0.1:3002/api/v1/payment-links', 'k-core']]);
  assert.deepEqual([ok.deferredLinkId, ok.paymentUrl, ok.whatsapp.sent], ['dl_1', 'https://p/1', true]);
  const envuelto = await crearEnlaceCore(args, { env: ENV, fetchImpl: async () => respuesta(201, { status: true, data: { paymentUrl: 'https://p/2' } }) });
  assert.equal(envuelto.paymentUrl, 'https://p/2');
  await assert.rejects(crearEnlaceCore(args, { env: ENV, fetchImpl: async () => respuesta(409, { code: 'RECIBO_YA_COBRADO' }) }), (e) => e.code === 'RECIBO_YA_COBRADO' && e.httpStatus === 409);
  await assert.rejects(crearEnlaceCore(args, { env: ENV, fetchImpl: async () => respuesta(201, { deferredLinkId: 'dl_3', paymentUrl: null, paymentLinkError: 'Nexus no respondió' }) }), (e) => e.code === 'CORE_PAYMENT_LINK_NO_URL' && /Nexus/.test(e.message));
  await assert.rejects(crearEnlaceCore(args, { env: {}, fetchImpl: async () => assert.fail('apagado') }), (e) => e.code === 'CORE_PAYMENT_LINKS_OFF');
});

function startTestServer(router, nexusMetadata = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.nexusMetadata = nexusMetadata; req.empresa = { id: 1 }; next(); });
  app.use('/api/payment-links', router);
  const server = http.createServer(app);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ baseUrl: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) })));
}

test('/emit con el Core encendido: pide el enlace al Core y NO usa Nexus ni los avisos propios', async () => {
  const core = [];
  let nexus = 0;
  let avisos = 0;
  const router = createPaymentLinksRouter({
    hasApiKeyFn: () => true,
    fetchVisibilityFn: async () => null,
    resolveAllowedPayersFn: async () => null,
    resolveFlowContextFn: async () => ({ empresaId: 7, moduloGroupId: 13 }),
    sendWhatsappFn: async () => { avisos += 1; return { sent: true }; },
    sendCuotaPendienteEmailFn: async () => { avisos += 1; return { sent: true }; },
    emitPolicyFn: async () => ({ status: 200, data: { success: true, policy: { cnpoliza: '1-101-900', cnrecibo: 'REC-900', urlpoliza: 'https://pdf/900', url_club_arys: 'https://club' } } }),
    createSessionFn: async () => { nexus += 1; return { redirect_url: 'https://nexus/x' }; },
    usarCoreFn: () => true,
    coreLinkFn: async (a) => { core.push(a); return { deferredLinkId: 'dl_9', paymentUrl: 'https://pagos/core?x=1', whatsapp: { sent: true, to: '584241234567' }, email: { sent: false, skipped: true } }; },
  });
  const srv = await startTestServer(router, { crol: '5' });
  try {
    const r = await fetch(`${srv.baseUrl}/api/payment-links/emit`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 's-core-1', flow: 'rcv', frecuencia: 'M', whatsappPhone: '584241234567', customerEmail: 'a@b.co',
        state: { quote: { mprima: 6000, mprimaext: 120, primaCuotaInicial: 0, ptasa: 50 }, tomador: { tipoDoc: 'V', identificacion: '11223344', nombre: 'Luis', apellido: 'Diaz', telefono: '04141112233', email: 'a@b.co' } } }),
    });
    assert.equal(r.status, 201);
    const d = await r.json();
    assert.equal(d.paymentUrl, 'https://pagos/core?x=1');
    assert.deepEqual(d.whatsapp, { sent: true, to: '584241234567' });
    assert.equal(core.length, 1);
    assert.equal(core[0].policy.cnrecibo, 'REC-900');
    assert.equal(core[0].checkoutBody.empresaId, 7);
    assert.equal(nexus, 0, 'no se pide enlace a Nexus por el camino viejo');
    assert.equal(avisos, 0, 'los avisos los hace el Core');
  } finally {
    await srv.close();
  }
});

test('/emit: si el Core falla la póliza ya emitida se responde 201 con paymentUrl null y el motivo', async () => {
  const router = createPaymentLinksRouter({
    hasApiKeyFn: () => true,
    fetchVisibilityFn: async () => null,
    resolveAllowedPayersFn: async () => null,
    resolveFlowContextFn: async () => ({ empresaId: 7, moduloGroupId: 13 }),
    emitPolicyFn: async () => ({ status: 200, data: { success: true, policy: { cnpoliza: '1-101-901', cnrecibo: 'REC-901' } } }),
    usarCoreFn: () => true,
    coreLinkFn: async () => { const e = new Error('Core caído'); e.code = 'X'; throw e; },
  });
  const srv = await startTestServer(router, { crol: '5' });
  try {
    const r = await fetch(`${srv.baseUrl}/api/payment-links/emit`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ flow: 'rcv', state: { quote: { mprima: 100, mprimaext: 2, ptasa: 50 }, tomador: { tipoDoc: 'V', identificacion: '1', nombre: 'A' } } }),
    });
    assert.equal(r.status, 201);
    const d = await r.json();
    assert.equal(d.paymentUrl, null);
    assert.match(d.paymentLinkError, /Core caído/);
    assert.equal(d.policy.cnpoliza, '1-101-901');
  } finally {
    await srv.close();
  }
});
