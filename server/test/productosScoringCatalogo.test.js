/**
 * Selector de productos del scoring con el catálogo del MarketPlace (maproductos) como fuente principal.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { listarProductosScoring, construirProductosScoring, clasificarProducto } = require('../src/config/productosScoring');

const cat = [
  { cproducto: '14', xdescripcion_l: 'Salud Individual', cramo: 7, xform: 'salud' },
  { cproducto: '15', xdescripcion_l: 'Salud Individual', cramo: 7, xdescripcion_prod: 'Plan familiar', xform: 'salud' },
  { cproducto: '24', xdescripcion_l: 'Responsabilidad Civil de Vehículos', cramo: 18, xform: 'rcv' },
  { cproducto: '58', xdescripcion_l: 'Hogar Seguro', cramo: 20, xdescripcion_c: 'hogar.png' },
  { cproducto: 'x', xdescripcion_l: 'inválido' },
];
const por = (l, c) => l.find((p) => p.cproducto === c);

test('el nombre del catálogo gana y no queda «Producto N»', () => {
  const l = listarProductosScoring({}, [{ cproducto: '58', cramo: 1, xproducto: '' }, { cproducto: '77', cramo: 1, xproducto: '' }], cat);
  assert.equal(por(l, '58').nombre, 'Hogar Seguro');
  assert.equal(por(l, '24').nombre, 'Responsabilidad Civil de Vehículos');
  assert.equal(por(l, '77').nombre, 'Producto 77');
  assert.equal(por(l, 'x'), undefined);
});

test('sin duplicados por código y respaldo de env/planes', () => {
  const l = listarProductosScoring({}, [{ cproducto: '25', cramo: 1, xproducto: 'Viajero', xplan: 'P1' }, { cproducto: '25', cramo: 1, xproducto: 'Viajero' }], cat);
  assert.equal(l.filter((p) => p.cproducto === '14').length, 1);
  assert.equal(l.filter((p) => p.cproducto === '25').length, 1);
  assert.equal(por(l, '25').nombre, 'Viajero');
  assert.equal(por(l, '57').nombre, 'Funerario'); // solo env
  assert.equal(por(l, '76').nombre, 'Vida');
});

test('mismo nombre en dos códigos: detalle del catálogo; sin detalle queda vacío', () => {
  const l = listarProductosScoring({}, [], cat);
  assert.equal(por(l, '15').detalle, 'Plan familiar');
  assert.equal(por(l, '14').detalle, '');
  assert.equal(por(l, '24').detalle, '');
});

test('aplicabilidad: personas sí; RCV y patrimonial no', () => {
  const l = listarProductosScoring({}, [], cat);
  assert.deepEqual([por(l, '14').tipo, por(l, '14').cuestionario], ['personas', true]);
  assert.deepEqual([por(l, '24').tipo, por(l, '24').cuestionario], ['rcv', false]);
  assert.deepEqual([por(l, '58').tipo, por(l, '58').cuestionario], ['patrimonial', false]);
  assert.equal(por(l, '57').cuestionario, true);
  assert.equal(clasificarProducto({ cproducto: '99', ramoPlan: 45 }).cuestionario, true);
  assert.equal(clasificarProducto({ cproducto: '99', ramoPlan: 28 }).tipo, 'rcv');
});

test('si falla el catálogo se usa el respaldo y se avisa', async () => {
  const log = console.error;
  console.error = () => {};
  try {
    const b = await construirProductosScoring({}, async () => ({ planes: [] }), {}, async () => { throw new Error('caído'); });
    assert.ok(b.productos.length >= 6);
    assert.match(b.aviso, /MarketPlace/);
    const ok = await construirProductosScoring({}, async () => ({ planes: [] }), {}, async () => cat);
    assert.equal(por(ok.productos, '58').nombre, 'Hogar Seguro');
    assert.equal(ok.aviso, undefined);
  } finally { console.error = log; }
});
