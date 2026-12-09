const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const {
  validateCombinadoSubmission,
  validateCombinadoFromWizardState,
} = require('../src/services/validateCombinadoSubmission');
const personasClient = require('../src/services/personasClient');
const nestApiClient = require('../src/services/nestApiClient');

const PLANES_51 = [
  { cplan: 'COMBF1', xplan: '10.000 Combinado Familiar Individual', cramo: 51 },
  { cplan: 'COMBF2', xplan: '20.000 Combinado Familiar', cramo: 51 },
  { cplan: 'COMBF_OFF', xplan: 'Plan Inactivo', cramo: 51, istatus: 'I' },
];

const PROVEEDORES_COMBF1 = [
  {
    cci_rif: 309549570,
    xproveedor: 'CENTRO MEDICO INTEGRA',
    cclave_num: 1,
    itiposerv: 'MED',
    cplan: 'COMBF1',
    cramo: 51,
  },
  {
    cci_rif: 301111111,
    xproveedor: 'PROVEEDOR INACTIVO',
    cclave_num: 2,
    itiposerv: 'MED',
    cplan: 'COMBF1',
    cramo: 51,
    activo: false,
  },
];

function makeDeps(overrides = {}) {
  return {
    getPlanesPer: async () => ({ planes: PLANES_51 }),
    getValrepProveedores: async () => PROVEEDORES_COMBF1,
    ...overrides,
  };
}

test('producto distinto a 51 (ej. Funerario 57 u otro cproducto con cramo 51) no ejecuta validación de Combinado', async () => {
  let called = false;
  const res = await validateCombinadoSubmission({
    cplan: 'FUN1',
    cramo: 9,
    authMetadata: { cproducto: '57', cramo: 9 },
    deps: {
      getPlanesPer: async () => { called = true; return { planes: [] }; },
      getValrepProveedores: async () => { called = true; return []; },
    },
  });
  assert.equal(res.validated, false);
  assert.equal(called, false);

  // Otro cproducto explícito aunque comparta cramo 51: manda cproducto.
  const otherWithRamo51 = await validateCombinadoSubmission({
    cplan: 'OTRO1',
    cramo: 51,
    authMetadata: { cproducto: '82', cramo: 51 },
    deps: {
      getPlanesPer: async () => { called = true; return { planes: [] }; },
      getValrepProveedores: async () => { called = true; return []; },
    },
  });
  assert.equal(otherWithRamo51.validated, false);
  assert.equal(called, false);
});

test('producto 51: acepta plan y proveedor legítimos y devuelve datos autoritativos', async () => {
  const res = await validateCombinadoSubmission({
    cplan: 'COMBF1',
    cramo: 51,
    cproveedor: '309549570',
    selectedPlan: {
      cplan: 'COMBF1',
      cramo: 51,
      proveedor: { cci_rif: 309549570, cclave_num: 1, itiposerv: 'MED', xproveedor: 'Manipulado' },
    },
    authMetadata: { cproducto: '51', cramo: 51, centidad: 'P', citem: '100' },
    deps: makeDeps(),
  });
  assert.equal(res.validated, true);
  assert.equal(res.cramo, 51);
  assert.equal(res.authorizedPlan.cplan, 'COMBF1');
  // El nombre proviene del catálogo autoritativo del servidor, no del cliente.
  assert.equal(res.authorizedProveedor.xproveedor, 'CENTRO MEDICO INTEGRA');
  assert.equal(res.authorizedProveedor.cclave_num, 1);
});

test('producto 51: rechaza plan manipulado que no pertenece al catálogo del producto 51', async () => {
  await assert.rejects(
    () =>
      validateCombinadoSubmission({
        cplan: 'PLAN_FALSO',
        cramo: 51,
        cproveedor: '309549570',
        authMetadata: { cproducto: '51' },
        deps: makeDeps(),
      }),
    (err) => err.code === 'INVALID_COMBINADO_PLAN' && err.httpStatus === 400,
  );
});

