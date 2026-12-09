const test = require('node:test');
const assert = require('node:assert/strict');
const { validateCombinadoSubmission } = require('../src/services/validateCombinadoSubmission');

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

test('producto distinto a 51 (ej. Funerario 57) no ejecuta validación de Combinado', async () => {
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
