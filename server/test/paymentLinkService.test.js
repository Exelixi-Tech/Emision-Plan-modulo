const test = require('node:test');
const assert = require('node:assert/strict');
require('../src/services/rcvFraccionadoService').__setLoaderForTests(async () => []); // sin red en tests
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
  resolveInsuredNameFromState,
  formatUsdForWhatsapp,
  formatDateDMY,
  extractCheckoutUrlSuffix,
  extractPolizaPdfSuffix,
  extractIngresoCajaSuffix,
  extractNexusTokenFromCheckoutUrl,
  sendCuotaPendienteWhatsapp,
  sendPagoRecibidoWhatsapp,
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
        email: 'ana@perez.test',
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
    notifyUrl: 'http://127.0.0.1:4004/api/payment-links/notify',
  });

  assert.equal(body.empresaId, 5);
  assert.equal(body.moduloGroupId, 13);
  assert.deepEqual(body.rules.methods, ['mobile', 'otp']);
  assert.equal(body.rules.fraccionado, true);
  assert.equal(body.rules.onSuccess.mode, 'none');
  assert.equal(body.rules.onSuccess.webhookUrl, 'http://127.0.0.1:4004/api/payment-links/notify');
  assert.equal(body.payload.notifyUrl, 'http://127.0.0.1:4004/api/payment-links/notify');
  assert.equal(body.payload.whatsappPhone, '584141234567');
  assert.equal(body.payload.customerEmail, 'ana@perez.test');
  assert.equal(body.payload.insuredName, 'Ana Perez');
  assert.equal(body.payload.amountUsd, checkoutInfo.totalUsd);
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
  const pendingEmailCalls = [];

  const router = createPaymentLinksRouter({
    hasApiKeyFn: () => true,
    fetchVisibilityFn: async () => null,
    resolveAllowedPayersFn: async () => null,
    resolveFlowContextFn: async () => ({ empresaId: 5, moduloGroupId: 13 }),
    sendWhatsappFn: async ({ toPhone, insuredName, cnpoliza, amountUsd, dueDate, checkoutUrl }) => {
      whatsappCalls.push({ toPhone, insuredName, cnpoliza, amountUsd, dueDate, checkoutUrl });
      const normalized = normalizeWhatsappPhone(toPhone);
      return normalized
        ? { sent: true, to: normalized }
        : { sent: false, to: null, error: 'Número inválido' };
    },
    sendCuotaPendienteEmailFn: async (args) => {
      pendingEmailCalls.push(args);
      return args.toEmail
        ? { sent: true, to: args.toEmail }
        : { sent: false, to: null, skipped: true };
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
      customerEmail: 'luis@diaz.test',
      state: {
        quote: { mprima: 6000, mprimaext: 120, primaCuotaInicial: 0, ptasa: 50 },
        tomador: { tipoDoc: 'V', identificacion: '11223344', nombre: 'Luis', apellido: 'Diaz', telefono: '04141112233', email: 'luis@diaz.test' },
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

    // 400 when explicit customerEmail is invalid before calling emitPolicyFn
    const invalidEmailRes = await fetch(`${authSrv.baseUrl}/api/payment-links/emit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, customerEmail: 'correo-malo' }),
    });
    assert.equal(invalidEmailRes.status, 400);
    assert.equal((await invalidEmailRes.json()).code, 'INVALID_EMAIL');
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
    assert.deepEqual(d1.email, { sent: true, to: 'luis@diaz.test' });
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
    assert.deepEqual(d2.email, { sent: true, to: 'luis@diaz.test' });
    assert.equal(emitCalls, 1);

    // /regenerate creates a new checkout-link URL on the existing policy without re-emitting and sends WhatsApp + email
    const r3 = await fetch(`${authSrv.baseUrl}/api/payment-links/regenerate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        flow: 'rcv',
        frecuencia: 'M',
        whatsappPhone: '0414-9998877',
        customerEmail: 'nuevo@correo.test',
        policy: d1.policy,
        state: payload.state,
      }),
    });
    assert.equal(r3.status, 200);
    const d3 = await r3.json();
    assert.match(d3.paymentUrl, /sid=3/);
    assert.deepEqual(d3.whatsapp, { sent: true, to: '584149998877' });
    assert.deepEqual(d3.email, { sent: true, to: 'nuevo@correo.test' });
    assert.equal(whatsappCalls.length, 3);
    assert.equal(pendingEmailCalls.length, 3);
    assert.equal(pendingEmailCalls[2].toEmail, 'nuevo@correo.test');
    assert.equal(whatsappCalls[0].insuredName, 'Luis Diaz');
    assert.equal(whatsappCalls[0].cnpoliza, '1-101-900');
    assert.equal(whatsappCalls[0].amountUsd, 10);
    assert.match(whatsappCalls[0].dueDate, /^\d{2}\/\d{2}\/\d{4}$/);
    assert.equal(emitCalls, 1);
  } finally {
    await authSrv.close();
  }
});

