const test = require('node:test');
const assert = require('node:assert/strict');
const { avisarCobroPorWhatsapp } = require('../src/services/whatsappAvisoCobro');

const base = {
  telefono: '04141234567', nombre: 'Ana', apellido: 'Pérez',
  emission: { cnpoliza: '18-1-1', cnrecibo: '55', urlpoliza: 'https://h/sis2000/poliza/18-1-1/2026/12/' },
  urlIngresoCaja: 'https://h/sis2000/ingreso_caja/9/',
  metadata: { cobro: { mpago: 25.5, fpago: '2026-12-15' } },
};

test('arma el pedido con lo que dejó la emisión y el cobro', async () => {
  let enviado;
  const r = await avisarCobroPorWhatsapp(base, { enviar: async (b) => { enviado = b; return { data: { sent: true } }; } });
  assert.equal(r.sent, true);
  assert.deepEqual(enviado, {
    telefono: '04141234567', nombre: 'Ana Pérez', cnpoliza: '18-1-1', cnrecibo: '55', monto: 25.5,
    fecha: '2026-12-15', urlpoliza: base.emission.urlpoliza, url_ingreso_caja: base.urlIngresoCaja,
  });
});

for (const [caso, cambio, motivo] of [
  ['sin ingreso de caja', { urlIngresoCaja: '' }, /sin ingreso de caja/],
  ['sin teléfono', { telefono: '  ' }, /sin teléfono/],
  ['sin monto', { metadata: {} }, /sin monto/],
  ['sin cuadro', { emission: { cnpoliza: 'x', cnrecibo: '1' } }, /sin póliza/],
]) {
  test(`no llama a nest-api ${caso}`, async () => {
    let llamadas = 0;
    const r = await avisarCobroPorWhatsapp({ ...base, ...cambio }, { enviar: async () => { llamadas++; return {}; } });
    assert.equal(r.sent, false);
    assert.match(r.reason, motivo);
    assert.equal(llamadas, 0);
  });
}

test('nunca rechaza: un fallo de red o sent:false solo se informa', async () => {
  const falla = await avisarCobroPorWhatsapp(base, { enviar: async () => { throw new Error('timeout'); } });
  assert.deepEqual(falla, { sent: false, reason: 'timeout' });
  const rechazo = await avisarCobroPorWhatsapp(base, { enviar: async () => ({ data: { sent: false, reason: 'sin teléfono móvil válido' } }) });
  assert.deepEqual(rechazo, { sent: false, reason: 'sin teléfono móvil válido' });
});

test("centidad 'C' (canal o punto de comercialización): no llama a nest-api y devuelve el motivo", async () => {
  for (const c of ['C', ' c ']) {
    let llamadas = 0;
    const r = await avisarCobroPorWhatsapp({ ...base, centidad: c }, { enviar: async () => { llamadas++; return {}; } });
    assert.equal(r.sent, false);
    assert.match(r.reason, /canal o punto de comercialización/);
    assert.equal(llamadas, 0);
  }
});

test("centidad 'P' o ausente: sigue avisando y reenvía la centidad al Core", async () => {
  let enviado;
  const r = await avisarCobroPorWhatsapp({ ...base, centidad: 'P' }, { enviar: async (b) => { enviado = b; return { data: { sent: true } }; } });
  assert.equal(r.sent, true);
  assert.equal(enviado.centidad, 'P');
  const r2 = await avisarCobroPorWhatsapp(base, { enviar: async (b) => { enviado = b; return { data: { sent: true } }; } });
  assert.equal(r2.sent, true);
  assert.equal('centidad' in enviado, false);
});
