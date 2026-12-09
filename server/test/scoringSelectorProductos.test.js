/**
 * Selector de productos del scoring: healthProductoRamo (product_config) decide el ramo del
 * cuestionario de un producto sin lista por variable de entorno. 7 y 51 no cambian.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  catalogForProducto,
  questionsStoredForRamo,
  ramoForProductoConfig,
  scoringRulesStoredForRamo,
} = require('../src/config/healthQuestionsByRamo');
const nexus = require('../src/services/nexusProductConfig');
const { resolveQuestionsForPlan } = require('../src/config/funeralHealthQuestions');

const p = (id) => ({ id, type: 'boolean', label: id, required: true, plans: ['*'] });
const reglas = { rangesEnabled: true, ranges: { emit: { min: 0, max: 29 } } };
const cfgBase = {
  healthQuestionsByRamo: { 7: [p('salud1')], 51: [p('comb1')], 60: [p('nuevo1'), p('nuevo2')], 999: [p('todos1')] },
  healthScoringRulesByRamo: { 60: reglas },
  healthProductoRamo: { 60: '60', '*': '999' },
};

test('storedRamoKey acepta cualquier ramo numérico con lista guardada; 7, 51 y 45 siguen igual', () => {
  assert.deepEqual(questionsStoredForRamo(cfgBase, 60).map((q) => q.id), ['nuevo1', 'nuevo2']);
  assert.deepEqual(questionsStoredForRamo(cfgBase, 7).map((q) => q.id), ['salud1']);
  assert.deepEqual(questionsStoredForRamo(cfgBase, 51).map((q) => q.id), ['comb1']);
  assert.deepEqual(scoringRulesStoredForRamo(cfgBase, 60), reglas);
  assert.equal(questionsStoredForRamo(cfgBase, 18), null);
  assert.equal(questionsStoredForRamo(cfgBase, 'x'), null);
  assert.equal(questionsStoredForRamo({ healthQuestionsByRamo: { 9: [p('f')] } }, 45).length, 1);
});

test('ramoForProductoConfig: producto propio, luego "*", si no null', () => {
  assert.equal(ramoForProductoConfig(cfgBase, '60'), 60);
  assert.equal(ramoForProductoConfig(cfgBase, '88'), 999);
  assert.equal(ramoForProductoConfig({ healthProductoRamo: { 60: 60 } }, '88'), null);
  assert.equal(ramoForProductoConfig({}, '60'), null);
  assert.equal(ramoForProductoConfig(cfgBase, ''), null);
});

test('las listas por variable de entorno siguen mandando (51 combinado, 14 salud)', () => {
  assert.equal(catalogForProducto('51').cramo, 51);
  assert.equal(catalogForProducto('14').cramo, 7);
  assert.equal(catalogForProducto('60'), null);
});

async function resolver(cproducto, cfg, extra = {}) {
  const original = nexus.fetchProductConfig;
  nexus.fetchProductConfig = async () => cfg;
  const log = console.log;
  console.log = () => {};
  try {
    return await resolveQuestionsForPlan('1', { cproducto, empresaId: 7, ...extra });
  } finally {
    console.log = log;
    nexus.fetchProductConfig = original;
  }
}

test('producto elegido en el selector usa su cuestionario y su semáforo', async () => {
  const r = await resolver('60', cfgBase);
  assert.equal(r.source, 'nexus-ramo');
  assert.deepEqual(r.questions.map((q) => q.id), ['nuevo1', 'nuevo2']);
  assert.equal(r.scoringRules.ranges.emit.max, 29);
});

test('"Todos": un producto sin mapa propio usa el ramo de "*"', async () => {
  const r = await resolver('88', cfgBase);
  assert.deepEqual(r.questions.map((q) => q.id), ['todos1']);
});

test('sin mapa, un producto desconocido sigue sin cuestionario (como antes)', async () => {
  const r = await resolver('88', { healthQuestionsByRamo: { 7: [p('salud1')] } });
  assert.equal(r.source, 'sin-cuestionario');
  assert.deepEqual(r.questions, []);
});

test('soloProducto (RCV/patrimoniales): ignora "*" y solo usa el producto configurado', async () => {
  assert.equal(ramoForProductoConfig(cfgBase, '88', { soloExacto: true }), null);
  assert.equal(ramoForProductoConfig(cfgBase, '60', { soloExacto: true }), 60);
  const sin = await resolver('24', cfgBase, { soloProducto: true });
  assert.equal(sin.source, 'sin-cuestionario');
  assert.deepEqual(sin.questions, []);
  const con = await resolver('24', { ...cfgBase, healthProductoRamo: { 24: 60, '*': 999 } }, { soloProducto: true });
  assert.deepEqual(con.questions.map((q) => q.id), ['nuevo1', 'nuevo2']);
  // Sin la bandera, personas sigue heredando "*" como antes.
  const personas = await resolver('24', cfgBase);
  assert.deepEqual(personas.questions.map((q) => q.id), ['todos1']);
});

test('clasificarProducto: RCV y patrimonial ya piden cuestionario si están configurados', () => {
  const { clasificarProducto } = require('../src/config/productosScoring');
  assert.equal(clasificarProducto({ cproducto: '24', cramo: 18 }).cuestionario, true);
  assert.equal(clasificarProducto({ cproducto: '88', cramo: 28 }).cuestionario, true);
});

test('Salud (14) y Combinado (51) siguen leyendo su ramo, aunque exista el mapa', async () => {
  const salud = await resolver('14', cfgBase);
  assert.deepEqual(salud.questions.map((q) => q.id), ['salud1']);
  const comb = await resolver('51', cfgBase);
  assert.deepEqual(comb.questions.map((q) => q.id), ['comb1']);
  assert.equal(comb.source, 'nexus-ramo');
});

test('mapa apuntando al ramo de otro: producto 52 -> ramo 7 (copia sin duplicar lista)', async () => {
  const r = await resolver('52', { ...cfgBase, healthProductoRamo: { 52: 7 } });
  assert.deepEqual(r.questions.map((q) => q.id), ['salud1']);
});

test('listarProductosScoring: env por defecto + productos de los planes, sin duplicar', () => {
  const { listarProductosScoring } = require('../src/config/productosScoring');
  const lista = listarProductosScoring({}, [
    { cproducto: '51', cramo: 51, xproducto: 'Repetido' },
    { cproducto: '60', cramo: 1, xproducto: 'Otro producto' },
    { cramo: 1 },
  ]);
  const por = Object.fromEntries(lista.map((x) => [x.cproducto, x]));
  assert.deepEqual(['14', '15', '51', '57', '60', '76', '78', '79'], lista.map((x) => x.cproducto));
  assert.equal(por['51'].cramo, 51);
  assert.equal(por['51'].nombre, 'Repetido'); // el nombre del plan gana al genérico de la lista env
  assert.equal(por['76'].cramo, 1);
  assert.equal(por['60'].cramo, 60);
  assert.equal(por['60'].nombre, 'Otro producto');
});

test('listarProductosScoring respeta las listas del .env', () => {
  const { listarProductosScoring } = require('../src/config/productosScoring');
  const lista = listarProductosScoring({ LAMUNDIAL_PRODUCTOS_VIDA: '76,77', LAMUNDIAL_PRODUCTOS_AP: 'x,80' });
  assert.ok(lista.some((p) => p.cproducto === '77' && p.cramo === 1));
  assert.ok(lista.some((p) => p.cproducto === '80' && p.cramo === 5));
  assert.ok(!lista.some((p) => p.cproducto === 'x'));
});

test('listarProductosScoring trae el ramo real del plan (ramoPlan) para mostrarlo', () => {
  const { listarProductosScoring } = require('../src/config/productosScoring');
  const lista = listarProductosScoring({}, [{ cproducto: '60', cramo: 5, xproducto: 'Producto AP' }]);
  const p = lista.find((x) => x.cproducto === '60');
  assert.equal(p.ramoPlan, 5);
  assert.equal(p.cramo, 60);
  assert.equal(lista.find((x) => x.cproducto === '76').ramoPlan, 1);
});

test('construirProductosScoring: junta ramos, no se cae si uno falla y avisa', async () => {
  const { construirProductosScoring } = require('../src/config/productosScoring');
  const log = console.error; console.error = () => {};
  try {
    const parcial = await construirProductosScoring({}, async ({ cramo }) => {
      if (cramo === 7) throw new Error('timeout');
      return { planes: cramo === 1 ? [{ cproducto: '90', cramo: 1, xproducto: 'Vida Plus' }] : [] };
    }, {});
    assert.equal(parcial.success, true);
    assert.ok(parcial.productos.some((p) => p.cproducto === '90' && p.nombre === 'Vida Plus'));
    assert.match(parcial.aviso, /incompleta/);
    const caido = await construirProductosScoring({}, async () => { throw new Error('401'); }, {});
    assert.ok(caido.productos.length >= 7);
    assert.match(caido.aviso, /No se pudo leer el catálogo/);
    const ok = await construirProductosScoring({}, async () => ({ planes: [] }), {});
    assert.equal(ok.aviso, undefined);
  } finally { console.error = log; }
});

test('GET /productos-scoring responde la lista por HTTP (router real con planes simulados)', async () => {
  const express = require('express');
  const planesPath = require.resolve('../src/services/planesClient');
  require(planesPath);
  const real = require.cache[planesPath].exports.fetchPlanesV2;
  require.cache[planesPath].exports.fetchPlanesV2 = async ({ cramo }) => ({
    planes: cramo === 5 ? [{ cproducto: '80', cramo: 5, xproducto: 'AP Total' }] : [],
  });
  const rutaPersonas = require.resolve('../src/routes/personas');
  delete require.cache[rutaPersonas];
  const router = require('../src/routes/personas');
  const app = express();
  app.use('/api/personas', router);
  const srv = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/personas/productos-scoring`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.success, true);
    assert.ok(body.productos.some((p) => p.cproducto === '80' && p.nombre === 'AP Total' && p.ramoPlan === 5));
    assert.ok(body.productos.some((p) => p.cproducto === '76'));
  } finally {
    srv.close();
    require.cache[planesPath].exports.fetchPlanesV2 = real;
    delete require.cache[rutaPersonas];
  }
});

test('soloProducto: no hereda el cuestionario de fábrica de Vida/AP aunque el cproducto esté en las listas por entorno', async () => {
  const r = await resolver('76', cfgBase, { soloProducto: true });
  assert.equal(r.source, 'sin-cuestionario');
  assert.deepEqual(r.questions, []);
});