test('Meta WhatsApp templates poliza_cuota_pendiente_qa and pago_recibido_poliza_qa format body and URL suffixes correctly', async () => {
  assert.equal(normalizeWhatsappPhone('0424-1234567'), '584241234567');
  assert.equal(normalizeWhatsappPhone('+58 0424 123 4567'), '584241234567');
  assert.equal(normalizeWhatsappPhone('4241234567'), '584241234567');
  assert.equal(normalizeWhatsappPhone('584241234567'), '584241234567');
  assert.equal(normalizeWhatsappPhone('12345'), '');
  assert.equal(formatUsdForWhatsapp(25.5), '25,50');
  assert.equal(formatDateDMY('2026-12-15T10:30:00.000Z'), '15/12/2026');
  assert.equal(formatDateDMY('15/12/2026'), '15/12/2026');

  assert.equal(
    resolveInsuredNameFromState({
      sameInsured: false,
      tomador: { nombre: 'Pedro', apellido: 'Gomez' },
      asegurado: { nombre: 'Maria', apellido: 'Perez' },
    }, 'rcv'),
    'Maria Perez',
  );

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
  assert.equal(
    extractCheckoutUrlSuffix(sampleCheckoutUrl),
    '?nexus_token=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig&sid=3198&fk=LKcjXgJQJ2&wizardStep=5',
  );
  assert.equal(
    extractPolizaPdfSuffix('https://qaapi.lamundialdeseguros.com/sis2000/poliza/C-6-1697/2026/10/'),
    'C-6-1697/2026/10/',
  );
  assert.equal(
    extractIngresoCajaSuffix('https://qaapi.lamundialdeseguros.com/sis2000/ingreso_caja/25251/'),
    '25251/',
  );

  const prevUrl = process.env.URL_RAYMUNDO;
  const prevTok = process.env.TOKEN_RAYMUNDO;
  try {
    process.env.URL_RAYMUNDO = 'https://graph.facebook.com/v26.0/1197253286807352/messages';
    process.env.TOKEN_RAYMUNDO = 'meta-bearer-test-token';

    const sentCalls = [];
    const mockHttp = {
      async post(url, body, config) {
        sentCalls.push({ url, body, headers: config.headers });
        return { status: 200, data: { messages: [{ id: 'wamid.test.1' }] } };
      },
    };

    const res1 = await sendCuotaPendienteWhatsapp({
      toPhone: '0414-1234567',
      insuredName: 'María Pérez',
      cnpoliza: 'C-8-00000',
      amountUsd: 25.5,
      dueDate: '2026-12-15',
      checkoutUrl: sampleCheckoutUrl,
      httpClient: mockHttp,
    });
    assert.equal(res1.sent, true);
    assert.equal(res1.to, '584141234567');
    assert.equal(res1.messageId, 'wamid.test.1');
    assert.equal(sentCalls[0].url, 'https://graph.facebook.com/v26.0/1197253286807352/messages');
    assert.equal(sentCalls[0].headers.Authorization, 'Bearer meta-bearer-test-token');
    assert.deepEqual(sentCalls[0].body, {
      messaging_product: 'whatsapp',
      to: '584141234567',
      type: 'template',
      template: {
        name: 'poliza_cuota_pendiente_qa',
        language: { code: 'es' },
        components: [
          {
            type: 'body',
            parameters: [
              { type: 'text', text: 'María Pérez' },
              { type: 'text', text: 'C-8-00000' },
              { type: 'text', text: '25,50' },
              { type: 'text', text: '15/12/2026' },
            ],
          },
          {
            type: 'button',
            sub_type: 'url',
            index: '0',
            parameters: [
              {
                type: 'text',
                text: '?nexus_token=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig&sid=3198&fk=LKcjXgJQJ2&wizardStep=5',
              },
            ],
          },
        ],
      },
    });

    // Alias retrocompatible
    assert.equal(sendPaymentLinkWhatsapp, sendCuotaPendienteWhatsapp);

    const res2 = await sendPagoRecibidoWhatsapp({
      toPhone: '0414-1234567',
      insuredName: 'María Pérez',
      cnrecibo: 'LM-987654',
      cnpoliza: 'C-8-00000',
      amountUsd: 25.5,
      paidDate: '2026-12-15',
      urlpoliza: 'https://qaapi.lamundialdeseguros.com/sis2000/poliza/C-6-1697/2026/10/',
      urlIngresoCaja: 'https://qaapi.lamundialdeseguros.com/sis2000/ingreso_caja/25251/',
      httpClient: mockHttp,
    });
    assert.equal(res2.sent, true);
    assert.deepEqual(sentCalls[1].body, {
      messaging_product: 'whatsapp',
      to: '584141234567',
      type: 'template',
      template: {
        name: 'pago_recibido_poliza_qa',
        language: { code: 'es' },
        components: [
          {
            type: 'body',
            parameters: [
              { type: 'text', text: 'María Pérez' },
              { type: 'text', text: 'LM-987654' },
              { type: 'text', text: 'C-8-00000' },
              { type: 'text', text: '25,50' },
              { type: 'text', text: '15/12/2026' },
            ],
          },
          {
            type: 'button',
            sub_type: 'url',
            index: '0',
            parameters: [{ type: 'text', text: 'C-6-1697/2026/10/' }],
          },
          {
            type: 'button',
            sub_type: 'url',
            index: '1',
            parameters: [{ type: 'text', text: '25251/' }],
          },
        ],
      },
    });
  } finally {
    if (prevUrl === undefined) delete process.env.URL_RAYMUNDO; else process.env.URL_RAYMUNDO = prevUrl;
    if (prevTok === undefined) delete process.env.TOKEN_RAYMUNDO; else process.env.TOKEN_RAYMUNDO = prevTok;
  }
});

