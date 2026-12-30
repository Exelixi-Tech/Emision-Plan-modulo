const test = require('node:test');
const assert = require('node:assert');
const { normalizePolizaRcv, collectPolizaRcvReceipt, polizaRcvMailFields } = require('../src/services/polizaRcv');

const RCV = { cnpoliza: '26-1-0000000002', cnrecibo: '26-100000002', urlpoliza: 'https://ejemplo.test/2.pdf', ncuota: 1 };

test('normalizePolizaRcv: toma solo los campos de la póliza y descarta las que no traen número', () => {
  assert.deepStrictEqual(normalizePolizaRcv({ ...RCV, cpoliza: 1, casegurado: 2 }), RCV);
  assert.strictEqual(normalizePolizaRcv(undefined), null);
  assert.strictEqual(normalizePolizaRcv({}), null);
});

test('collectPolizaRcvReceipt: cobra el recibo de la póliza RCV con el mismo pago', async () => {
  const calls = [];
  const out = await collectPolizaRcvReceipt({ paymentVerified: true }, RCV, {
    mpagoFallback: 100,
    collect: async (_state, opts) => { calls.push(opts); return 'https://ejemplo.test/caja.pdf'; },
  });
  assert.strictEqual(calls[0].cnrecibo, RCV.cnrecibo);
  assert.strictEqual(calls[0].mpagoFallback, 100);
  assert.deepStrictEqual(out.cobro, { estado: 'cobrado' });
  assert.strictEqual(out.url_ingreso_caja, 'https://ejemplo.test/caja.pdf');
});

test('collectPolizaRcvReceipt: un fallo queda pendiente y no lanza', async () => {
  const conError = await collectPolizaRcvReceipt({}, RCV, {
    collect: async (_s, { metadata }) => { metadata.collectionError = 'HTTP 500'; },
  });
  assert.deepStrictEqual(conError.cobro, { estado: 'pendiente', motivo: 'HTTP 500' });
  const lanza = await collectPolizaRcvReceipt({}, RCV, { collect: async () => { throw new Error('red'); } });
  assert.deepStrictEqual(lanza.cobro, { estado: 'pendiente', motivo: 'red' });
  const sinRecibo = await collectPolizaRcvReceipt({}, { ...RCV, cnrecibo: '' });
  assert.deepStrictEqual(sinRecibo.cobro, { estado: 'pendiente', motivo: 'sin_cnrecibo' });
});

test('polizaRcvMailFields: sin póliza RCV no agrega claves', () => {
  assert.deepStrictEqual(polizaRcvMailFields(undefined), {});
  assert.strictEqual(polizaRcvMailFields(RCV).cnpoliza_rcv, RCV.cnpoliza);
});
