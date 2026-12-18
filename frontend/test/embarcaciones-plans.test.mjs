import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  EMBARCACIONES_PRIMA_RECAUDOS_UMBRAL_USD,
  EMBARCACIONES_RECAUDOS_MAYOR_200,
  filterEmbarcacionesPlansByUso,
  getMissingEmbarcacionesExtraDocs,
  requiresEmbarcacionesExtraDocs,
  resolveEmbarcacionUsoCategoria,
} from '../src/lib/embarcaciones-plans.ts';

const SAMPLE_PLANS = [
  { cplan: 'ER1', name: 'Embarcación Recreo Básico', desc: 'Cobertura para embarcación de recreo' },
  { cplan: 'ER2', name: 'Embarcación Recreo Plus', desc: 'Plan deportivo y recreativo' },
  { cplan: 'EC1', name: 'Embarcación Comercial Estándar', desc: 'Uso comercial y carga' },
  { cplan: 'EMB_CUSTOM', name: 'Plan Especial Recreo', desc: 'Para yates privados' },
  { cplan: 'EMB_COM', name: 'Plan Flota', desc: 'Transporte comercial marítimo' },
];

test('resolveEmbarcacionUsoCategoria clasifica recreo, comercial y desconocido', () => {
  assert.equal(resolveEmbarcacionUsoCategoria('Recreo'), 'recreo');
  assert.equal(resolveEmbarcacionUsoCategoria('Deportiva'), 'recreo');
  assert.equal(resolveEmbarcacionUsoCategoria('Uso Recreo / Deportivo'), 'recreo');

  assert.equal(resolveEmbarcacionUsoCategoria('Comercial'), 'comercial');
  assert.equal(resolveEmbarcacionUsoCategoria('Carga'), 'comercial');
  assert.equal(resolveEmbarcacionUsoCategoria('Pasajeros'), 'comercial');

  assert.equal(resolveEmbarcacionUsoCategoria(''), null);
  assert.equal(resolveEmbarcacionUsoCategoria(null), null);
  assert.equal(resolveEmbarcacionUsoCategoria(undefined), null);
  assert.equal(resolveEmbarcacionUsoCategoria('Pesca artesanal'), null);
});

test('filterEmbarcacionesPlansByUso filtra planes de recreo y excluye comerciales', () => {
  const result = filterEmbarcacionesPlansByUso(SAMPLE_PLANS, 'Recreo');
  assert.deepEqual(
    result.map((p) => p.cplan),
    ['ER1', 'ER2', 'EMB_CUSTOM'],
  );
});

test('filterEmbarcacionesPlansByUso filtra planes comerciales por código o texto', () => {
  for (const uso of ['Comercial', 'Carga', 'Pasajeros']) {
    const result = filterEmbarcacionesPlansByUso(SAMPLE_PLANS, uso);
    assert.deepEqual(
      result.map((p) => p.cplan),
      ['EC1', 'EMB_COM'],
    );
  }
});

test('filterEmbarcacionesPlansByUso devuelve catálogo completo sin uso reconocible o con fallback seguro', () => {
  assert.deepEqual(filterEmbarcacionesPlansByUso(SAMPLE_PLANS, null), SAMPLE_PLANS);
  assert.deepEqual(filterEmbarcacionesPlansByUso(SAMPLE_PLANS, 'Otro'), SAMPLE_PLANS);

  const legacyPlans = [
    { cplan: 'EMB1', name: 'Embarcaciones Estándar', desc: 'Cobertura general' },
    { cplan: 'EMB2', name: 'Embarcaciones VIP', desc: 'Cobertura amplia' },
  ];
  assert.deepEqual(filterEmbarcacionesPlansByUso(legacyPlans, 'Recreo'), legacyPlans);
  assert.deepEqual(filterEmbarcacionesPlansByUso(legacyPlans, 'Comercial'), legacyPlans);
});

test('requiresEmbarcacionesExtraDocs exige prima anual > 200 solo en Embarcaciones', () => {
  assert.equal(EMBARCACIONES_PRIMA_RECAUDOS_UMBRAL_USD, 200);
  assert.equal(requiresEmbarcacionesExtraDocs(false, 500), false);
  assert.equal(requiresEmbarcacionesExtraDocs(true, undefined), false);
  assert.equal(requiresEmbarcacionesExtraDocs(true, null), false);
  assert.equal(requiresEmbarcacionesExtraDocs(true, Number.NaN), false);
  assert.equal(requiresEmbarcacionesExtraDocs(true, 0), false);
  assert.equal(requiresEmbarcacionesExtraDocs(true, 200), false);
  assert.equal(requiresEmbarcacionesExtraDocs(true, 200.01), true);
  assert.equal(requiresEmbarcacionesExtraDocs(true, 350), true);
});

test('getMissingEmbarcacionesExtraDocs reporta faltantes y valida URLs no vacías', () => {
  assert.deepEqual(
    EMBARCACIONES_RECAUDOS_MAYOR_200.map((s) => s.key),
    ['recibo_servicio', 'referencia_bancaria', 'declaracion_islr'],
  );

  assert.deepEqual(getMissingEmbarcacionesExtraDocs(undefined), [
    'recibo_servicio',
    'referencia_bancaria',
    'declaracion_islr',
  ]);

  assert.deepEqual(
    getMissingEmbarcacionesExtraDocs({
      recibo_servicio: { name: 'luz.pdf', url: '/files/luz.pdf' },
      referencia_bancaria: { name: 'ref.pdf', url: '   ' },
    }),
    ['referencia_bancaria', 'declaracion_islr'],
  );

  assert.deepEqual(
    getMissingEmbarcacionesExtraDocs({
      recibo_servicio: { name: 'luz.pdf', url: '/files/luz.pdf' },
      referencia_bancaria: { name: 'ref.pdf', url: '/files/ref.pdf' },
      declaracion_islr: { name: 'islr.pdf', url: '/files/islr.pdf' },
    }),
    [],
  );
});
