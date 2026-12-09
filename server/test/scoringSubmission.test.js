/**
 * Scoring en RCV / cotización RCV / patrimoniales: POST /api/scoring/submissions (solo productos configurados).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createScoringSubmissionRouter } = require('../src/routes/scoringSubmission');
const {
  recargoPctDeRespuestas, recargoPctDelEstado, recargoHabilitado, armarInsureds,
} = require('../src/lib/scoringFlujos');

const PREGUNTAS = [
  { id: 'fuma', type: 'boolean', label: 'Fuma', scoreIfTrue: 30, recargoIfTrue: 5 },
  { id: 'otra', type: 'boolean', label: 'Otra', scoreIfTrue: 12, recargoIfTrue: 2.5 },
  { id: 'terminos', type: 'boolean', label: 'Declara', scoreIfTrue: 0, actionIfFalse: 'reject' },
];

function montar(overrides = {}) {
  const calls = { create: [], upsert: [], resolve: [] };
  const deps = {
    resolveQuestionsForPlan: async (cplan, opts) => {
      calls.resolve.push({ cplan, opts });
      return { questions: overrides.questions ?? PREGUNTAS, scoringRules: overrides.rules ?? { rangesEnabled: true } };
    },
    createFuneralSubmission: async (p) => { calls.create.push(p); return { id: 'sub-1', estado: 'pending', scoreTotal: p.scoreTotal }; },
    upsertHealthAnswers: (p) => { calls.upsert.push(p); },
  };
  const app = express();
  app.use(express.json());
  app.use('/api/scoring', createScoringSubmissionRouter({ ...deps, ...(overrides.deps || {}) }));
  return { app, calls };
}

async function post(app, body) {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/scoring/submissions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  } finally {
    server.close();
  }
}

const tomador = { tipoDoc: 'V', identificacion: '12345678', nombre: 'Ana', apellido: 'Pérez' };
const base = (answers, extra = {}) => ({
  flujo: 'rcv', sessionId: 'S1', cplan: 'P1', cproducto: '60', cramo: 18,
  tomador, sameInsured: true, selectedPlan: { cplan: 'P1', name: 'Plan 1' },
  vehicle: { placa: 'AB123CD' }, quote: { mprimaext: 100 },
  answers: { byInsured: { 'V-12345678': answers } }, ...extra,
});

test('verde: emit, no crea solicitud en mesa y guarda respuestas', async () => {
  const { app, calls } = montar();
  const r = await post(app, base({ fuma: false, otra: false, terminos: true }));
  assert.equal(r.status, 201);
  assert.equal(r.json.verdict, 'emit');
  assert.equal(calls.create.length, 0);
  assert.equal(calls.upsert.length, 1);
  assert.equal(calls.resolve[0].opts.soloProducto, true);
  assert.equal(calls.resolve[0].opts.cproducto, '60');
});

test('amarillo: crea solicitud en mesa con producto real y avisa a revisores', async () => {
  const { app, calls } = montar();
  const r = await post(app, base({ fuma: true, otra: false, terminos: true }));
  assert.equal(r.status, 201);
  assert.equal(r.json.verdict, 'referred');
  assert.equal(calls.create.length, 1);
  const p = calls.create[0];
  assert.equal(p.notifyReviewers, true);
  assert.equal(p.autoApprove, undefined);
  assert.equal(p.snapshot.product, 'rcv');
  assert.deepEqual(p.snapshot.vehicle, { placa: 'AB123CD' });
  assert.equal(p.cramo, 18);
  assert.equal(p.scoreTotal, 30);
  assert.equal(r.json.submission.id, 'sub-1');
  assert.doesNotMatch(JSON.stringify(r.json), /prima|recargo/i);
});

test('rojo por puntaje: también va a mesa (como personas)', async () => {
  const { app, calls } = montar();
  const r = await post(app, base({ fuma: true, otra: true, terminos: true }, { flujo: 'patrimoniales', cramo: undefined }));
  assert.equal(r.status, 201);
  assert.equal(r.json.verdict, 'reject');
  assert.equal(calls.create[0].snapshot.product, 'patrimoniales');
  assert.equal(calls.create[0].cramo, 28);
});

test('pregunta de bloqueo: 422 HEALTH_BLOCKED y nada en mesa', async () => {
  const { app, calls } = montar();
  const r = await post(app, base({ fuma: false, otra: false, terminos: false }));
  assert.equal(r.status, 422);
  assert.equal(r.json.code, 'HEALTH_BLOCKED');
  assert.equal(calls.create.length, 0);
});

test('producto no configurado (sin preguntas): sin cuestionario, no crea nada', async () => {
  const { app, calls } = montar({ questions: [] });
  const r = await post(app, base({}));
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { success: true, verdict: 'emit', sinCuestionario: true });
  assert.equal(calls.create.length, 0);
  assert.equal(calls.upsert.length, 0);
});

test('cproducto no numérico: sin cuestionario y ni siquiera consulta preguntas', async () => {
  const { app, calls } = montar();
  const r = await post(app, base({}, { cproducto: 'EMB' }));
  assert.equal(r.json.sinCuestionario, true);
  assert.equal(calls.resolve.length, 0);
});

test('solicitud previa en la sesión: 409 y no se crea otra', async () => {
  const { app, calls } = montar();
  const r = await post(app, base({ fuma: true }, { priorSubmission: { id: 'x', sessionId: 'S1', verdict: 'referred' } }));
  assert.equal(r.status, 409);
  assert.equal(calls.create.length, 0);
});

test('validaciones: flujo inválido y faltantes', async () => {
  const { app } = montar();
  assert.equal((await post(app, base({}, { flujo: 'personas' }))).status, 400);
  assert.equal((await post(app, base({}, { sessionId: '' }))).json.code, 'MISSING_FIELDS');
  assert.equal((await post(app, base({}, { answers: {} }))).json.code, 'MISSING_ANSWERS');
});

test('asegurado distinto del tomador: se evalúa el peor de los dos', async () => {
  const { app, calls } = montar();
  const aseg = { tipoDoc: 'V', identificacion: '999', nombre: 'Luis' };
  const r = await post(app, base({ fuma: false, otra: false, terminos: true }, {
    sameInsured: false, asegurado: aseg,
    answers: { byInsured: {
      'V-12345678': { fuma: false, otra: false, terminos: true },
      'V-999': { fuma: true, otra: false, terminos: true },
    } },
  }));
  assert.equal(r.json.verdict, 'referred');
  assert.equal(r.json.scoring.perInsured.length, 2);
  assert.equal(calls.create.length, 1);
});

test('error de Nexus en amarillo: se informa el error (no se avanza)', async () => {
  const { app } = montar({ deps: { createFuneralSubmission: async () => { const e = new Error('Nexus caído'); e.code = 'NEXUS_DOWN'; throw e; } } });
  const r = await post(app, base({ fuma: true, terminos: true }));
  assert.equal(r.status, 500);
  assert.equal(r.json.success, false);
});

test('recargo: bandera apagada por defecto y cálculo sin descuentos', async () => {
  assert.equal(recargoHabilitado({}), false);
  assert.equal(recargoHabilitado({ SCORING_RECARGO_NO_PERSONAS: 'true' }), true);
  const ins = armarInsureds([tomador], { 'V-12345678': { fuma: true, otra: true, terminos: true } });
  assert.equal(recargoPctDeRespuestas(PREGUNTAS, ins), 7.5);
  assert.equal(recargoPctDeRespuestas(PREGUNTAS, ins, { entero: true }), 8);
  const state = {
    tomador, sameInsured: true,
    rcv: { cuestionario: { completado: true, cproducto: '60', cplan: 'P1', healthAnswersByInsured: { 'V-12345678': { fuma: true } } } },
  };
  const resolve = async () => ({ questions: PREGUNTAS });
  assert.equal(await recargoPctDelEstado(state, { env: {}, resolveQuestionsForPlan: resolve }), 0);
  assert.equal(await recargoPctDelEstado(state, { env: { SCORING_RECARGO_NO_PERSONAS: 'true' }, resolveQuestionsForPlan: resolve }), 5);
  assert.equal(await recargoPctDelEstado({ tomador }, { env: { SCORING_RECARGO_NO_PERSONAS: 'true' }, resolveQuestionsForPlan: resolve }), 0);
});

test('rangos del panel desactivados: todo cuestionario respondido va a mesa (igual que personas)', async () => {
  const { app, calls } = montar({ rules: { rangesEnabled: false } });
  const r = await post(app, base({ fuma: false, otra: false, terminos: true }));
  assert.equal(r.json.verdict, 'referred');
  assert.equal(calls.create.length, 1);
});

test('reintento de la misma sesión+plan no crea una segunda solicitud en Nexus', async () => {
  const { app, calls } = montar({ rules: { rangesEnabled: false } });
  const body = base({ fuma: false, otra: false, terminos: true });
  const a = await post(app, body);
  const b = await post(app, body);
  assert.equal(a.json.verdict, b.json.verdict);
  assert.equal(calls.create.length, 1);
});
