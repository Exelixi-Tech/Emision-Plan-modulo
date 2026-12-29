/** Viajero Local (producto 26) no cotiza, valida ni emite planes del ramo 5; los demás productos no cambian. */
const os = require('os');
const fs = require('fs');
const path = require('path');
process.env.POST_EMISION_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-ramo5-'));

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const personasClient = require('../src/services/personasClient');

const llamadas = [];
personasClient.getCotizacionPer = async (p) => {
  llamadas.push(p);
  return { mprima: 100, mprimaext: 2.25, ptasa: 45, coberturas: [] };
};
personasClient.validateEmissionPerson = async () => { throw new Error('corte de la prueba'); };
personasClient.createEmissionPerson = async () => { throw new Error('no debe emitir en la prueba'); };
personasClient.checkPolizaVigente = async () => ({ hasVigente: false });

const router = require('../src/routes/personas');

async function post(ruta, body, tokenMeta) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.nexusMetadata = tokenMeta; next(); });
  app.use('/api/personas', router);
  const server = app.listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/personas/${ruta}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  } finally {
    server.close();
  }
}

const persona = {
  tipoDoc: 'V', identificacion: '12345678', nombre: 'ANA', apellido: 'PEREZ', sexo: 'F',
  estadoCivil: 'S', fechaNac: '1990-05-10', parentesco: '1',
};
const state = (cramo, extra = {}) => ({
  tomador: persona,
  sameInsured: true,
  selectedPlan: { cplan: 'VIAJE5', cramo },
  funeral: { asegurados: [persona], beneficiarios: [] },
  ...extra,
});
const CASOS = [
  ['producto 26 + ramo 5 se rechaza', '26', 5, true],
  ['producto 26 + ramo 25 pasa', '26', 25, false],
  ['producto 25 + ramo 5 pasa', '25', 5, false],
  ['producto 78 (accidentes) + ramo 5 pasa', '78', 5, false],
];
const rechazado = (r) => r.body.code === 'PLAN_NOT_AVAILABLE';

for (const [nombre, cproducto, cramo, rechaza] of CASOS) {
  const token = { cproducto, cramo: 5 };

  test(`cotizacion: ${nombre}`, async () => {
    llamadas.length = 0;
    const r = await post('cotizacion', {
      cplan: 'VIAJE5', cramo, ifrecuencia: 'A',
      asegurados: [{ parentesco: '1', identificacion: '12345678', fechaNac: '1990-05-10' }],
    }, token);
    assert.equal(rechazado(r), rechaza);
    assert.equal(r.status, rechaza ? 409 : 200);
    assert.equal(llamadas.length, rechaza ? 0 : 1);
  });

  test(`validacion: ${nombre}`, async () => {
    const r = await post('validacion', { state: state(cramo) }, token);
    assert.equal(rechazado(r), rechaza);
  });

  test(`emision: ${nombre}`, async () => {
    llamadas.length = 0;
    const r = await post('emision', { state: state(cramo) }, token);
    assert.equal(rechazado(r), rechaza);
    assert.equal(llamadas.length > 0, !rechaza);
  });
}

test('el producto del token manda sobre el que envie el cliente', async () => {
  const r = await post('emision', { state: state(5, { metadataCanal: { cproducto: '25' } }) }, { cproducto: '26' });
  assert.equal(rechazado(r), true);
});

test('pantalla abierta con pago verificado: rechaza y deja el pendiente', async () => {
  const r = await post('emision', { state: state(5, { paymentVerified: true }) }, { cproducto: '26' });
  assert.equal(r.status, 409);
  assert.equal(r.body.postEmision?.pendiente, true);
});
