/**
 * H2: el cobro del recibo no puede activarse con un pago que solo declara el navegador.
 * Se prueba la decisión (pagoVerificacion) y su efecto real en el cobro (collectionAfterPayment)
 * con nest-api sustituido, para RCV y personas.
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

// nest-api (cobro) sustituido: registra cada activación de recibo.
const cobros = [];
const clientPath = path.resolve(__dirname, '../src/services/nestApiCollectionClient.js');
require.cache[clientPath] = {
  id: clientPath, filename: clientPath, loaded: true,
  exports: {
    activateReceiptAfterPayment: async (p) => {
      cobros.push(p);
      return { ingresoCaja: `https://caja/${p.cnrecibo}` };
    },
  },
};

const { resolveIngresoCajaAfterPayment } = require('../src/services/collectionAfterPayment');
const {
  resolveModo, evaluarRegistros, sesionPermitePendiente,
  aplicarVerificacionPago, logVerificacionEmitida,
} = require('../src/services/pagoVerificacion');

const REF = '000123456789';
const pagoReal = async () => [{ proveedor: 'bancamiga', estado: null, monto: '1500.00' }];
const sinPago = async () => [];
const env = (modo) => (modo === undefined ? {} : { EMISION_PAGO_VERIFICACION: modo });

const SESIONES = {
  // Productor por SSO backoffice: puede emitir como pendiente.
  conPendiente: { origen: 'backoffice', cproductor: '12345', crol: '5' },
  // Cliente final por marketplace sin permiso: no puede.
  sinPendiente: { origen: 'marketplace', cproductor: '80080' },
};

function stateDe(flujo, extra = {}) {
  const base = {
    tomador: { nombre: 'Ana' },
    paymentVerified: true,
    paymentCapture: { reference: REF, amount: 1500 },
    ...extra,
  };
  return flujo === 'rcv'
    ? { ...base, vehicle: { placa: 'AB123CD' } }
    : { ...base, funeral: {}, selectedPlan: { cplan: 'FUN01' } };
}

async function capturarLog(fn) {
  const lineas = [];
  const orig = { warn: console.warn, error: console.error };
  console.warn = (...a) => lineas.push(a.join(' '));
  console.error = (...a) => lineas.push(a.join(' '));
  try { return { r: await fn(), lineas }; } finally { Object.assign(console, orig); }
}

async function cobrar(state) {
  cobros.length = 0;
  const metadata = {};
  const url = await resolveIngresoCajaAfterPayment(state, { cnrecibo: 'R-1', mpagoFallback: 10, metadata });
  return { url, metadata, llamadas: cobros.length };
}

test('interruptor: por defecto observar; valores inválidos → observar', () => {
  assert.strictEqual(resolveModo({}), 'observar');
  assert.strictEqual(resolveModo({ EMISION_PAGO_VERIFICACION: 'cualquiera' }), 'observar');
  assert.strictEqual(resolveModo({ EMISION_PAGO_VERIFICACION: ' BLOQUEAR ' }), 'bloquear');
  assert.strictEqual(resolveModo({ EMISION_PAGO_VERIFICACION: 'off' }), 'off');
});

test('evaluarRegistros: misma regla que nest-api / Nexus', () => {
  assert.deepStrictEqual(evaluarRegistros([], 100), { verified: false, reason: 'not_found' });
  assert.strictEqual(evaluarRegistros([{ proveedor: 'sypago', estado: 'ACCP', monto: 100 }], 100).verified, true);
  assert.strictEqual(evaluarRegistros([{ proveedor: 'sypago', estado: 'PEND', monto: 100 }], 100).reason, 'pending');
  assert.strictEqual(evaluarRegistros([{ proveedor: 'sypago', estado: 'RJCT', monto: 100 }], 100).verified, false);
  assert.strictEqual(evaluarRegistros([{ proveedor: 'bancamiga', estado: null, monto: 100 }], 100).verified, true);
  assert.strictEqual(evaluarRegistros([{ proveedor: 'bancamiga', monto: 100 }], 900).reason, 'amount_mismatch');
  assert.strictEqual(evaluarRegistros([{ proveedor: 'bancamiga', monto: 100 }], 100.5).verified, true);
});

test('sesionPermitePendiente: solo metadata del token', () => {
  assert.strictEqual(sesionPermitePendiente(SESIONES.conPendiente), true);
  assert.strictEqual(sesionPermitePendiente(SESIONES.sinPendiente), false);
  assert.strictEqual(sesionPermitePendiente({ origen: 'marketplace', allowPendingEmission: 'true' }), true);
  assert.strictEqual(sesionPermitePendiente({ origen: 'marketplace', cproductor: '555' }), false);
  assert.strictEqual(sesionPermitePendiente({ tipoEmision: 'emit' }), true);
  assert.strictEqual(sesionPermitePendiente({}), false);
  assert.strictEqual(sesionPermitePendiente(undefined), false);
});

for (const flujo of ['rcv', 'personas']) {
  test(`${flujo}: pago verificado en Pagos → cobra (observar y bloquear)`, async () => {
    for (const modo of ['observar', 'bloquear']) {
      const state = stateDe(flujo);
      const { r, lineas } = await capturarLog(() => aplicarVerificacionPago(state, {
        nexusMetadata: SESIONES.sinPendiente, flujo, consultar: pagoReal, env: env(modo),
      }));
      assert.strictEqual(r.rechazo, undefined);
      assert.strictEqual(r.state, state);
      assert.strictEqual(r.verificacion.verificado, true);
      assert.deepStrictEqual(lineas, []);
      const c = await cobrar(r.state);
      assert.strictEqual(c.llamadas, 1);
      assert.strictEqual(c.url, 'https://caja/R-1');
      assert.strictEqual(cobros[0].xreferencia, REF);
    }
  });

  test(`${flujo}: pago falso en observar (por defecto) → igual que hoy + log HABRÍA BLOQUEADO`, async () => {
    const state = stateDe(flujo);
    const { r, lineas } = await capturarLog(async () => {
      const out = await aplicarVerificacionPago(state, {
        nexusMetadata: SESIONES.sinPendiente, flujo, consultar: sinPago, env: env(undefined),
      });
      logVerificacionEmitida(out.verificacion, { cnpoliza: 'P-77', cnrecibo: 'R-1' });
      return out;
    });
    assert.strictEqual(r.rechazo, undefined);
    assert.strictEqual(r.state, state, 'observar no modifica el state');
    assert.strictEqual((await cobrar(r.state)).llamadas, 1, 'sigue cobrando como hoy');
    assert.strictEqual(lineas.length, 2);
    assert.match(lineas[0], /^\[pago-verificacion\] HABRÍA BLOQUEADO /);
    assert.match(lineas[0], new RegExp(`flujo=${flujo} ref=\\*\\*\\*\\*6789 monto=1500 motivo=not_found accion=rechazo`));
    assert.match(lineas[1], /HABRÍA BLOQUEADO .*cnpoliza=P-77 cnrecibo=R-1/);
    for (const l of lineas) assert.ok(!l.includes(REF), 'el log no lleva la referencia completa');
  });

  test(`${flujo}: pago falso en bloquear + sesión con pendiente → emite pendiente SIN cobro`, async () => {
    const state = stateDe(flujo);
    const { r, lineas } = await capturarLog(() => aplicarVerificacionPago(state, {
      nexusMetadata: SESIONES.conPendiente, flujo, consultar: sinPago, env: env('bloquear'),
    }));
    assert.strictEqual(r.rechazo, undefined);
    assert.strictEqual(r.verificacion.accion, 'pendiente');
    assert.strictEqual(r.state.paymentVerified, false);
    assert.strictEqual(r.state.paymentCapture, null);
    assert.strictEqual(state.paymentVerified, true, 'no muta el state original');
    const c = await cobrar(r.state);
    assert.strictEqual(c.llamadas, 0);
    assert.strictEqual(c.metadata.collectionSkipped, 'pago_no_verificado');
    assert.match(lineas[0], /BLOQUEADO → se emite como pendiente/);
  });

  test(`${flujo}: pago falso en bloquear + sesión sin pendiente → rechazo claro`, async () => {
    const { r } = await capturarLog(() => aplicarVerificacionPago(stateDe(flujo), {
      nexusMetadata: SESIONES.sinPendiente, flujo, consultar: sinPago, env: env('bloquear'),
    }));
    assert.strictEqual(r.rechazo.status, 402);
    assert.strictEqual(r.rechazo.body.code, 'PAGO_NO_VERIFICADO');
    assert.strictEqual(r.rechazo.body.success, false);
    assert.ok(r.rechazo.body.message.length > 20);
    assert.ok(!/vendedor/i.test(r.rechazo.body.message));
  });

  test(`${flujo}: emitir como pendiente legítimo queda intacto (no consulta, no cobra)`, async () => {
    for (const modo of ['off', 'observar', 'bloquear']) {
      let consultas = 0;
      const state = stateDe(flujo, { paymentVerified: false, paymentCapture: null });
      const { r, lineas } = await capturarLog(() => aplicarVerificacionPago(state, {
        nexusMetadata: SESIONES.sinPendiente, flujo, env: env(modo),
        consultar: async () => { consultas += 1; return []; },
      }));
      assert.strictEqual(r.rechazo, undefined);
      assert.strictEqual(r.state, state);
      assert.strictEqual(consultas, 0);
      assert.deepStrictEqual(lineas, []);
      assert.strictEqual((await cobrar(r.state)).llamadas, 0);
    }
  });

  test(`${flujo}: off → comportamiento actual (pago falso cobra, sin consulta ni log)`, async () => {
    let consultas = 0;
    const state = stateDe(flujo);
    const { r, lineas } = await capturarLog(() => aplicarVerificacionPago(state, {
      nexusMetadata: SESIONES.sinPendiente, flujo, env: env('off'),
      consultar: async () => { consultas += 1; return []; },
    }));
    assert.strictEqual(r.state, state);
    assert.strictEqual(consultas, 0);
    assert.deepStrictEqual(lineas, []);
    assert.strictEqual((await cobrar(r.state)).llamadas, 1);
  });
}

test('SyPago sin ACCP y monto distinto cuentan como no verificado', async () => {
  const casos = [
    [async () => [{ proveedor: 'sypago', estado: 'PEND', monto: 1500 }], 'pending'],
    [async () => [{ proveedor: 'bancamiga', monto: 20 }], 'amount_mismatch'],
  ];
  for (const [consultar, motivo] of casos) {
    const { r } = await capturarLog(() => aplicarVerificacionPago(stateDe('rcv'), {
      nexusMetadata: SESIONES.sinPendiente, flujo: 'rcv', consultar, env: env('bloquear'),
    }));
    assert.strictEqual(r.verificacion.motivo, motivo);
    assert.ok(r.rechazo);
  }
});

test('fuente no disponible: no bloquea ni en bloquear, y queda error en log', async () => {
  const state = stateDe('rcv');
  const { r, lineas } = await capturarLog(() => aplicarVerificacionPago(state, {
    nexusMetadata: SESIONES.sinPendiente, flujo: 'rcv', env: env('bloquear'),
    consultar: async () => { throw new Error('ECONNREFUSED'); },
  }));
  assert.strictEqual(r.rechazo, undefined);
  assert.strictEqual(r.state, state);
  assert.match(lineas[0], /FUENTE NO DISPONIBLE/);
});

test('tarjeta pagada en farmacia y referencia EX- quedan fuera de la regla', async () => {
  const farmacia = stateDe('rcv', {
    paymentVerified: false,
    paymentCapture: { tarjetaFarmacia: true, reference: 'F-991' },
  });
  const ex = stateDe('rcv', { paymentCapture: { reference: 'EX-ABC123', amount: 10 } });
  for (const state of [farmacia, ex]) {
    const { r, lineas } = await capturarLog(() => aplicarVerificacionPago(state, {
      nexusMetadata: SESIONES.sinPendiente, flujo: 'rcv', consultar: sinPago, env: env('bloquear'),
    }));
    assert.strictEqual(r.rechazo, undefined);
    assert.strictEqual(r.state, state);
    assert.deepStrictEqual(lineas, []);
  }
});
