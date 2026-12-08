import test from 'node:test';
import assert from 'node:assert/strict';
import { aseguradosFueraPorDatos, avisoAseguradosFuera, textoParaAsegurados } from './aseguradosFuera.ts';

test('sin faltantes no hay aviso', () => {
  const lista = [
    { identificacion: 'V1', fechaNac: '1990-01-01' },
    { identificacion: 'V2', fechaNac: '1991-01-01', parentesco: '2' },
  ];
  const fuera = aseguradosFueraPorDatos(lista);
  assert.deepEqual(fuera, []);
  assert.equal(avisoAseguradosFuera(2, 2, fuera), '');
});

test('asegurado 2 sin fecha de nacimiento', () => {
  const lista = [
    { identificacion: 'V1', fechaNac: '1990-01-01' },
    { identificacion: 'V2', parentesco: '2', nombre: 'Ana', apellido: 'Perez' },
  ];
  const fuera = aseguradosFueraPorDatos(lista);
  assert.equal(
    avisoAseguradosFuera(2, 1, fuera),
    'La prima incluye 1 de 2 asegurados. Asegurado 2 (Ana Perez): falta la fecha de nacimiento.',
  );
});

test('varios motivos y parentesco solo exigido a dependientes', () => {
  const fuera = aseguradosFueraPorDatos([{ identificacion: 'V1', fechaNac: '1990-01-01' }, { identificacion: 'V2' }]);
  assert.equal(fuera[0].numero, 2);
  assert.deepEqual(fuera[0].faltantes, ['la fecha de nacimiento', 'el parentesco']);
  assert.match(avisoAseguradosFuera(2, 1, fuera), /falta la fecha de nacimiento y el parentesco\./);
  assert.deepEqual(aseguradosFueraPorDatos([{ identificacion: 'V1', fechaNac: '1990-01-01' }]), []);
});

test('texto para N asegurados', () => {
  assert.equal(textoParaAsegurados(1), '');
  assert.equal(textoParaAsegurados(3), 'para 3 asegurados');
});
