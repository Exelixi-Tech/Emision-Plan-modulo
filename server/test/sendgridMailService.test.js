const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  normalizeEmail,
  resolveInsuredEmailFromState,
  formatUsdForEmail,
  formatBsForEmail,
  resolveTemplateId,
  sendCuotaPendienteEmail,
  sendPagoRecibidoEmail,
} = require('../src/services/sendgridMailService');

function withEnv(vars, fn) {
  const backup = {};
  for (const k of Object.keys(vars)) {
    backup[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const k of Object.keys(vars)) {
        if (backup[k] === undefined) delete process.env[k];
        else process.env[k] = backup[k];
      }
    });
}

test('normalizeEmail, resolveInsuredEmailFromState & formatBsForEmail work as expected', () => {
  assert.equal(normalizeEmail('  Maria.Perez@Example.COM '), 'maria.perez@example.com');
  assert.equal(normalizeEmail('correo-invalido'), '');
  assert.equal(normalizeEmail(''), '');

  assert.equal(formatUsdForEmail(25.5), '25,50');
  assert.equal(formatBsForEmail(24085.5), '24.085,50');
  assert.equal(formatBsForEmail(0), '');

  assert.equal(
    resolveInsuredEmailFromState({
      sameInsured: false,
      tomador: { email: 'tomador@test.com' },
      asegurado: { email: 'asegurado@test.com' },
    }, 'rcv'),
    'asegurado@test.com',
  );
  assert.equal(
    resolveInsuredEmailFromState({
      sameInsured: true,
      tomador: { email: 'tomador@test.com' },
      asegurado: { email: 'asegurado@test.com' },
    }, 'rcv'),
    'tomador@test.com',
  );
  assert.equal(
    resolveInsuredEmailFromState({
      tomador: { email: 'tomador@test.com' },
      funeral: {
        asegurados: [
          { parentesco: '2', email: 'familiar@test.com' },
          { parentesco: '1', email: 'titular@test.com' },
        ],
      },
    }, 'personas'),
    'titular@test.com',
  );
});

test('resolveTemplateId prefers descriptive env names and falls back to SENDGRID_TEMPLATE_1_ID / 2_ID', async () => {
  await withEnv(
    {
      SENDGRID_TEMPLATE_CUOTA_PENDIENTE_ID: 'd-desc-1',
      SENDGRID_TEMPLATE_1_ID: 'd-legacy-1',
      SENDGRID_TEMPLATE_PAGO_RECIBIDO_ID: undefined,
      SENDGRID_TEMPLATE_2_ID: 'd-legacy-2',
    },
    async () => {
      assert.equal(resolveTemplateId('cuota_pendiente'), 'd-desc-1');
      assert.equal(resolveTemplateId('pago_recibido'), 'd-legacy-2');
    },
  );
});

