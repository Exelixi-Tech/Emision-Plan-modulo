const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const fracc = require('../src/services/rcvFraccionadoService');
const { createPaymentLinksRouter } = require('../src/routes/paymentLinks');

function start(router, meta) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.nexusMetadata = meta; req.empresa = { id: 1 }; next(); });
  app.use('/api/payment-links', router);
  const server = http.createServer(app);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => server.close(r)),
  })));
}

async function emitir({ cplan, cproductor, frecuencia }) {
  const wa = [];
  const router = createPaymentLinksRouter({
    hasApiKeyFn: () => true,
    fetchVisibilityFn: async () => null,
    resolveAllowedPayersFn: async () => null,
    resolveFlowContextFn: async () => ({ empresaId: 5, moduloGroupId: 13 }),
    sendWhatsappFn: async (a) => { wa.push(a); return { sent: true, to: '584241234567' }; },
    sendCuotaPendienteEmailFn: async () => ({ sent: false, skipped: true }),
    emitPolicyFn: async () => ({ status: 200, data: { success: true, policy: { cnpoliza: '1-1-1', cnrecibo: 'R1', urlpoliza: 'https://pdf/1' } } }),
    createSessionFn: async () => ({ redirect_url: 'https://pagos.test/pagos/?sid=1', sid: '1' }),
  });
  const srv = await start(router, { crol: '5' });
  try {
    const r = await fetch(`${srv.baseUrl}/api/payment-links/emit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: `s-${cplan}-${cproductor}-${frecuencia}`, flow: 'rcv', frecuencia, whatsappPhone: '584241234567',
        state: {
          selectedPlan: { cplan },
          metadataCanal: { cproductor },
          quote: { mprima: 6000, mprimaext: 120, primaCuotaInicial: 36, ptasa: 50 },
          tomador: { tipoDoc: 'V', identificacion: '11223344', nombre: 'Luis', apellido: 'Diaz', telefono: '04141112233' },
        },
      }),
    });
    assert.equal(r.status, 201);
    return wa[0].amountUsd;
  } finally {
    await srv.close();
  }
}

test('enlace de pago: plan/productor en RCV_FRACCIONADO => 1ª cuota pareja; sin parámetro, RCV completo; anual igual', async () => {
  fracc.__setLoaderForTests(async () => JSON.stringify({ planes: [{ cramo: 18, cplan: 'BUSES', productores: [628] }] }));
  try {
    // M = 12 cuotas: 120/12 = 10 (parejo) vs 36 + (120-36)/12 = 43 (estándar)
    assert.equal(await emitir({ cplan: 'BUSES', cproductor: '628', frecuencia: 'M' }), 10);
    assert.equal(await emitir({ cplan: 'BUSES', cproductor: '1', frecuencia: 'M' }), 43);
    assert.equal(await emitir({ cplan: 'RCVBAS', cproductor: '628', frecuencia: 'M' }), 43);
    assert.equal(await emitir({ cplan: 'BUSES', cproductor: '628', frecuencia: 'A' }), 120);
  } finally {
    fracc.__setLoaderForTests(async () => null);
  }
});
