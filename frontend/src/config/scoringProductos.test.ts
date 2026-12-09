/**
 * Selector de productos del scoring y «Copiar preguntas de…».
 * Correr: node --test frontend/src/config/scoringProductos.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  agregarProducto,
  copiarPreguntas,
  copiarReglas,
  etiquetaRamo,
  opcionesRamos,
  parseProductoRamo,
} from './scoringProductos.ts';

test('sin mapa ni ramos extra: el selector es el de siempre (9, 1, 5, 7, 51)', () => {
  const o = opcionesRamos(['1', '5', '7', '9', '51'], {});
  assert.deepEqual(o.map((x) => x.key), ['9', '1', '5', '7', '51']);
  assert.deepEqual(o.map((x) => x.label), [
    'Funerario', 'Vida', 'Accidentes personales', 'Salud', 'Combinado Familiar',
  ]);
});

test('un producto agregado y un ramo guardado aparecen en el selector', () => {
  const r = agregarProducto({}, '60', '60');
  assert.deepEqual(r, { mapa: { '60': '60' }, ramo: '60' });
  const o = opcionesRamos(['7', '18'], r!.mapa, { '60': 'Mi producto' });
  assert.deepEqual(o.map((x) => x.key), ['9', '1', '5', '7', '51', '18', '60']);
  assert.equal(o.find((x) => x.key === '60')!.label, 'Mi producto');
  assert.equal(o.find((x) => x.key === '18')!.label, 'Ramo 18');
});

test('«Todos» usa la clave * y un ramo propio (999 por defecto)', () => {
  const r = agregarProducto({ '60': '60' }, '*');
  assert.deepEqual(r!.mapa, { '60': '60', '*': '999' });
  assert.equal(etiquetaRamo('999', r!.mapa), 'Todos los productos');
  assert.equal(agregarProducto({}, 'abc'), null);
});

test('un producto puede apuntar al ramo de otro (p. ej. 52 -> ramo 51)', () => {
  const r = agregarProducto({}, '52', '51');
  assert.deepEqual(r!.mapa, { '52': '51' });
  assert.equal(etiquetaRamo('51', r!.mapa), 'Combinado Familiar');
});

test('parseProductoRamo descarta entradas inválidas', () => {
  assert.deepEqual(parseProductoRamo({ '60': 60, x: 'a', '70': 0, '*': '7' }), { '60': '60', '*': '7' });
  assert.deepEqual(parseProductoRamo(null), {});
  assert.deepEqual(parseProductoRamo([1]), {});
});

test('copiar preguntas: copia profunda, conserva opciones de multi_select y abre los planes', () => {
  const salud = [
    { id: 'a', type: 'boolean', label: 'A', plans: ['14', '15'], scoreIfTrue: 10 },
    {
      id: 'b', type: 'multi_select', label: 'B', plans: ['14'],
      options: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }],
      optionScores: { x: 5, y: 8 },
    },
    { id: 'c', type: 'text', label: 'C', plans: ['*'], showIf: { field: 'a', equals: true } },
  ];
  const original = JSON.parse(JSON.stringify(salud));
  const copia = copiarPreguntas(salud);
  assert.equal(copia.length, 3);
  assert.deepEqual(copia[1].options, salud[1].options);
  assert.deepEqual(copia[1].optionScores, { x: 5, y: 8 });
  assert.deepEqual(copia[2].showIf, { field: 'a', equals: true });
  assert.deepEqual(copia.map((q) => q.plans), [['*'], ['*'], ['*']]);
  // no comparte referencias con el origen (7 queda igual)
  copia[1].options![0].label = 'cambiado';
  assert.deepEqual(salud, original);
});

test('copiar reglas del semáforo: profunda y null si no hay', () => {
  const reglas = { ranges: { emit: { min: 0, max: 29 } } };
  const c = copiarReglas(reglas)!;
  c.ranges.emit.max = 5;
  assert.equal(reglas.ranges.emit.max, 29);
  assert.equal(copiarReglas(null), null);
});