test('producto 51: rechaza plan inactivo del catálogo', async () => {
  await assert.rejects(
    () =>
      validateCombinadoSubmission({
        cplan: 'COMBF_OFF',
        cramo: 51,
        cproveedor: '309549570',
        authMetadata: { cproducto: '51' },
        deps: makeDeps(),
      }),
    (err) => err.code === 'INVALID_COMBINADO_PLAN' && err.httpStatus === 400,
  );
});

test('producto 51: rechaza selectedPlan con cramo manipulado distinto a 51', async () => {
  await assert.rejects(
    () =>
      validateCombinadoSubmission({
        cplan: 'COMBF1',
        cramo: 51,
        cproveedor: '309549570',
        selectedPlan: { cplan: 'COMBF1', cramo: 18 },
        authMetadata: { cproducto: '51' },
        deps: makeDeps(),
      }),
    (err) => err.code === 'INVALID_COMBINADO_PLAN' && err.httpStatus === 400,
  );
});

test('producto 51: rechaza petición sin proveedor', async () => {
  await assert.rejects(
    () =>
      validateCombinadoSubmission({
        cplan: 'COMBF1',
        cramo: 51,
        selectedPlan: { cplan: 'COMBF1' },
        authMetadata: { cproducto: '51' },
        deps: makeDeps(),
      }),
    (err) => err.code === 'MISSING_COMBINADO_PROVEEDOR' && err.httpStatus === 400,
  );
});

test('producto 51: rechaza proveedor que no está habilitado o está inactivo', async () => {
  await assert.rejects(
    () =>
      validateCombinadoSubmission({
        cplan: 'COMBF1',
        cramo: 51,
        cproveedor: '999999999',
        authMetadata: { cproducto: '51' },
        deps: makeDeps(),
      }),
    (err) => err.code === 'INVALID_COMBINADO_PROVEEDOR' && err.httpStatus === 400,
  );

  await assert.rejects(
    () =>
      validateCombinadoSubmission({
        cplan: 'COMBF1',
        cramo: 51,
        cproveedor: '301111111',
        authMetadata: { cproducto: '51' },
        deps: makeDeps(),
      }),
    (err) => err.code === 'INVALID_COMBINADO_PROVEEDOR' && err.httpStatus === 400,
  );
});

test('producto 51: rechaza manipulación de cclave_num o itiposerv en selectedPlan.proveedor', async () => {
  await assert.rejects(
    () =>
      validateCombinadoSubmission({
        cplan: 'COMBF1',
        cramo: 51,
        cproveedor: '309549570',
        selectedPlan: {
          cplan: 'COMBF1',
          proveedor: { cci_rif: 309549570, cclave_num: 999, itiposerv: 'MED' },
        },
        authMetadata: { cproducto: '51' },
        deps: makeDeps(),
      }),
    (err) => err.code === 'INVALID_COMBINADO_PROVEEDOR' && err.httpStatus === 400,
  );
});

test('producto 51: fail-closed (502) si falla la consulta al catálogo de planes o proveedores', async () => {
  await assert.rejects(
    () =>
      validateCombinadoSubmission({
        cplan: 'COMBF1',
        cramo: 51,
        cproveedor: '309549570',
        authMetadata: { cproducto: '51' },
        deps: makeDeps({
          getValrepProveedores: async () => { throw new Error('timeout nest-api'); },
        }),
      }),
    (err) => err.code === 'COMBINADO_VALIDATION_UNAVAILABLE' && err.httpStatus === 502,
  );
});