test('POST /api/payment-links/notify activates receipt in Sis2000, sends Meta WhatsApp + SendGrid email and enforces idempotency', async () => {
  let activateCalls = 0;
  const waCalls = [];
  const emailCalls = [];
  let failWhatsapp = false;
  let failEmail = false;
  let simulateCollectionError = false;

  const router = createPaymentLinksRouter({
    activateReceiptFn: async (_state, { cnrecibo, metadata }) => {
      activateCalls += 1;
      if (simulateCollectionError) {
        metadata.collectionError = 'Error Sis2000';
        return undefined;
      }
      metadata.collection = { ingresoCaja: `https://qaapi.lamundialdeseguros.com/sis2000/ingreso_caja/25251/` };
      return `https://qaapi.lamundialdeseguros.com/sis2000/ingreso_caja/25251/`;
    },
    sendPagoRecibidoWhatsappFn: async (args) => {
      waCalls.push(args);
      if (failWhatsapp) throw new Error('Meta unavailable');
      return { sent: true, to: '584141234567' };
    },
    sendPagoRecibidoEmailFn: async (args) => {
      emailCalls.push(args);
      if (failEmail) throw new Error('SendGrid unavailable');
      return { sent: true, to: args.toEmail || 'maria@perez.test' };
    },
  });

  const srv = await startTestServer(router, {});
  try {
    // 1. paymentVerified: false -> 200 ignored without activating
    let r = await fetch(`${srv.baseUrl}/api/payment-links/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'error', paymentVerified: false, payload: { cnrecibo: 'REC-1' } }),
    });
    assert.equal(r.status, 200);
    let body = await r.json();
    assert.equal(body.activated, false);
    assert.equal(body.ignored, true);
    assert.equal(activateCalls, 0);

    // 2. collectionError -> 502 without sending WhatsApp
    simulateCollectionError = true;
    r = await fetch(`${srv.baseUrl}/api/payment-links/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status: 'ok',
        paymentVerified: true,
        payment: { method: 'otp', transactionId: 'tx-1', amount: 1275, paidOn: '2026-12-15' },
        payload: { cnpoliza: 'C-8-00000', cnrecibo: 'REC-ERR' },
      }),
    });
    assert.equal(r.status, 502);
    assert.equal((await r.json()).code, 'COLLECTION_ACTIVATE_ERROR');
    assert.equal(waCalls.length, 0);
    simulateCollectionError = false;

    // 3. Valid notification -> activates + sends Meta WhatsApp + SendGrid email + returns url_ingreso_caja
    const validBody = {
      status: 'ok',
      paymentVerified: true,
      payment: { method: 'otp', transactionId: 'tx-ok', reference: 'REF-100', amount: 1275, paidOn: '2026-12-15' },
      checkout: { totalUsd: 25.5, totalVes: 1275, exchangeRate: 50 },
      payload: {
        cnpoliza: 'C-6-1697',
        cnrecibo: 'REC-25251',
        urlpoliza: 'https://qaapi.lamundialdeseguros.com/sis2000/poliza/C-6-1697/2026/10/',
        whatsappPhone: '584141234567',
        customerEmail: 'maria@perez.test',
        insuredName: 'María Pérez',
        amountUsd: 25.5,
      },
    };
    r = await fetch(`${srv.baseUrl}/api/payment-links/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validBody),
    });
    assert.equal(r.status, 200);
    body = await r.json();
    assert.equal(body.success, true);
    assert.equal(body.activated, true);
    assert.equal(body.url_ingreso_caja, 'https://qaapi.lamundialdeseguros.com/sis2000/ingreso_caja/25251/');
    assert.deepEqual(body.whatsapp, { sent: true, to: '584141234567' });
    assert.deepEqual(body.email, { sent: true, to: 'maria@perez.test' });
    assert.equal(waCalls.length, 1);
    assert.equal(emailCalls.length, 1);
    assert.equal(emailCalls[0].toEmail, 'maria@perez.test');
    assert.equal(emailCalls[0].reference, 'REF-100');
    assert.equal(waCalls[0].cnrecibo, 'REC-25251');
    assert.equal(waCalls[0].cnpoliza, 'C-6-1697');

    // 4. Duplicate notification -> idempotent: true without double activation/WhatsApp/email
    r = await fetch(`${srv.baseUrl}/api/payment-links/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validBody),
    });
    assert.equal(r.status, 200);
    body = await r.json();
    assert.equal(body.idempotent, true);
    assert.equal(activateCalls, 2);
    assert.equal(waCalls.length, 1);
    assert.equal(emailCalls.length, 1);

    // Póliza RCV aparte: se cobran los dos recibos; el fallo del segundo no tumba la activación.
    const before = activateCalls;
    r = await fetch(`${srv.baseUrl}/api/payment-links/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...validBody,
        payload: { ...validBody.payload, cnrecibo: 'REC-DOS', cnpolizaRcv: '26-1-2', cnreciboRcv: 'REC-RCV' },
      }),
    });
    assert.equal(r.status, 200);
    body = await r.json();
    assert.equal(activateCalls, before + 2);
    assert.equal(body.polizaRcv.cnrecibo, 'REC-RCV');
    assert.deepEqual(body.polizaRcv.cobro, { estado: 'cobrado' });
    activateCalls = before;
    waCalls.length = 1;
    emailCalls.length = 1;

    // 5. WhatsApp & SendGrid errors do not fail 200 activation
    failWhatsapp = true;
    failEmail = true;
    r = await fetch(`${srv.baseUrl}/api/payment-links/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...validBody,
        payload: { ...validBody.payload, cnrecibo: 'REC-WA-FAIL' },
      }),
    });
    assert.equal(r.status, 200);
    body = await r.json();
    assert.equal(body.activated, true);
    assert.equal(body.whatsapp.sent, false);
    assert.equal(body.email.sent, false);
  } finally {
    await srv.close();
  }
});

