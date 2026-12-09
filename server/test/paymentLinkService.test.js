const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

const {
  allowsEmitPendingServer,
  computeFirstInstallmentCheckout,
  buildSsoDelegateRequest,
} = require('../src/services/paymentLinkService');
const { createPaymentLinksRouter } = require('../src/routes/paymentLinks');

function startTestServer(router, nexusMetadata = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.nexusMetadata = nexusMetadata;
    req.empresa = { id: 1 };
    next();
  });
  app.use('/api/payment-links', router);

  const server = http.createServer(app);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test('allowsEmitPendingServer enforces rol/canal permissions', () => {
  assert.equal(allowsEmitPendingServer({ allowPaymentLink: 'false', crol: '1' }), false);
  assert.equal(allowsEmitPendingServer({ origen: 'backoffice' }), true);
  assert.equal(allowsEmitPendingServer({ origen: 'marketplace' }), false);
  assert.equal(
    allowsEmitPendingServer({ origen: 'marketplace', allowPaymentLink: 'true' }),
    true,
  );
  assert.equal(allowsEmitPendingServer({ crol: '5' }), true);
  assert.equal(allowsEmitPendingServer({ centidad: 'P' }), true);
  assert.equal(
    allowsEmitPendingServer({}, { tipoEmision: 'DIRECTA', ui: { requierePagoVerificado: false } }),
    true,
  );
  assert.equal(
    allowsEmitPendingServer({}, { tipoEmision: 'DIRECTA', ui: { requierePagoVerificado: true } }),
    false,
  );
});

test('computeFirstInstallmentCheckout computes 1st installment for fractional vs full annual', () => {
  const frac = computeFirstInstallmentCheckout({
    flow: 'rcv',
    frecuencia: 'M',
    quote: {
      mprima: 12000,
      mprimaext: 240,
      primaCuotaInicial: 0,
      ptasa: 50,
    },
    planName: 'Plan Oro',
    cnpoliza: '1-101-1',
    cnrecibo: 'REC-1',
  });
  assert.equal(frac.ifrecuencia, 'M');
  assert.equal(frac.cuotas, 12);
  assert.equal(frac.fraccionado, true);
  assert.equal(frac.totalUsd, 20);
  assert.equal(frac.totalVes, 1000);
  assert.match(frac.subtitle, /1ª de 12 cuotas/);

  const annual = computeFirstInstallmentCheckout({
    flow: 'exelixi',
    frecuencia: 'M',
    quote: {
      mprima: 5000,
      mprimaext: 100,
      ptasa: 50,
    },
    planName: 'Viajero',
    cnpoliza: '1-101-2',
    cnrecibo: 'REC-2',
  });
  assert.equal(annual.ifrecuencia, 'A');
  assert.equal(annual.cuotas, 1);
  assert.equal(annual.fraccionado, false);
  assert.equal(annual.totalVes, 5000);
});

test('buildSsoDelegateRequest uses allowed methods and flags fractional domiciliation requirement', () => {
  const checkoutInfo = computeFirstInstallmentCheckout({
    flow: 'personas',
    frecuencia: 'T',
    quote: { mprima: 4000, mprimaext: 80, primaCuotaInicial: 20, ptasa: 50 },
    planName: 'Funerario',
    cnpoliza: '1-101-88',
    cnrecibo: 'REC-88',
  });
  const req = buildSsoDelegateRequest({
    state: {
      tomador: {
        tipoDoc: 'V',
        identificacion: '12345678',
        nombre: 'Ana',
        apellido: 'Perez',
        telefono: '04141234567',
      },
    },
    meta: {},
    policy: {
      cnpoliza: '1-101-88',
      cnrecibo: 'REC-88',
      urlpoliza: 'https://pdf/poliza',
    },
    checkoutInfo,
    allowedPayers: [{ role: 'Tomador y titular', documentType: 'V', documentNumber: '12345678' }],
  });

  assert.equal(req.target, 'pagos');
  assert.deepEqual(req.metadata.rules.methods, ['mobile', 'otp']);
  assert.equal(req.metadata.rules.fraccionado, true);
  assert.equal(req.metadata.rules.onSuccess.mode, 'none');
  assert.equal(req.metadata.payload.deferredPolicyCheckout, true);
  assert.equal(req.metadata.payload.cnpoliza, '1-101-88');
  assert.equal(req.metadata.payload.cnrecibo, 'REC-88');
  assert.equal(req.metadata.payload.requireFirstPayment, true);
  assert.equal(req.metadata.payload.requireDomiciliacion, true);
});

