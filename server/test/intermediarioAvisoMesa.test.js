const test = require('node:test');
const assert = require('node:assert/strict');
const { pickIntermediario } = require('../src/routes/funeralSubmission');

test('R-100444: prefiere el token verificado sobre lo que manda el cliente', () => {
  const r = pickIntermediario(
    { cgestor: '12-ABC', cproductor: '555', cusuario: 7 },
    { cgestor: 'FALSO', cproductor: '999', ccanalalt: '4' },
  );
  assert.deepEqual(r, { cgestor: '12-ABC', ccanalalt: '4', cproductor: '555', cusuario: '7' });
});

test('R-100444: sin token cae a la metadata y solo copia códigos', () => {
  const r = pickIntermediario(undefined, { cgestor_in: 'G1', email: 'x@y.com', xnombre: 'Z' });
  assert.deepEqual(r, { cgestor_in: 'G1' });
});

test('R-100444: vacío no inventa nada', () => {
  assert.deepEqual(pickIntermediario(null, {}), {});
});
