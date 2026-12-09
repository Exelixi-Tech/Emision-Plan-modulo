/**
 * Selector de productos del scoring y «Copiar preguntas de…».
 * Correr: node --test frontend/src/config/scoringProductos.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  agregarProducto,
  armarPreguntasPorRamo,
  clavesRamoACargar,
  copiarPreguntas,
  copiarReglas,
  etiquetaRamo,
  opcionesRamos,
  buscarProductos,
  filtrarProductos,
  opcionesCopiar,
  opcionesProductos,
  parseCatalogoProductos,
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
  assert.deepEqual(r, { mapa: { '60': '60' }, ramo: '60', producto: '60' });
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

test('clavesRamoACargar: ramo guardado fuera de los fijos y del mapa (60) se carga', () => {
  const claves = clavesRamoACargar({ '60': [{ id: 'a' }], '7': [], x: [] }, { '80': '80' });
  for (const k of ['1', '5', '7', '9', '51', '60', '80']) assert.ok(claves.includes(k), k);
  assert.ok(!claves.includes('x'));
});

test('armarPreguntasPorRamo: el ramo 60 y los fijos 1/5/7/9/51 llegan intactos al payload', () => {
  const byRamo: Record<string, { id: string }[]> = {
    '1': [{ id: 'v' }], '5': [{ id: 'ap' }], '7': [{ id: 's' }], '51': [{ id: 'cf' }], '60': [{ id: 'p60' }],
  };
  const out = armarPreguntasPorRamo(byRamo, [{ id: 'fun' }], (l) => l);
  assert.deepEqual(out, { ...byRamo, '9': [{ id: 'fun' }] });
  // flujo completo: lo que se carga es lo que se envía
  const stored = { ...byRamo, '9': [{ id: 'fun' }] };
  const cargado: Record<string, { id: string }[]> = {};
  for (const k of clavesRamoACargar(stored, {})) cargado[k] = stored[k as keyof typeof stored] ?? [];
  const payload = armarPreguntasPorRamo(cargado, cargado['9'], (l) => l);
  assert.deepEqual(payload, stored);
});

test('agregarProducto devuelve la clave normalizada del producto', () => {
  assert.equal(agregarProducto({}, 'P-60', '60')!.producto, '60');
  assert.equal(agregarProducto({}, ' * ')!.producto, '*');
});

test('opcionesProductos: «*», catálogo y guardados sin duplicar', () => {
  const o = opcionesProductos(
    [{ cproducto: '51', nombre: 'Combinado Familiar', cramo: 51 }, { cproducto: '60', nombre: 'Otro' }],
    { '60': '60', '88': '88' },
    { '88': 'Guardado' },
  );
  assert.deepEqual(o.map((x) => x.value), ['*', '51', '60', '88']);
  assert.equal(o[1].label, 'Combinado Familiar · 51 · Combinado Familiar');
  assert.equal(o[1].ramo, '51');
  assert.equal(o[3].label, 'Guardado · 88 · ramo 88');
  assert.match(o[0].label, /Todos los productos sin cuestionario propio/);
});

test('filtrarProductos busca por código o nombre y conserva «*»', () => {
  const o = opcionesProductos([{ cproducto: '51', nombre: 'Combinado Familiar' }, { cproducto: '76', nombre: 'Vida' }], {});
  assert.deepEqual(filtrarProductos(o, 'combi').map((x) => x.value), ['*', '51']);
  assert.deepEqual(filtrarProductos(o, '76').map((x) => x.value), ['*', '76']);
  assert.equal(filtrarProductos(o, '').length, 3);
});

test('parseCatalogoProductos descarta códigos no numéricos', () => {
  assert.deepEqual(parseCatalogoProductos([{ cproducto: '57', nombre: 'F' }, { cproducto: 'x' }, null]).map((p) => p.cproducto), ['57']);
  assert.deepEqual(parseCatalogoProductos(undefined), []);
});

test('opcionesCopiar: 5 fijos siempre, extras solo con preguntas, sin el destino', () => {
  const ops = opcionesRamos(['60', '70'], { '60': '60', '70': '70' });
  const cuenta = (r: string) => (r === '60' ? 3 : 0);
  assert.deepEqual(opcionesCopiar(ops, '7', cuenta).map((x) => x.key), ['9', '1', '5', '51', '60']);
  assert.deepEqual(opcionesCopiar(ops, '60', cuenta).map((x) => x.key), ['9', '1', '5', '7', '51']);
});

test('buscarProductos: sin texto devuelve todos (sin «*»), en orden', () => {
  const o = opcionesProductos([{ cproducto: '51', nombre: 'Combinado Familiar', ramoPlan: 51 }, { cproducto: '76', nombre: 'Vida', ramoPlan: 1 }], {});
  assert.deepEqual(buscarProductos(o, '').map((x) => x.value), ['51', '76']);
  assert.deepEqual(buscarProductos(o, '   ').map((x) => x.value), ['51', '76']);
  assert.equal(o[2].label, 'Vida · 76 · Vida');
});

test('buscarProductos: sin distinguir mayúsculas ni acentos, por nombre, código o ramo', () => {
  const o = opcionesProductos([
    { cproducto: '14', nombre: 'Salud Integral', ramoPlan: 7 },
    { cproducto: '60', nombre: 'Protección Médica', ramoPlan: 60 },
  ], {});
  assert.deepEqual(buscarProductos(o, 'PROTECCION').map((x) => x.value), ['60']);
  assert.deepEqual(buscarProductos(o, 'médica').map((x) => x.value), ['60']);
  assert.deepEqual(buscarProductos(o, 'salud').map((x) => x.value), ['14']);
  assert.deepEqual(buscarProductos(o, '14').map((x) => x.value), ['14']);
  assert.deepEqual(buscarProductos(o, 'rcv'), []);
});

test('opcionesProductos: detalle para homónimos y aviso si el flujo no muestra el cuestionario', () => {
  const o = opcionesProductos([
    { cproducto: '14', nombre: 'Salud Individual', ramoPlan: 7 },
    { cproducto: '15', nombre: 'Salud Individual', ramoPlan: 7, detalle: 'Plan familiar' },
    { cproducto: '24', nombre: 'RC Vehículos', ramoPlan: 18, tipo: 'rcv', cuestionario: false },
  ], {});
  const lab = (c: string) => o.find((x) => x.value === c)!;
  assert.equal(lab('15').label, 'Salud Individual · Plan familiar · 15 · Salud');
  assert.equal(lab('14').label, 'Salud Individual · 14 · Salud');
  assert.equal(lab('14').cuestionario, true);
  assert.equal(lab('24').cuestionario, false);
  assert.equal(lab('24').label, 'RC Vehículos · 24 · RCV ramo 18 (no muestra cuestionario al emitir)');
  assert.equal(o.filter((x) => x.value === '14').length, 1);
});