test('POST /api/payment-links/emit checks permissions, caches sessionId and /regenerate avoids re-emission', async () => {
  let emitCalls = 0;
  let sessionCalls = 0;

  const router = createPaymentLinksRouter({
    hasApiKeyFn: () => true,
    fetchVisibilityFn: async () => null,
    resolveAllowedPayersFn: async () => null,
    emitPolicyFn: async () => {
      emitCalls += 1;
      return {
        status: 200,
        data: {
          success: true,
          policy: {
            cnpoliza: '1-101-900',
            cnrecibo: 'REC-900',
            urlpoliza: 'https://pdf/900',
          },
        },
      };
    },
    createSessionFn: async (ssoBody) => {
      sessionCalls += 1;
      return {
        redirect_url: `https://pagos.test/sso?session=${sessionCalls}&pol=${ssoBody.metadata.payload.cnpoliza}`,
        empresa: 1,
        modulo: 'pagos',
      };
    },
  });

  // 403 for unauthorized marketplace session
  const unauthorizedSrv = await startTestServer(router, { origen: 'marketplace' });
  try {
    const r = await fetch(`${unauthorizedSrv.baseUrl}/api/payment-links/emit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ flow: 'rcv', state: {} }),
    });
    assert.equal(r.status, 403);
    assert.equal((await r.json()).code, 'EMIT_PENDING_NOT_ALLOWED');
    assert.equal(emitCalls, 0);
  } finally {
    await unauthorizedSrv.close();
  }

  // 200 for authorized producer + idempotent retry + /regenerate without re-emit
  const authSrv = await startTestServer(router, { crol: '5' });
  try {
    const payload = {
      sessionId: 'sess-unique-900',
      flow: 'rcv',
      frecuencia: 'M',
      state: {
        quote: { mprima: 6000, mprimaext: 120, primaCuotaInicial: 0, ptasa: 50 },
        tomador: { tipoDoc: 'V', identificacion: '11223344', nombre: 'Luis', apellido: 'Diaz' },
      },
    };

    const r1 = await fetch(`${authSrv.baseUrl}/api/payment-links/emit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    assert.equal(r1.status, 201);
    const d1 = await r1.json();
    assert.equal(d1.policy.cnpoliza, '1-101-900');
    assert.match(d1.paymentUrl, /session=1/);
    assert.equal(emitCalls, 1);

    // Same sessionId reuses emission without calling emitPolicyFn again
    const r2 = await fetch(`${authSrv.baseUrl}/api/payment-links/emit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    assert.equal(r2.status, 200);
    const d2 = await r2.json();
    assert.equal(d2.reusedEmission, true);
    assert.match(d2.paymentUrl, /session=2/);
    assert.equal(emitCalls, 1);

    // /regenerate creates a new SSO URL on the existing policy without re-emitting
    const r3 = await fetch(`${authSrv.baseUrl}/api/payment-links/regenerate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        flow: 'rcv',
        frecuencia: 'M',
        policy: d1.policy,
        state: payload.state,
      }),
    });
    assert.equal(r3.status, 200);
    const d3 = await r3.json();
    assert.match(d3.paymentUrl, /session=3/);
    assert.equal(emitCalls, 1);
  } finally {
    await authSrv.close();
  }
});
