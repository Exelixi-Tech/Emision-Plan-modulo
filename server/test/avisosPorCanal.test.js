const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createPaymentLinksRouter } = require('../src/routes/paymentLinks');

function startTestServer(router, nexusMetadata = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.nexusMetadata = nexusMetadata; req.empresa = { id: 1 }; next(); });
  app.use('/api/payment-links', router);
  const server = http.createServer(app);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ baseUrl: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) })));
}

async function emitir(centidad) {
  let whatsapp = 0;
  let correo = 0;
  let nexus = 0;
  const router = createPaymentLinksRouter({
    hasApiKeyFn: () => true,
    fetchVisibilityFn: async () => null,
    resolveAllowedPayersFn: async () => null,
    resolveFlowContextFn: async () => ({ empresaId: 7, moduloGroupId: 13 }),
    sendWhatsappFn: async () => { whatsapp += 1; return { sent: true }; },
    sendCuotaPendienteEmailFn: async () => { correo += 1; return { sent: true }; },
    emitPolicyFn: async () => ({ status: 200, data: { success: true, policy: { cnpoliza: '1-101-900', cnrecibo: 'REC-900', urlpoliza: 'https://pdf/900' } } }),
    createSessionFn: async () => { nexus += 1; return { redirect_url: 'https://nexus/x' }; },
    usarCoreFn: () => false, // camino propio: Emisión avisa por su cuenta
  });
  const srv = await startTestServer(router, { crol: '5', ...(centidad ? { centidad } : {}) });
  try {
    const r = await fetch(`${srv.baseUrl}/api/payment-links/emit`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 's-' + (centidad || 'x'), flow: 'rcv', frecuencia: 'M', whatsappPhone: '584241959831', customerEmail: 'a@b.co',
        state: { quote: { mprima: 6000, mprimaext: 120, primaCuotaInicial: 0, ptasa: 50 }, tomador: { tipoDoc: 'V', identificacion: '11223344', nombre: 'Luis', apellido: 'Diaz', telefono: '04141112233', email: 'a@b.co' } } }),
    });
    return { status: r.status, body: await r.json(), whatsapp, correo, nexus };
  } finally {
    await srv.close();
  }
}

test("camino propio, centidad 'C': crea el enlace pero NO manda WhatsApp ni correo", async () => {
  const r = await emitir('C');
  assert.equal(r.status, 201);
  assert.equal(r.nexus, 1, 'el enlace sí se crea');
  assert.equal(r.whatsapp, 0);
  assert.equal(r.correo, 0);
  assert.equal(r.body.whatsapp.skipped, true);
  assert.equal(r.body.email.skipped, true);
});

test("camino propio, centidad 'P' o sin centidad: sigue avisando por WhatsApp y correo", async () => {
  for (const c of ['P', undefined]) {
    const r = await emitir(c);
    assert.equal(r.status, 201);
    assert.equal(r.whatsapp, 1, 'WhatsApp con centidad ' + c);
    assert.equal(r.correo, 1, 'correo con centidad ' + c);
  }
});