test('sendCuotaPendienteEmail & sendPagoRecibidoEmail send dynamic templates and honor MAIL_REDIRECT', async () => {
  const sentMessages = [];
  const fakeMailClient = {
    setApiKey(k) { this.apiKey = k; },
    async send(msg) {
      sentMessages.push(msg);
      return [{ headers: { 'x-message-id': `sg-msg-${sentMessages.length}` } }];
    },
  };

  await withEnv(
    {
      SENDGRID_API_KEY: 'SG.test-key',
      SENDGRID_FROM_EMAIL: 'info@lamundialdeseguros.com',
      SENDGRID_FROM_NAME: 'La Mundial de Seguros',
      SENDGRID_TEMPLATE_CUOTA_PENDIENTE_ID: 'd-cuota-pendiente',
      SENDGRID_TEMPLATE_PAGO_RECIBIDO_ID: 'd-pago-recibido',
      MAIL_REDIRECT: undefined,
      NODE_ENV: undefined,
    },
    async () => {
      const r1 = await sendCuotaPendienteEmail({
        toEmail: 'Cliente@Correo.com',
        insuredName: 'María Pérez',
        cnpoliza: 'C-8-00000',
        cnrecibo: 'LM-100',
        planName: 'Salud Integral',
        subtitle: '1ª de 4 cuotas',
        fraccionado: true,
        amountUsd: 25.5,
        amountVes: 1275,
        dueDate: '2026-12-15',
        checkoutUrl: 'https://nexusqa.exelixitech.com/pagos/?sid=3198',
        mailClient: fakeMailClient,
      });

      assert.equal(r1.sent, true);
      assert.equal(r1.to, 'cliente@correo.com');
      assert.equal(r1.messageId, 'sg-msg-1');
      assert.equal(sentMessages[0].templateId, 'd-cuota-pendiente');
      assert.deepEqual(sentMessages[0].from, {
        email: 'info@lamundialdeseguros.com',
        name: 'La Mundial de Seguros',
      });
      assert.equal(sentMessages[0].dynamicTemplateData.poliza, 'C-8-00000');
      assert.equal(sentMessages[0].dynamicTemplateData.montoUsd, '25,50');
      assert.equal(sentMessages[0].dynamicTemplateData.montoBs, '1.275,00');
      assert.equal(sentMessages[0].dynamicTemplateData.vencimiento, '15/12/2026');
      assert.equal(sentMessages[0].dynamicTemplateData.esFraccionado, true);

      // Con MAIL_REDIRECT activo en QA
      process.env.MAIL_REDIRECT = 'qa-tester@example.com';
      const r2 = await sendPagoRecibidoEmail({
        toEmail: 'cliente@correo.com',
        insuredName: 'María Pérez',
        cnrecibo: 'LM-987654',
        cnpoliza: 'C-6-1697',
        amountUsd: 25.5,
        amountVes: 1275,
        paidDate: '2026-12-15',
        reference: '00451298',
        urlpoliza: 'https://qaapi.lamundialdeseguros.com/sis2000/poliza/C-6-1697/2026/10/',
        urlIngresoCaja: 'https://qaapi.lamundialdeseguros.com/sis2000/ingreso_caja/25251/',
        mailClient: fakeMailClient,
      });

      assert.equal(r2.sent, true);
      assert.equal(r2.to, 'qa-tester@example.com');
      assert.equal(r2.originalTo, 'cliente@correo.com');
      assert.equal(r2.redirected, true);
      assert.equal(sentMessages[1].templateId, 'd-pago-recibido');
      assert.match(sentMessages[1].dynamicTemplateData.subject, /\[QA -> cliente@correo\.com\]$/);
      assert.equal(sentMessages[1].dynamicTemplateData.recibo, 'LM-987654');
      assert.equal(sentMessages[1].dynamicTemplateData.poliza, 'C-6-1697');
      assert.equal(sentMessages[1].dynamicTemplateData.urlPoliza, 'https://qaapi.lamundialdeseguros.com/sis2000/poliza/C-6-1697/2026/10/');
      assert.equal(sentMessages[1].dynamicTemplateData.urlIngresoCaja, 'https://qaapi.lamundialdeseguros.com/sis2000/ingreso_caja/25251/');

      // En producción MAIL_REDIRECT se ignora para no desviar correos de asegurados reales
      process.env.NODE_ENV = 'production';
      const r3 = await sendPagoRecibidoEmail({
        toEmail: 'asegurado-real@correo.com',
        insuredName: 'María Pérez',
        cnrecibo: 'LM-987654',
        cnpoliza: 'C-6-1697',
        amountUsd: 25.5,
        paidDate: '2026-12-15',
        mailClient: fakeMailClient,
      });
      assert.equal(r3.sent, true);
      assert.equal(r3.to, 'asegurado-real@correo.com');
      assert.equal(r3.redirected, undefined);
      assert.equal(sentMessages[2].to, 'asegurado-real@correo.com');
    },
  );
});

test('SendGrid HTML templates and *.testdata.json files exist and cover all Handlebars variables', () => {
  const templatesDir = path.join(__dirname, '..', 'templates', 'sendgrid');
  const pairs = ['poliza-cuota-pendiente', 'pago-recibido-poliza'];

  for (const baseName of pairs) {
    const htmlPath = path.join(templatesDir, `${baseName}.html`);
    const jsonPath = path.join(templatesDir, `${baseName}.testdata.json`);
    assert.equal(fs.existsSync(htmlPath), true, `Missing ${htmlPath}`);
    assert.equal(fs.existsSync(jsonPath), true, `Missing ${jsonPath}`);

    const html = fs.readFileSync(htmlPath, 'utf8');
    const testData = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));

    const vars = new Set();
    const re = /\{\{\s*(?:#if\s+)?([a-zA-Z0-9_]+)\s*\}\}/g;
    let m;
    while ((m = re.exec(html)) !== null) {
      if (m[1] !== 'else') vars.add(m[1]);
    }
    for (const key of vars) {
      assert.equal(
        Object.prototype.hasOwnProperty.call(testData, key),
        true,
        `${baseName}.testdata.json is missing variable {{${key}}}`,
      );
    }
  }
});
