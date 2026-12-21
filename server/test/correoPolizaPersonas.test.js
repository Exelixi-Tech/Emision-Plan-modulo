'use strict';
// Correo «póliza emitida» de personas con cuadro + anexos (iTop R-095690, hallazgo QA 16-dic).
const test = require('node:test');
const assert = require('node:assert/strict');
const { armarCorreoPolizaPersonas, enviarCorreoPolizaPersonas } = require('../src/services/correoPolizaPersonas');

const silencio = { log() {}, warn() {} };
const state = {
  paymentVerified: true,
  tomador: { nombre: 'ANA', apellido: 'PEREZ', email: 'tomador@correo.com' },
  funeral: { asegurados: [{ parentesco: '1', email: 'Titular@Correo.com' }] },
};
const emitted = {
  cnpoliza: '1-19-190001494', cnrecibo: '1-19100534600', fanopol: 2026, fmespol: 12,
  urlpoliza: 'https://sys2000.example/poliza.pdf',
  url_anexos: [{ codigo: 'CAPRE', titulo: 'Anexo Beneficiario Preferencial', url: 'https://nexusqa.exelixitech.com/nest-api-docs/api/v1/documents/pdf/a.pdf' }],
};
const descargarOk = async () => ({
  adjuntos: [{ content: 'JVBERi0=', filename: 'Anexo Beneficiario Preferencial - 1-19-190001494.pdf', type: 'application/pdf' }],
  fallidos: [],
});

test('pagada en el momento: cuadro + anexo en base64 al correo del titular', async () => {
  const p = await armarCorreoPolizaPersonas({ state, emitted, urlIngresoCaja: 'https://x/caja.pdf' }, { descargar: descargarOk, log: silencio });
  assert.equal(p.to, 'titular@correo.com');
  assert.equal(p.name, 'ANA PEREZ');
  assert.equal(p.cnpoliza, '1-19-190001494');
  assert.equal(p.urlpoliza, emitted.urlpoliza);
  assert.equal(p.url_ingreso_caja, 'https://x/caja.pdf');
  assert.deepEqual(p.attachments, [{ filename: 'Anexo Beneficiario Preferencial - 1-19-190001494.pdf', contentType: 'application/pdf', contentBase64: 'JVBERi0=' }]);
});

test('pendiente por enlace de pago (skipPolicyEmissionEmail): no se manda aquí', async () => {
  const p = await armarCorreoPolizaPersonas({ state: { ...state, skipPolicyEmissionEmail: true }, emitted }, { descargar: descargarOk, log: silencio });
  assert.equal(p, null);
});

test('plan sin anexo o póliza sin pagar: no se manda (igual que antes)', async () => {
  for (const url_anexos of [undefined, [], null]) {
    assert.equal(await armarCorreoPolizaPersonas({ state, emitted: { ...emitted, url_anexos } }, { descargar: descargarOk, log: silencio }), null);
  }
  assert.equal(await armarCorreoPolizaPersonas({ state: { ...state, paymentVerified: false }, emitted }, { descargar: descargarOk, log: silencio }), null);
});

test('sin correo válido o sin póliza: no se manda', async () => {
  assert.equal(await armarCorreoPolizaPersonas({ state: { paymentVerified: true, tomador: { email: 'malo' } }, emitted }, { descargar: descargarOk, log: silencio }), null);
  assert.equal(await armarCorreoPolizaPersonas({ state, emitted: {} }, { descargar: descargarOk, log: silencio }), null);
});

test('si falla la descarga del anexo: sale igual con el cuadro', async () => {
  const falla = await armarCorreoPolizaPersonas({ state, emitted }, { descargar: async () => { throw new Error('caido'); }, log: silencio });
  assert.equal(falla.attachments, undefined);
  assert.equal(falla.urlpoliza, emitted.urlpoliza);
});

test('enviar nunca lanza aunque nest-api falle', async () => {
  const r = await enviarCorreoPolizaPersonas({ state, emitted }, { descargar: descargarOk, send: async () => { throw new Error('500'); }, log: silencio });
  assert.equal(r.sent, false);
  let enviado;
  const ok = await enviarCorreoPolizaPersonas({ state, emitted }, { descargar: descargarOk, send: async (pl) => { enviado = pl; return { sent: true }; }, log: silencio });
  assert.equal(ok.sent, true);
  assert.equal(enviado.cnpoliza, '1-19-190001494');
});