test('validateCombinadoFromWizardState: valida state completo del flujo sin cuestionario y rechaza discrepancias', async () => {
  const ok = await validateCombinadoFromWizardState({
    state: {
      selectedPlan: { cplan: 'COMBF1', cramo: 51 },
      cproveedor: '309549570',
      selectedProveedor: { cci_rif: 309549570, cclave_num: 1, itiposerv: 'MED' },
      metadataCanal: { cproducto: '51', cramo: 51 },
    },
    plan: 'COMBF1',
    authMetadata: { cproducto: '51', cramo: 51 },
    deps: makeDeps(),
  });
  assert.equal(ok.validated, true);
  assert.equal(ok.authorizedProveedor.xproveedor, 'CENTRO MEDICO INTEGRA');

  // Discrepancia entre state.cproveedor y state.selectedProveedor.cci_rif
  await assert.rejects(
    () =>
      validateCombinadoFromWizardState({
        state: {
          selectedPlan: { cplan: 'COMBF1', cramo: 51 },
          cproveedor: '309549570',
          selectedProveedor: { cci_rif: 999999999, cclave_num: 1, itiposerv: 'MED' },
          metadataCanal: { cproducto: '51', cramo: 51 },
        },
        plan: 'COMBF1',
        authMetadata: { cproducto: '51', cramo: 51 },
        deps: makeDeps(),
      }),
    (err) => err.code === 'INVALID_COMBINADO_PROVEEDOR' && err.httpStatus === 400,
  );
});

