const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

const {
  getNexusApiKey,
  getNexusBaseUrls,
  allowsEmitPendingServer,
  computeFirstInstallmentCheckout,
  resolveCheckoutFlowContext,
  buildCheckoutLinkRequest,
  buildSsoDelegateRequest,
  createNexusPaymentSession,
  normalizeWhatsappPhone,
  resolveInsuredPhoneFromState,
  extractNexusTokenFromCheckoutUrl,
  sendPaymentLinkWhatsapp,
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

test('getNexusApiKey & getNexusBaseUrls prioritize NEXUS_API_KEY and /nexus-api prefix', () => {
  const prevApi = process.env.NEXUS_API_KEY;
  const prevSso = process.env.NEXUS_SSO_API_KEY;
  const prevUrl = process.env.NEXUS_API_URL;
  try {
    process.env.NEXUS_API_KEY = 'main-nexus-key';
    process.env.NEXUS_SSO_API_KEY = 'stale-sso-key';
    assert.equal(getNexusApiKey(), 'main-nexus-key');

    process.env.NEXUS_API_URL = 'https://nexusqa.exelixitech.com';
    const bases = getNexusBaseUrls();
    assert.equal(bases[0], 'https://nexusqa.exelixitech.com/nexus-api');
    assert.equal(bases[1], 'https://nexusqa.exelixitech.com');
    assert.equal(bases[2], 'http://127.0.0.1:3092');
  } finally {
    if (prevApi === undefined) delete process.env.NEXUS_API_KEY; else process.env.NEXUS_API_KEY = prevApi;
    if (prevSso === undefined) delete process.env.NEXUS_SSO_API_KEY; else process.env.NEXUS_SSO_API_KEY = prevSso;
    if (prevUrl === undefined) delete process.env.NEXUS_API_URL; else process.env.NEXUS_API_URL = prevUrl;
  }
});

test('resolveCheckoutFlowContext reads state._flowMeta or queries GET /api/flow/session/:sid', async () => {
  const fromState = await resolveCheckoutFlowContext({
    req: { empresa: { id: 5 } },
    state: { _flowMeta: { moduloGroupId: 13 } },
  });
  assert.deepEqual(fromState, { empresaId: 5, moduloGroupId: 13 });

  const queriedUrls = [];
  const fromSid = await resolveCheckoutFlowContext({
    req: { empresa: { id: 1 } },
    state: {},
    sessionId: '316',
    httpClient: {
      async get(url) {
        queriedUrls.push(url);
        return {
          status: 200,
          data: {
            success: true,
            data: { empresaId: 5, data: { _flowMeta: { moduloGroupId: 14 } } },
          },
        };
      },
    },
  });
  assert.deepEqual(fromSid, { empresaId: 5, moduloGroupId: 14 });
  assert.match(queriedUrls[0], /\/api\/flow\/session\/316$/);
});

test('buildCheckoutLinkRequest and createNexusPaymentSession call POST /api/flow/checkout-link with NEXUS_API_KEY', async () => {
  const checkoutInfo = computeFirstInstallmentCheckout({
    flow: 'personas',
    frecuencia: 'T',
    quote: { mprima: 4000, mprimaext: 80, primaCuotaInicial: 20, ptasa: 50 },
    planName: 'Funerario',
    cnpoliza: '1-101-88',
    cnrecibo: 'REC-88',
  });
  const body = buildCheckoutLinkRequest({
    empresaId: 5,
    moduloGroupId: 13,
    flow: 'personas',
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

  assert.equal(body.empresaId, 5);
  assert.equal(body.moduloGroupId, 13);
  assert.deepEqual(body.rules.methods, ['mobile', 'otp']);
  assert.equal(body.rules.fraccionado, true);
  assert.equal(body.rules.onSuccess.mode, 'none');
  assert.equal(body.payload.deferredPolicyCheckout, true);
  assert.equal(body.payload.product, 'funerario');
  assert.equal(body.payload.cnpoliza, '1-101-88');
  assert.equal(body.payload.cnrecibo, 'REC-88');
  assert.equal(body.payload.requireFirstPayment, true);
  assert.equal(body.payload.requireDomiciliacion, true);

  const prevApi = process.env.NEXUS_API_KEY;
  try {
    process.env.NEXUS_API_KEY = 'nexus-server-key-test';
    let capturedCall = null;
    const session = await createNexusPaymentSession(body, {
      httpClient: {
        async post(url, postBody, config) {
          capturedCall = { url, postBody, headers: config.headers };
          return {
            status: 200,
            data: {
              success: true,
              data: {
                sid: '777',
                checkoutUrl: 'https://nexusqa.exelixitech.com/pagos/?sid=777',
              },
            },
          };
        },
      },
    });
    assert.match(capturedCall.url, /\/api\/flow\/checkout-link$/);
    assert.equal(capturedCall.headers['x-api-key'], 'nexus-server-key-test');
    assert.equal(session.redirect_url, 'https://nexusqa.exelixitech.com/pagos/?sid=777');
    assert.equal(session.sid, '777');
  } finally {
    if (prevApi === undefined) delete process.env.NEXUS_API_KEY; else process.env.NEXUS_API_KEY = prevApi;
  }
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
  const whatsappCalls = [];

  const router = createPaymentLinksRouter({
    hasApiKeyFn: () => true,
    fetchVisibilityFn: async () => null,
    resolveAllowedPayersFn: async () => null,
    resolveFlowContextFn: async () => ({ empresaId: 5, moduloGroupId: 13 }),
    sendWhatsappFn: async ({ toPhone, checkoutUrl }) => {
      whatsappCalls.push({ toPhone, checkoutUrl });
      const normalized = normalizeWhatsappPhone(toPhone);
      return normalized
        ? { sent: true, to: normalized }
        : { sent: false, to: null, error: 'Número inválido' };
    },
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
    createSessionFn: async (checkoutBody) => {
      sessionCalls += 1;
      return {
        redirect_url: `https://pagos.test/pagos/?sid=${sessionCalls}&emp=${checkoutBody.empresaId}&grp=${checkoutBody.moduloGroupId}&pol=${checkoutBody.payload.cnpoliza}`,
        sid: String(sessionCalls),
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
      whatsappPhone: '584241234567',
      state: {
        quote: { mprima: 6000, mprimaext: 120, primaCuotaInicial: 0, ptasa: 50 },
        tomador: { tipoDoc: 'V', identificacion: '11223344', nombre: 'Luis', apellido: 'Diaz', telefono: '04141112233' },
      },
    };

    // 400 when explicit whatsappPhone is invalid before calling emitPolicyFn
    const invalidPhoneRes = await fetch(`${authSrv.baseUrl}/api/payment-links/emit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, whatsappPhone: '123' }),
    });
    assert.equal(invalidPhoneRes.status, 400);
    assert.equal((await invalidPhoneRes.json()).code, 'INVALID_WHATSAPP_PHONE');
    assert.equal(emitCalls, 0);

    const r1 = await fetch(`${authSrv.baseUrl}/api/payment-links/emit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    assert.equal(r1.status, 201);
    const d1 = await r1.json();
    assert.equal(d1.policy.cnpoliza, '1-101-900');
    assert.match(d1.paymentUrl, /sid=1/);
    assert.match(d1.paymentUrl, /emp=5&grp=13/);
    assert.deepEqual(d1.whatsapp, { sent: true, to: '584241234567' });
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
    assert.match(d2.paymentUrl, /sid=2/);
    assert.deepEqual(d2.whatsapp, { sent: true, to: '584241234567' });
    assert.equal(emitCalls, 1);

    // /regenerate creates a new checkout-link URL on the existing policy without re-emitting and sends WhatsApp
    const r3 = await fetch(`${authSrv.baseUrl}/api/payment-links/regenerate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        flow: 'rcv',
        frecuencia: 'M',
        whatsappPhone: '0414-9998877',
        policy: d1.policy,
        state: payload.state,
      }),
    });
    assert.equal(r3.status, 200);
    const d3 = await r3.json();
    assert.match(d3.paymentUrl, /sid=3/);
    assert.deepEqual(d3.whatsapp, { sent: true, to: '584149998877' });
    assert.equal(whatsappCalls.length, 3);
    assert.equal(emitCalls, 1);
  } finally {
    await authSrv.close();
  }
});

test('normalizeWhatsappPhone, extractNexusTokenFromCheckoutUrl and sendPaymentLinkWhatsapp work as specified', async () => {
  assert.equal(normalizeWhatsappPhone('0424-1234567'), '584241234567');
  assert.equal(normalizeWhatsappPhone('+58 0424 123 4567'), '584241234567');
  assert.equal(normalizeWhatsappPhone('4241234567'), '584241234567');
  assert.equal(normalizeWhatsappPhone('584241234567'), '584241234567');
  assert.equal(normalizeWhatsappPhone('12345'), '');

  assert.equal(
    resolveInsuredPhoneFromState({
      sameInsured: false,
      tomador: { telefono: '04120001122' },
      asegurado: { telefono: '04249998877' },
    }, 'rcv'),
    '04249998877',
  );
  assert.equal(
    resolveInsuredPhoneFromState({
      funeral: {
        asegurados: [
          { parentesco: '2', telefono: '04120000001' },
          { parentesco: '1', telefono: '04145556677' },
        ],
      },
    }, 'personas'),
    '04145556677',
  );

  const sampleCheckoutUrl =
    'https://nexusqa.exelixitech.com/pagos/?nexus_token=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig&sid=3198&fk=LKcjXgJQJ2&wizardStep=5';
  assert.equal(
    extractNexusTokenFromCheckoutUrl(sampleCheckoutUrl),
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig',
  );

  const prevUrl = process.env.URL_RAYMUNDO;
  const prevTok = process.env.TOKEN_RAYMUNDO;
  try {
    process.env.URL_RAYMUNDO = 'https://produccion-n8n.oybew6.easypanel.host/webhook/';
    process.env.TOKEN_RAYMUNDO = 'raymundo-test-token';

    let sent = null;
    const res = await sendPaymentLinkWhatsapp({
      toPhone: '0424-1234567',
      checkoutUrl: sampleCheckoutUrl,
      httpClient: {
        async post(url, body, config) {
          sent = { url, body, headers: config.headers };
          return { status: 200, data: { ok: true } };
        },
      },
    });

    assert.deepEqual(res, { sent: true, to: '584241234567' });
    assert.equal(
      sent.url,
      'https://produccion-n8n.oybew6.easypanel.host/webhook/lamundial-poliza-pendiente-pago',
    );
    assert.equal(sent.headers['x-webhook-token'], 'raymundo-test-token');
    assert.deepEqual(sent.body, {
      to: '584241234567',
      nexus_token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig',
    });
  } finally {
    if (prevUrl === undefined) delete process.env.URL_RAYMUNDO; else process.env.URL_RAYMUNDO = prevUrl;
    if (prevTok === undefined) delete process.env.TOKEN_RAYMUNDO; else process.env.TOKEN_RAYMUNDO = prevTok;
  }
});