test('deferredNotifyAuth enforces DEFERRED_NOTIFY_SECRET strictly (fail-closed)', async () => {
  const jwt = require('jsonwebtoken');
  const { deferredNotifyAuth } = require('../src/routes/paymentLinks');

  const prevEnabled = process.env.NEXUS_AUTH_ENABLED;
  const prevSecret = process.env.TENANT_TOKEN_SECRET;
  const prevDeferredSecret = process.env.DEFERRED_NOTIFY_SECRET;
  try {
    process.env.NEXUS_AUTH_ENABLED = 'true';
    process.env.TENANT_TOKEN_SECRET = 'test-tenant-secret-123';
    process.env.DEFERRED_NOTIFY_SECRET = 'shared-deferred-secret';

    const pagosToken = jwt.sign(
      { type: 'tenant_access', empresaId: 12, submoduloId: 40, metadata: {} },
      'test-tenant-secret-123',
    );

    const runAuth = (headers, remoteAddress = '10.0.0.5') => new Promise((resolve) => {
      const req = { headers, socket: { remoteAddress } };
      const res = {
        statusCode: 200,
        body: null,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; resolve({ nextCalled: false, req, res: this }); return this; },
      };
      deferredNotifyAuth(req, res, () => resolve({ nextCalled: true, req, res }));
    });

    // Secreto compartido correcto -> pasa
    let r = await runAuth({ 'x-deferred-notify-secret': 'shared-deferred-secret' });
    assert.equal(r.nextCalled, true);

    // Solo JWT de Pagos -> 401
    r = await runAuth({ authorization: `Bearer ${pagosToken}` });
    assert.equal(r.nextCalled, false);
    assert.equal(r.res.statusCode, 401);
    assert.equal(r.res.body.code, 'DEFERRED_NOTIFY_UNAUTHORIZED');

    // 127.0.0.1 sin secreto -> 401
    r = await runAuth({}, '127.0.0.1');
    assert.equal(r.nextCalled, false);
    assert.equal(r.res.statusCode, 401);

    // Sin secreto ni token con NEXUS_AUTH_ENABLED=false -> 401
    process.env.NEXUS_AUTH_ENABLED = 'false';
    r = await runAuth({ authorization: `Bearer ${pagosToken}` }, '127.0.0.1');
    assert.equal(r.nextCalled, false);
    assert.equal(r.res.statusCode, 401);

    // Secreto inválido -> 401
    r = await runAuth({ 'x-deferred-notify-secret': 'wrong-secret' });
    assert.equal(r.nextCalled, false);
    assert.equal(r.res.statusCode, 401);

    // Sin DEFERRED_NOTIFY_SECRET configurado -> 503 fail-closed
    delete process.env.DEFERRED_NOTIFY_SECRET;
    r = await runAuth({ 'x-deferred-notify-secret': 'shared-deferred-secret' }, '127.0.0.1');
    assert.equal(r.nextCalled, false);
    assert.equal(r.res.statusCode, 503);
    assert.equal(r.res.body.code, 'DEFERRED_NOTIFY_MISCONFIGURED');
  } finally {
    if (prevEnabled === undefined) delete process.env.NEXUS_AUTH_ENABLED; else process.env.NEXUS_AUTH_ENABLED = prevEnabled;
    if (prevSecret === undefined) delete process.env.TENANT_TOKEN_SECRET; else process.env.TENANT_TOKEN_SECRET = prevSecret;
    if (prevDeferredSecret === undefined) delete process.env.DEFERRED_NOTIFY_SECRET; else process.env.DEFERRED_NOTIFY_SECRET = prevDeferredSecret;
  }
});

