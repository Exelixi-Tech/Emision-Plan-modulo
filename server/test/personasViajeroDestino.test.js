/** iTop R-093924: destino del viaje (estado/ciudad) hacia nest-api. La ruta lo agrega solo si hay vigencia de viajero. */
const test = require('node:test');
const assert = require('node:assert/strict');
const personasMapper = require('../src/services/personasMapper');

const { viajeroDestinoDesdeFuneral } = personasMapper;

test('con destino: lleva estado_destino y ciudad_destino numericos', () => {
  assert.deepEqual(viajeroDestinoDesdeFuneral({ viajeEstadoDestino: 3, viajeCiudadDestino: 45 }), {
    estado_destino: 3,
    ciudad_destino: 45,
  });
  assert.deepEqual(viajeroDestinoDesdeFuneral({ viajeEstadoDestino: '3', viajeCiudadDestino: '45' }), {
    estado_destino: 3,
    ciudad_destino: 45,
  });
});

test('sin destino o incompleto/invalido: no los lleva', () => {
  assert.equal(viajeroDestinoDesdeFuneral(undefined), null);
  assert.equal(viajeroDestinoDesdeFuneral({}), null);
  assert.equal(viajeroDestinoDesdeFuneral({ viajeEstadoDestino: 3 }), null);
  assert.equal(viajeroDestinoDesdeFuneral({ viajeEstadoDestino: 3, viajeCiudadDestino: 0 }), null);
  assert.equal(viajeroDestinoDesdeFuneral({ viajeEstadoDestino: 'x', viajeCiudadDestino: 4 }), null);
  assert.equal(viajeroDestinoDesdeFuneral({ viajeEstadoDestino: 1.5, viajeCiudadDestino: 4 }), null);
});

test('buildEmissionPersonRequest no arrastra el destino (solo la ruta de viajero lo agrega)', () => {
  const t = { tipoDoc: 'V', identificacion: '12345678', nombre: 'ANA', apellido: 'P', sexo: 'F', estadoCivil: 'S', fechaNac: '1990-05-10', parentesco: 1 };
  const st = {
    tomador: { ...t, direccion: 'X', telefono: '04141234567', email: 'a@b.com' },
    sameInsured: true,
    selectedPlan: { cplan: 'TEMP1A', cramo: 1 },
    funeral: { asegurados: [t], beneficiarios: [], viajeEstadoDestino: 3, viajeCiudadDestino: 45 },
  };
  const { payload } = personasMapper.buildEmissionPersonRequest(st, { mprimaext: 50, ptasa: 40 });
  assert.equal(payload.estado_destino, undefined);
  assert.equal(payload.ciudad_destino, undefined);
});
