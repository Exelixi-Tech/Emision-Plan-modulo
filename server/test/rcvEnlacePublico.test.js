const test = require('node:test');
const assert = require('node:assert');
const jwt = require('jsonwebtoken');
const { puedeRetomarCotizacion, TICKET_TIPO } = require('../src/lib/rcvEnlacePublico');

const SECRETO = 'clave-compartida-de-prueba-0123456789';
const ENV = { RCV_ENLACE_PUBLICO_SECRET: SECRETO };
const CPROCES = '202600000010';
const firmar = (payload, secret = SECRETO, options = {}) => jwt.sign(payload, secret, { algorithm: 'HS256', ...options });
const ticketDe = (cproces = CPROCES) => firmar({ typ: TICKET_TIPO, cotizacionID: cproces });
const publico = (extra = {}) => ({ cusuario: '7', cotizacionID: CPROCES, ...extra });

test('un usuario interno retoma sin ticket', () => {
  assert.strictEqual(puedeRetomarCotizacion({ cusuario: '1234', cotizacionID: CPROCES }, CPROCES, ENV), true);
});

test('el usuario genérico retoma con un ticket válido para ese número', () => {
  assert.strictEqual(puedeRetomarCotizacion(publico({ cotizacionTicket: ticketDe() }), CPROCES, ENV), true);
});

test('el usuario genérico sin ticket no retoma', () => {
  assert.strictEqual(puedeRetomarCotizacion(publico(), CPROCES, ENV), false);
});

test('sin usuario en la metadata también exige ticket', () => {
  assert.strictEqual(puedeRetomarCotizacion({ cotizacionID: CPROCES }, CPROCES, ENV), false);
});

test('un ticket de otro número no sirve', () => {
  assert.strictEqual(puedeRetomarCotizacion(publico({ cotizacionTicket: ticketDe('202600000099') }), CPROCES, ENV), false);
});

test('un ticket firmado con otra clave, vencido, de otro tipo o sin firma no sirve', () => {
  const casos = [
    firmar({ typ: TICKET_TIPO, cotizacionID: CPROCES }, 'otra-clave-de-prueba-0123456789'),
    firmar({ typ: TICKET_TIPO, cotizacionID: CPROCES, exp: 1 }),
    firmar({ typ: 'otro', cotizacionID: CPROCES }),
    jwt.sign({ typ: TICKET_TIPO, cotizacionID: CPROCES }, null, { algorithm: 'none' }),
  ];
  for (const cotizacionTicket of casos) {
    assert.strictEqual(puedeRetomarCotizacion(publico({ cotizacionTicket }), CPROCES, ENV), false);
  }
});

test('sin clave configurada el público no retoma', () => {
  assert.strictEqual(puedeRetomarCotizacion(publico({ cotizacionTicket: ticketDe() }), CPROCES, {}), false);
});

test('RCV_PUBLICO_CUSUARIO cambia el usuario genérico', () => {
  const env = { ...ENV, RCV_PUBLICO_CUSUARIO: '99' };
  assert.strictEqual(puedeRetomarCotizacion({ cusuario: '7', cotizacionID: CPROCES }, CPROCES, env), true);
  assert.strictEqual(puedeRetomarCotizacion({ cusuario: '99', cotizacionID: CPROCES }, CPROCES, env), false);
});
