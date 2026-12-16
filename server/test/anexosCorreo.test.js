/**
 * iTop R-095690: el anexo del plan (ej. Vida CAPRE) va adjunto en el correo «Pago confirmado».
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

const { urlsDescarga, descargarAnexosPdf, nombreAdjunto } = require('../src/services/anexosCorreo');
const { sendPagoRecibidoEmail } = require('../src/services/sendgridMailService');
const { createPaymentLinksRouter } = require('../src/routes/paymentLinks');

const PUB = 'https://nexusqa.exelixitech.com/nest-api-docs/api/v1/documents/pdf/anexo_902f9525.pdf';
const ANEXO = { codigo: 'BENEF_PREF', titulo: 'Beneficiario Preferencial', url: PUB };
const PDF = Buffer.from('%PDF-1.4\n%prueba\n');

function withEnv(vars, fn) {
  const backup = {};
  for (const k of Object.keys(vars)) {
    backup[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  return Promise.resolve().then(fn).finally(() => {
    for (const k of Object.keys(vars)) {
      if (backup[k] === undefined) delete process.env[k];
      else process.env[k] = backup[k];
    }
  });
}

test('urlsDescarga: primero nest-api interno, luego la pública solo en *.exelixitech.com', async () => {
  await withEnv({ NEST_API_URL: 'http://127.0.0.1:3002/' }, () => {
    assert.deepEqual(urlsDescarga(PUB), [
      'http://127.0.0.1:3002/api/v1/documents/pdf/anexo_902f9525.pdf',
      PUB,
    ]);
    // Host ajeno: solo la ruta interna, nunca se descarga del host ajeno.
    assert.deepEqual(urlsDescarga('https://malo.example.com/api/v1/documents/pdf/x.pdf'), [
      'http://127.0.0.1:3002/api/v1/documents/pdf/x.pdf',
    ]);
    // Rutas que no son un PDF de nest-api o con recorrido de carpetas: nada.
    assert.deepEqual(urlsDescarga('https://nexusqa.exelixitech.com/otra/ruta.pdf'), []);
    assert.deepEqual(urlsDescarga('https://nexusqa.exelixitech.com/api/v1/documents/pdf/../secreto.pdf'), []);
    assert.deepEqual(urlsDescarga('https://nexusqa.exelixitech.com/api/v1/documents/pdf/a/b.pdf'), []);
    assert.deepEqual(urlsDescarga('no es url'), []);
  });
});

test('descargarAnexosPdf: adjunta el PDF y usa la pública si la interna falla', async () => {
  const llamadas = [];
  const httpGet = async (url) => {
    llamadas.push(url);
    if (url.startsWith('http://127.0.0.1')) throw new Error('ECONNREFUSED');
    return { data: PDF };
  };
  const r = await withEnv({ NEST_API_URL: 'http://127.0.0.1:3002' }, () =>
    descargarAnexosPdf([ANEXO], { cnpoliza: '1-19-190001491', httpGet, log: { warn() {} } }));
  assert.equal(llamadas.length, 2);
  assert.equal(r.adjuntos.length, 1);
  assert.equal(r.adjuntos[0].type, 'application/pdf');
  assert.equal(r.adjuntos[0].disposition, 'attachment');
  assert.equal(r.adjuntos[0].filename, 'Beneficiario Preferencial - 1-19-190001491.pdf');
  assert.equal(Buffer.from(r.adjuntos[0].content, 'base64').toString('latin1'), PDF.toString('latin1'));
  assert.deepEqual(r.fallidos, []);
});

test('descargarAnexosPdf: si no es PDF no se adjunta y no lanza', async () => {
  const r = await descargarAnexosPdf([ANEXO, { url: 'ftp://x/y.pdf' }, null], {
    httpGet: async () => ({ data: Buffer.from('<html>error</html>') }),
    log: { warn() {} },
  });
  assert.equal(r.anexos.length, 1);
  assert.equal(r.adjuntos.length, 0);
  assert.deepEqual(r.fallidos, [PUB]);
});

test('nombreAdjunto: sin acentos ni caracteres raros', () => {
  assert.equal(nombreAdjunto({ titulo: 'Anexo «Beneficiario» Preferencial/CAPRE' }, 0, '1-19-1'), 'Anexo Beneficiario PreferencialCAPRE - 1-19-1.pdf');
  assert.equal(nombreAdjunto({}, 1, ''), 'Anexo 2.pdf');
});

function fakeMail() {
  const enviados = [];
  return {
    enviados,
    setApiKey() {},
    async send(msg) { enviados.push(msg); return [{ headers: {} }]; },
  };
}

test('sendPagoRecibidoEmail: adjunta el anexo y lo pasa a la plantilla', async () => {
  const mail = fakeMail();
  await withEnv({ SENDGRID_API_KEY: 'SG.x', SENDGRID_TEMPLATE_PAGO_RECIBIDO_ID: 'd-2', MAIL_REDIRECT: undefined }, async () => {
    const r = await sendPagoRecibidoEmail({
      toEmail: 'cliente@correo.com',
      cnpoliza: '1-19-190001491',
      cnrecibo: 'R-1',
      amountUsd: 10,
      paidDate: '2026-12-16',
      urlpoliza: 'https://qaapi.lamundialdeseguros.com/sis2000/poliza/1/',
      urlAnexos: [ANEXO],
      descargarAnexos: async (lista, { cnpoliza }) => ({
        anexos: lista,
        adjuntos: [{ content: 'QQ==', filename: `Anexo - ${cnpoliza}.pdf`, type: 'application/pdf', disposition: 'attachment' }],
      }),
      mailClient: mail,
    });
    assert.equal(r.sent, true);
  });
  const msg = mail.enviados[0];
  assert.equal(msg.attachments.length, 1);
  assert.equal(msg.attachments[0].filename, 'Anexo - 1-19-190001491.pdf');
  assert.equal(msg.dynamicTemplateData.urlAnexo, PUB);
  assert.deepEqual(msg.dynamicTemplateData.anexos, [{ titulo: 'Beneficiario Preferencial', url: PUB }]);
});

test('sendPagoRecibidoEmail: sin anexos queda igual que antes; si la descarga falla igual envía', async () => {
  const mail = fakeMail();
  await withEnv({ SENDGRID_API_KEY: 'SG.x', SENDGRID_TEMPLATE_PAGO_RECIBIDO_ID: 'd-2', MAIL_REDIRECT: undefined }, async () => {
    await sendPagoRecibidoEmail({ toEmail: 'a@b.com', cnpoliza: 'P', cnrecibo: 'R', mailClient: mail });
    const r = await sendPagoRecibidoEmail({
      toEmail: 'a@b.com', cnpoliza: 'P', cnrecibo: 'R', urlAnexos: [ANEXO],
      descargarAnexos: async () => { throw new Error('caído'); },
      mailClient: mail,
    });
    assert.equal(r.sent, true);
  });
  for (const msg of mail.enviados) {
    assert.equal('attachments' in msg, false);
    assert.equal('anexos' in msg.dynamicTemplateData, false);
  }
});

test('POST /notify pasa url_anexos del payload al correo de pago recibido', async () => {
  const emailCalls = [];
  const router = createPaymentLinksRouter({
    activateReceiptFn: async () => 'https://qaapi.lamundialdeseguros.com/sis2000/ingreso_caja/1/',
    sendPagoRecibidoWhatsappFn: async () => ({ sent: false }),
    sendPagoRecibidoEmailFn: async (args) => { emailCalls.push(args); return { sent: true }; },
  });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.nexusMetadata = {}; req.empresa = { id: 1 }; next(); });
  app.use('/api/payment-links', router);
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const r = await fetch(`${base}/api/payment-links/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status: 'ok',
        paymentVerified: true,
        payment: { method: 'otp', transactionId: 'tx-anx', amount: 100, paidOn: '2026-12-16' },
        payload: { cnpoliza: '1-19-190001491', cnrecibo: 'REC-ANX-1', customerEmail: 'c@d.com', url_anexos: [ANEXO] },
      }),
    });
    assert.equal(r.status, 200);
    assert.equal(emailCalls.length, 1);
    assert.deepEqual(emailCalls[0].urlAnexos, [ANEXO]);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