test('WhatsApp templates refuse QA fallback when NODE_ENV=production and env vars are unset', async () => {
  const prevEnv = process.env.NODE_ENV;
  const prevT1 = process.env.WHATSAPP_TEMPLATE_CUOTA_PENDIENTE;
  const prevT2 = process.env.WHATSAPP_TEMPLATE_PAGO_RECIBIDO;
  const prevUrl = process.env.URL_RAYMUNDO;
  const prevTok = process.env.TOKEN_RAYMUNDO;
  let called = 0;
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.WHATSAPP_TEMPLATE_CUOTA_PENDIENTE;
    delete process.env.WHATSAPP_TEMPLATE_PAGO_RECIBIDO;
    process.env.URL_RAYMUNDO = 'https://graph.example/messages';
    process.env.TOKEN_RAYMUNDO = 'tok';

    const mockHttp = { async post() { called += 1; return { status: 200, data: {} }; } };
    const r1 = await sendCuotaPendienteWhatsapp({
      toPhone: '04141234567',
      insuredName: 'Ana',
      cnpoliza: 'P-1',
      amountUsd: 10,
      dueDate: '2026-12-21',
      checkoutUrl: 'https://nexus.test/pagos/?sid=1',
      httpClient: mockHttp,
    });
    assert.equal(r1.sent, false);
    assert.match(r1.error, /WHATSAPP_TEMPLATE_CUOTA_PENDIENTE/);

    const r2 = await sendPagoRecibidoWhatsapp({
      toPhone: '04141234567',
      insuredName: 'Ana',
      cnrecibo: 'R-1',
      cnpoliza: 'P-1',
      amountUsd: 10,
      paidDate: '2026-12-21',
      urlpoliza: 'https://api.test/poliza/P-1/2026/12/',
      urlIngresoCaja: 'https://api.test/ingreso_caja/1/',
      httpClient: mockHttp,
    });
    assert.equal(r2.sent, false);
    assert.match(r2.error, /WHATSAPP_TEMPLATE_PAGO_RECIBIDO/);
    assert.equal(called, 0);
  } finally {
    if (prevEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevEnv;
    if (prevT1 === undefined) delete process.env.WHATSAPP_TEMPLATE_CUOTA_PENDIENTE; else process.env.WHATSAPP_TEMPLATE_CUOTA_PENDIENTE = prevT1;
    if (prevT2 === undefined) delete process.env.WHATSAPP_TEMPLATE_PAGO_RECIBIDO; else process.env.WHATSAPP_TEMPLATE_PAGO_RECIBIDO = prevT2;
    if (prevUrl === undefined) delete process.env.URL_RAYMUNDO; else process.env.URL_RAYMUNDO = prevUrl;
    if (prevTok === undefined) delete process.env.TOKEN_RAYMUNDO; else process.env.TOKEN_RAYMUNDO = prevTok;
  }
});