test('HTTP POST /api/personas/validacion y /emision (flujo sin cuestionario): rechazan manipulación de plan/proveedor y permiten válidos', async () => {
  // Stub temporal sobre personasClient y nestApiClient antes de cargar el router.
  const origGetPlanesPer = personasClient.getPlanesPer;
  const origValidateEmission = personasClient.validateEmissionPerson;
  const origGetCotizacion = personasClient.getCotizacionPer;
  const origGetProveedores = nestApiClient.getValrepProveedores;

  let validateEmissionCalls = 0;
  let cotizacionCalls = 0;

  personasClient.getPlanesPer = async () => ({ planes: PLANES_51 });
  personasClient.validateEmissionPerson = async () => {
    validateEmissionCalls += 1;
    return { ok: true, result: { valid: true } };
  };
  personasClient.getCotizacionPer = async () => {
    cotizacionCalls += 1;
    return { mprima: 120, mprimaext: 120, ptasa: 1 };
  };
  nestApiClient.getValrepProveedores = async () => PROVEEDORES_COMBF1;

  // Recargar módulos dependientes para que tomen los stubs (validateCombinadoSubmission captura getValrepProveedores al importar).
  const valPath = require.resolve('../src/services/validateCombinadoSubmission');
  const personasRoutePath = require.resolve('../src/routes/personas');
  delete require.cache[valPath];
  delete require.cache[personasRoutePath];

  const personasRouter = require('../src/routes/personas');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.nexusMetadata = { cproducto: '51', cramo: 51, centidad: 'P', citem: '100' };
    next();
  });
  app.use('/api/personas', personasRouter);

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const baseState = {
    tomador: { tipoDoc: 'V', identificacion: '12345678', nombre: 'LUIS', apellido: 'REYES', fechaNac: '1985-04-10', sexo: 'M' },
    asegurado: { tipoDoc: 'V', identificacion: '12345678', nombre: 'LUIS', apellido: 'REYES', fechaNac: '1985-04-10', sexo: 'M' },
    sameInsured: true,
    funeral: {
      frecuencia: 'M',
      asegurados: [
        { parentesco: 'T', tipoDoc: 'V', identificacion: '12345678', nombre: 'LUIS', apellido: 'REYES', fechaNac: '1985-04-10', sexo: 'M' },
      ],
    },
    metadataCanal: { cproducto: '51', cramo: 51 },
  };

  try {
    // 1. /validacion rechaza plan manipulado con 400 (sin llamar a Sis2000)
    const rBadPlan = await fetch(`${baseUrl}/api/personas/validacion`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        plan: 'PLAN_FALSO',
        state: { ...baseState, selectedPlan: { cplan: 'PLAN_FALSO', cramo: 51 }, cproveedor: '309549570' },
      }),
    });
    const jBadPlan = await rBadPlan.json();
    assert.equal(rBadPlan.status, 400);
    assert.equal(jBadPlan.code, 'INVALID_COMBINADO_PLAN');
    assert.equal(validateEmissionCalls, 0);

    // 2. /validacion rechaza proveedor manipulado con 400
    const rBadProv = await fetch(`${baseUrl}/api/personas/validacion`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        plan: 'COMBF1',
        state: { ...baseState, selectedPlan: { cplan: 'COMBF1', cramo: 51 }, cproveedor: '999999999' },
      }),
    });
    const jBadProv = await rBadProv.json();
    assert.equal(rBadProv.status, 400);
    assert.equal(jBadProv.code, 'INVALID_COMBINADO_PROVEEDOR');
    assert.equal(validateEmissionCalls, 0);

    // 3. /validacion permite plan + proveedor válidos y devuelve authorizedProveedor
    const rOk = await fetch(`${baseUrl}/api/personas/validacion`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        plan: 'COMBF1',
        state: {
          ...baseState,
          selectedPlan: { cplan: 'COMBF1', cramo: 51 },
          cproveedor: '309549570',
          selectedProveedor: { cci_rif: 309549570, cclave_num: 1, itiposerv: 'MED' },
        },
      }),
    });
    const jOk = await rOk.json();
    assert.equal(rOk.status, 200);
    assert.equal(jOk.success, true);
    assert.equal(jOk.authorizedProveedor?.xproveedor, 'CENTRO MEDICO INTEGRA');
    assert.equal(validateEmissionCalls, 1);

    // 4. /emision también rechaza proveedor manipulado con 400 antes de cotizar o emitir
    const rEmitBad = await fetch(`${baseUrl}/api/personas/emision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        state: { ...baseState, selectedPlan: { cplan: 'COMBF1', cramo: 51 }, cproveedor: '999999999' },
      }),
    });
    const jEmitBad = await rEmitBad.json();
    assert.equal(rEmitBad.status, 400);
    assert.equal(jEmitBad.code, 'INVALID_COMBINADO_PROVEEDOR');
    assert.equal(cotizacionCalls, 0, 'no debe cotizar ni emitir si el proveedor fue manipulado');
  } finally {
    server.close();
    personasClient.getPlanesPer = origGetPlanesPer;
    personasClient.validateEmissionPerson = origValidateEmission;
    personasClient.getCotizacionPer = origGetCotizacion;
    nestApiClient.getValrepProveedores = origGetProveedores;
    delete require.cache[valPath];
    delete require.cache[personasRoutePath];
  }
});

test('isCombinadoSubmission: el JWT manda sobre lo que declara el cliente (no se puede evadir la validación)', () => {
  const { isCombinadoSubmission } = require('../src/services/validateCombinadoSubmission');

  // JWT solo con cramo 51 + cliente declara otro cproducto: sigue siendo Combinado.
  assert.equal(
    isCombinadoSubmission({ authMetadata: { cramo: 51 }, body: { cproducto: '76' } }).isCombinado,
    true,
  );
  assert.equal(
    isCombinadoSubmission({ authMetadata: { cramo: '51' }, selectedPlan: { cproducto: '76', cramo: 9 } }).isCombinado,
    true,
  );
  // JWT con cproducto 51 + cliente declara otro: Combinado.
  assert.equal(
    isCombinadoSubmission({ authMetadata: { cproducto: '51' }, body: { cproducto: '76' } }).isCombinado,
    true,
  );
  // JWT de otro producto/ramo + cliente dice 51: no es Combinado (manda el JWT).
  assert.equal(
    isCombinadoSubmission({ authMetadata: { cproducto: '76' }, body: { cproducto: '51', cramo: 51 } }).isCombinado,
    false,
  );
  assert.equal(
    isCombinadoSubmission({ authMetadata: { cramo: 7 }, body: { cproducto: '51', cramo: 51 } }).isCombinado,
    false,
  );
  // JWT sin producto ni ramo: se usa lo declarado, y un cproducto explícito manda sobre el ramo.
  assert.equal(isCombinadoSubmission({ authMetadata: {}, body: { cproducto: '51' } }).isCombinado, true);
  assert.equal(isCombinadoSubmission({ authMetadata: {}, body: { cproducto: '82', cramo: 51 } }).isCombinado, false);
  assert.equal(isCombinadoSubmission({ authMetadata: {}, cramo: 51 }).isCombinado, true);
  assert.equal(isCombinadoSubmission({ authMetadata: {}, cramo: 9 }).isCombinado, false);
});
