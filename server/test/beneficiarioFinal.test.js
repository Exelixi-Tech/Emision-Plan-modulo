/**
 * Beneficiario final (J): el bloque del wizard llega intacto a nest-api (RCV, personas, patrimoniales)
 * y los errores BENEFICIARIO_FINAL_* conservan código y mensaje.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildEmissionRequest, toLaMundialEmissionPayload } = require('../src/services/policyMapper');
const personasMapper = require('../src/services/personasMapper');
const { mapWizardToGeneralRisksEmitDto } = require('../src/services/patrimonialMapper');
const bf = require('../src/services/beneficiarioFinal');

const BF = { tipo_cedula: 'V', rif: '12345678', nombre: 'ANA', apellido: 'PEREZ', fnac: '1980-02-03', sexo: 'F', estado_civil: 'S' };
const tomadorJ = {
  tipoDoc: 'J', identificacion: '313005495', nombre: 'EMPRESA EJEMPLO, C.A.', telefono: '04141234567',
  email: 'e@example.com', cestado: 17, cciudad: 1, direccion: 'AV PRINCIPAL', fechaConstitucion: '2005-03-21',
};

test('normalize: acepta claves del wizard, deja solo dígitos y descarta bloque vacío', () => {
  assert.deepEqual(
    bf.normalizeBeneficiarioFinal({ tipoDoc: 'v', identificacion: 'V-12.345.678', nombre: ' Ana ', apellido: 'Perez', segundoNombre: 'M', fechaNac: '1980-02-03', estadoCivil: 's' }),
    { tipo_cedula: 'V', rif: '12345678', nombre: 'Ana', segundo_nombre: 'M', apellido: 'Perez', fnac: '1980-02-03', estado_civil: 'S' },
  );
  assert.equal(bf.normalizeBeneficiarioFinal({}), undefined);
  assert.equal(bf.normalizeBeneficiarioFinal({ nombre: '  ' }), undefined);
  assert.equal(bf.normalizeBeneficiarioFinal(null), undefined);
});

test('RCV: beneficiario_final y beneficiario_final_titular llegan al body de nest-api', () => {
  const state = {
    tomador: tomadorJ,
    beneficiario_final: BF,
    asegurado: { tipoDoc: 'J', identificacion: '299000111', nombre: 'TITULAR J, C.A.', direccion: 'X', fechaConstitucion: '2001-01-01' },
    sameInsured: false,
    beneficiario_final_titular: { ...BF, rif: '87654321' },
    vehicle: { placa: 'AB123CD', serial: '8X1234567890', año: '2015', marca: 'TOYOTA', modelo: 'COROLLA' },
  };
  const { payload } = buildEmissionRequest(state, { mprima: 10, mprimaext: 1, ptasa: 1 });
  assert.deepEqual(payload.beneficiario_final, BF);
  assert.equal(payload.beneficiario_final_titular.rif, '87654321');
  const body = toLaMundialEmissionPayload(payload, {});
  assert.deepEqual(body.beneficiario_final, BF);
  assert.equal(body.beneficiario_final_titular.rif, '87654321');
  // No se mezcla con el beneficiario preferencial (claves planas *_beneficiario).
  assert.equal(Object.keys(body).some((k) => /_beneficiario$/.test(k)), false);
});

test('RCV sin bloque: no se agregan claves (flag off = comportamiento actual)', () => {
  const state = { tomador: tomadorJ, sameInsured: true, vehicle: { placa: 'AB123CD', serial: '8X1234567890', año: '2015', marca: 'TOYOTA', modelo: 'COROLLA' } };
  const { payload } = buildEmissionRequest(state, { mprima: 10, mprimaext: 1, ptasa: 1 });
  assert.equal('beneficiario_final' in payload, false);
  assert.equal('beneficiario_final_titular' in payload, false);
  assert.equal('beneficiario_final' in toLaMundialEmissionPayload(payload, {}), false);
});

test('personas: beneficiario_final del tomador J viaja en /personas/emision', () => {
  const titular = { tipoDoc: 'V', identificacion: '12345678', nombre: 'ANA', apellido: 'PEREZ', sexo: 'F', estadoCivil: 'S', fechaNac: '1990-05-10', parentesco: 1 };
  const st = {
    tomador: tomadorJ,
    beneficiario_final: BF,
    sameInsured: false,
    selectedPlan: { cplan: 'TEMP1A', cramo: 1 },
    funeral: { asegurados: [titular], beneficiarios: [] },
  };
  const { payload } = personasMapper.buildEmissionPersonRequest(st, { mprimaext: 50, ptasa: 40 });
  assert.deepEqual(payload.beneficiario_final, BF);
  const sin = personasMapper.buildEmissionPersonRequest({ ...st, beneficiario_final: undefined }, { mprimaext: 50, ptasa: 40 });
  assert.equal('beneficiario_final' in sin.payload, false);
});

test('patrimoniales: beneficiario_final en la raíz del payload generalRisks', () => {
  const st = { tomador: tomadorJ, beneficiario_final: BF, sameInsured: true, selectedPlan: { cplan: 'X', cramo: 20 }, patrimoniales: {} };
  const { payload } = mapWizardToGeneralRisksEmitDto(st, { mprimaext: 10, ptasa: 1 }, { plan: 'X', cramo: 20 });
  assert.deepEqual(payload.beneficiario_final, BF);
});

test('errores: código BENEFICIARIO_FINAL_* se conserva (cliente RCV, personas, patrimonial)', () => {
  assert.equal(bf.isBeneficiarioFinalCode('BENEFICIARIO_FINAL_REQUERIDO'), true);
  assert.equal(bf.isBeneficiarioFinalCode('BENEFICIARIO_FINAL_DISTINTO'), true);
  assert.equal(bf.isBeneficiarioFinalCode('OTRO'), false);
});

test('mapClientError: BENEFICIARIO_FINAL_* sale como 400 con el mensaje de nest-api', () => {
  const { testHooks, PolicyError } = require('../src/services/policyService');
  for (const code of ['BENEFICIARIO_FINAL_REQUERIDO', 'BENEFICIARIO_FINAL_INVALIDO', 'BENEFICIARIO_FINAL_DISTINTO']) {
    const err = Object.assign(new Error('Beneficiario final obligatorio para entes jurídicos'), { code, httpStatus: 400 });
    const mapped = testHooks.mapClientError(err, 'emit');
    assert.ok(mapped instanceof PolicyError);
    assert.equal(mapped.code, code);
    assert.equal(mapped.httpStatus ?? mapped.status, 400);
    assert.match(mapped.message, /Beneficiario final obligatorio/);
  }
});

test('el BF de la raíz del wizard (así lo deja el Formulario) tiene prioridad sobre el del tomador', () => {
  const otro = { ...BF, rif: '11111111' };
  const r = bf.resolveBeneficiarioFinalTomador({ beneficiario_final: BF, tomador: { beneficiario_final: otro } });
  assert.equal(r.rif, '12345678');
  assert.equal(bf.resolveBeneficiarioFinalTomador({ tomador: { beneficiario_final: otro } }).rif, '11111111');
});

test('normalize: conserva reemplazar:true y lo omite si es false/ausente', () => {
  assert.equal(bf.normalizeBeneficiarioFinal({ ...BF, reemplazar: true }).reemplazar, true);
  assert.equal('reemplazar' in bf.normalizeBeneficiarioFinal({ ...BF, reemplazar: false }), false);
  assert.equal('reemplazar' in bf.normalizeBeneficiarioFinal(BF), false);
  const m = bf.resolveBeneficiarioFinalTitular({ beneficiario_final_titular: { ...BF, reemplazar: true } });
  assert.equal(m.reemplazar, true);
});

test('normalize: cadena J→J→V anidada llega intacta, reemplazar solo en el nivel 1 y tope de 3 niveles', () => {
  const cadena = {
    tipo_cedula: 'J', rif: 'J-500100200', nombre: 'HOLDING, C.A.', reemplazar: true,
    beneficiario_final: {
      tipo_cedula: 'J', rif: '500100300', nombre: 'FILIAL, C.A.', reemplazar: true,
      beneficiario_final: { tipo_cedula: 'V', rif: '12345678', nombre: 'Juan', apellido: 'Perez', sexo: 'M' },
    },
  };
  assert.deepEqual(bf.normalizeBeneficiarioFinal(cadena), {
    tipo_cedula: 'J', rif: '500100200', nombre: 'HOLDING, C.A.', reemplazar: true,
    beneficiario_final: {
      tipo_cedula: 'J', rif: '500100300', nombre: 'FILIAL, C.A.',
      beneficiario_final: { tipo_cedula: 'V', rif: '12345678', nombre: 'Juan', apellido: 'Perez', sexo: 'M' },
    },
  });
  const largo = { tipo_cedula: 'J', rif: '1', nombre: 'A', beneficiario_final: { tipo_cedula: 'J', rif: '2', nombre: 'B', beneficiario_final: { tipo_cedula: 'J', rif: '3', nombre: 'C', beneficiario_final: { tipo_cedula: 'V', rif: '4', nombre: 'D' } } } };
  const out = bf.normalizeBeneficiarioFinal(largo);
  assert.equal(out.beneficiario_final.beneficiario_final.rif, '3');
  assert.equal(out.beneficiario_final.beneficiario_final.beneficiario_final, undefined);
});

test('RCV: el beneficiario_final anidado llega al body de nest-api', () => {
  const anid = { tipo_cedula: 'J', rif: '500100200', nombre: 'HOLDING, C.A.', reemplazar: true, beneficiario_final: BF };
  const state = {
    tomador: tomadorJ, beneficiario_final: anid,
    vehicle: { placa: 'AB123CD', serial: '8X1234567890', año: '2015', marca: 'TOYOTA', modelo: 'COROLLA' },
  };
  const { payload } = buildEmissionRequest(state, { mprima: 10, mprimaext: 1, ptasa: 1 });
  assert.deepEqual(payload.beneficiario_final, anid);
});
