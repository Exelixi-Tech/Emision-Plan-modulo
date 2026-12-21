/**
 * Pruebas unitarias / de integración del flujo de `ProveedorPlansApp` (Combinado Familiar 51):
 *   1. Semáforo verde (avanza a Pagos con directPay y proveedor).
 *   2. Semáforo amarillo (submitFuneralPolicyReview → mesa técnica + bloqueo en sesión).
 *   3. Semáforo rojo (bloqueo en sesión y disparo de personasBlockedToast ante rechazo).
 *   4. Flujo directo sin preguntas configuradas (questions: []).
 *   5. Fallo en la carga inicial de preguntas (aviso explícito + fallback seguro de prima).
 *
 * Correr con: node --test frontend/src/apps/ProveedorPlansApp.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  executeProveedorHealthConfirm,
  loadInitialProveedorQuestions,
  QUESTIONS_LOAD_ERROR_MESSAGE,
  resolveProveedorContinue,
  shouldHideProveedorPrice,
  type HealthConfirmDeps,
  type HealthConfirmInput,
  type SubmissionLockRecord,
} from './proveedorPlansFlow.ts';
import type { HealthQuestion, SubmitFuneralReviewPayload } from '../lib/api';
import type { FuneralData, Plan, ProveedorItem } from '../types';

const SAMPLE_PLAN: Plan = {
  cplan: 'COMBF1',
  name: '10.000 Combinado Familiar Individual',
  price: '$120/año',
  priceNum: 120,
  tag: 'Plan con Proveedor',
  desc: 'Cobertura integral',
  benefits: [],
  sumaAsegurada: 10000,
  cramo: 51,
};

const SAMPLE_PROVEEDOR: ProveedorItem = {
  cci_rif: 309549570,
  xproveedor: 'CENTRO MEDICO INTEGRA',
  cclave_num: 1,
  itiposerv: 'MED',
  cplan: 'COMBF1',
  cramo: 51,
};

const SAMPLE_QUESTIONS: HealthQuestion[] = [
  {
    id: 'fuma',
    label: '¿Usted fuma o consume bebidas alcohólicas con frecuencia?',
    type: 'boolean',
    required: true,
  },
];

const SAMPLE_FUNERAL: FuneralData = {
  frecuencia: 'M',
  aceptaTerminos: true,
  asegurados: [
    {
      parentesco: 'T',
      tipoDoc: 'V',
      identificacion: '12345678',
      nombre: 'LUIS ALFREDO',
      apellido: 'REYES MARTINEZ',
      fechaNac: '1985-04-10',
      sexo: 'M',
    },
  ],
  beneficiarios: [],
};

function makeHealthConfirmInput(
  overrides: Partial<HealthConfirmInput> = {},
): HealthConfirmInput {
  return {
    sessionId: 'sid-test-51',
    selectedPlan: SAMPLE_PLAN,
    selectedProveedor: SAMPLE_PROVEEDOR,
    cproveedor: '309549570',
    cramo: 51,
    cproducto: '51',
    tomador: { tipoDoc: 'V', identificacion: '12345678', email: 'cliente@test.com' },
    asegurado: { tipoDoc: 'V', identificacion: '12345678' },
    sameInsured: true,
    hasBeneficiary: false,
    funeral: SAMPLE_FUNERAL,
    quote: { mprima: 120, mprimaext: 120, ptasa: 1 },
    quoteState: 'ready',
    documents: {},
    metadataCanal: { cproducto: '51', cramo: 51 },
    priorSubmission: null,
    questions: SAMPLE_QUESTIONS,
    byInsured: { 'V-12345678': { fuma: false } },
    canAdvance: true,
    proveedorAdvancePatch: (plan) => ({
      cproveedor: '309549570',
      selectedProveedor: SAMPLE_PROVEEDOR,
      selectedPlan: plan,
    }),
    ...overrides,
  };
}

function makeRecorderDeps(
  overrides: Partial<HealthConfirmDeps> = {},
) {
  const calls = {
    savedAnswers: [] as unknown[],
    reviewPayloads: [] as SubmitFuneralReviewPayload[],
    appliedHealth: [] as unknown[],
    appliedQuotes: [] as unknown[],
    modalClosed: 0,
    submissionMetaIds: [] as string[],
    directAdvances: [] as Record<string, unknown>[],
    pendingSubmissions: [] as unknown[],
    locks: [] as SubmissionLockRecord[],
    toasts: [] as Array<{ title: string; message: string }>,
    blockedErrors: [] as unknown[],
  };

  const deps: HealthConfirmDeps = {
    saveHealthAnswers: async (p) => { calls.savedAnswers.push(p); },
    submitPolicyReview: async (p) => {
      calls.reviewPayloads.push(p);
      return {
        submission: { id: 'sub-1', scoreTotal: 0 },
        scoring: { total: 0, verdict: 'emit', verdictMessage: 'Aprobado' },
        directPay: true,
        checkoutPatch: { funeralSubmissionId: 'sub-1', pagoObligatorio: true },
      };
    },
    onApplyFuneralHealth: (h) => { calls.appliedHealth.push(h); },
    onApplyAdjustedQuote: (q) => { calls.appliedQuotes.push(q); },
    onCloseModal: () => { calls.modalClosed += 1; },
    onSetSubmissionMeta: (id) => { calls.submissionMetaIds.push(id); },
    onDirectAdvance: async (patch) => { calls.directAdvances.push(patch); },
    onSetPendingSubmission: (p) => { calls.pendingSubmissions.push(p); },
    onLockSession: async (lock) => { calls.locks.push(lock); },
    onToastSuccess: (title, message) => { calls.toasts.push({ title, message }); },
    onBlockedError: (err) => { calls.blockedErrors.push(err); },
    ...overrides,
  };

  return { deps, calls };
}

test('1. Semáforo VERDE: aprueba y avanza directo a Pagos con proveedor y checkoutPatch', async () => {
  const { deps, calls } = makeRecorderDeps({
    submitPolicyReview: async (payload) => {
      calls.reviewPayloads.push(payload);
      return {
        submission: { id: 'sub-green-1', scoreTotal: 10 },
        scoring: { total: 10, verdict: 'emit', verdictMessage: 'Aprobación automática' },
        quote: { mprima: 132, mprimaext: 132, ptasa: 1 },
        premiumAdjust: {
          base: { mprima: 120, mprimaext: 120 },
          quote: { mprima: 132, mprimaext: 132, ptasa: 1 },
          porAsegurado: [],
        },
        directPay: true,
        checkoutPatch: { funeralSubmissionId: 'sub-green-1', directPay: true },
      };
    },
  });

  const res = await executeProveedorHealthConfirm(makeHealthConfirmInput(), deps);

  assert.equal(res.outcome, 'direct_pay');
  assert.equal(calls.savedAnswers.length, 1);
  assert.equal(calls.reviewPayloads.length, 1);
  assert.equal(calls.reviewPayloads[0].cproveedor, '309549570');
  assert.equal(calls.appliedQuotes.length, 1);
  assert.equal(calls.modalClosed, 1);
  assert.deepEqual(calls.submissionMetaIds, ['sub-green-1']);
  assert.equal(calls.directAdvances.length, 1);
  assert.equal(calls.directAdvances[0].cproveedor, '309549570');
  assert.equal(calls.directAdvances[0].funeralSubmissionId, 'sub-green-1');
  assert.equal(calls.locks.length, 0, 'verde no debe bloquear la sesión');
  assert.equal(calls.blockedErrors.length, 0);
});

test('2. Semáforo AMARILLO: envía a mesa técnica (submitFuneralPolicyReview) y bloquea reintento en sesión', async () => {
  const { deps, calls } = makeRecorderDeps({
    submitPolicyReview: async (payload) => {
      calls.reviewPayloads.push(payload);
      return {
        submission: { id: 'sub-yellow-2', scoreTotal: 45 },
        scoring: {
          total: 45,
          verdict: 'review',
          verdictMessage: 'Tu solicitud requiere revisión de mesa técnica.',
        },
        directPay: false,
      };
    },
  });

  const res = await executeProveedorHealthConfirm(makeHealthConfirmInput(), deps);

  assert.equal(res.outcome, 'pending_review');
  if (res.outcome === 'pending_review') {
    assert.equal(res.verdict, 'review');
    assert.equal(res.locked, true);
  }
  assert.equal(calls.reviewPayloads.length, 1);
  const sentPlan = calls.reviewPayloads[0].selectedPlan as Plan & { proveedor?: ProveedorItem };
  assert.equal(sentPlan.proveedor?.cci_rif, 309549570);
  assert.equal(calls.directAdvances.length, 0);
  assert.equal(calls.pendingSubmissions.length, 1);
  assert.equal(calls.locks.length, 1);
  assert.equal(calls.locks[0].id, 'sub-yellow-2');
  assert.equal(calls.locks[0].verdict, 'review');
  assert.equal(calls.toasts[0]?.title, 'Solicitud enviada');
});

test('3a. Semáforo ROJO (rango alto en mesa): bloquea la sesión e impide avanzar a Pagos', async () => {
  const { deps, calls } = makeRecorderDeps({
    submitPolicyReview: async (payload) => {
      calls.reviewPayloads.push(payload);
      return {
        submission: { id: 'sub-red-3', scoreTotal: 95 },
        scoring: {
          total: 95,
          verdict: 'reject',
          verdictMessage: 'Riesgo alto: requiere evaluación técnica.',
        },
        directPay: false,
      };
    },
  });

  const res = await executeProveedorHealthConfirm(makeHealthConfirmInput(), deps);

  assert.equal(res.outcome, 'pending_review');
  if (res.outcome === 'pending_review') {
    assert.equal(res.verdict, 'reject');
    assert.equal(res.locked, true);
  }
  assert.equal(calls.directAdvances.length, 0);
  assert.equal(calls.locks.length, 1);
  assert.equal(calls.locks[0].verdict, 'reject');
  assert.equal(calls.locks[0].sessionId, 'sid-test-51');
});

test('3b. Semáforo ROJO (rechazo forzado HEALTH_BLOCKED): dispara personasBlockedToast y no avanza', async () => {
  const healthBlockedErr = Object.assign(
    new Error('La solicitud no cumple los criterios del cuestionario de salud.'),
    { code: 'HEALTH_BLOCKED', httpStatus: 422 },
  );
  const { deps, calls } = makeRecorderDeps({
    submitPolicyReview: async () => {
      throw healthBlockedErr;
    },
  });

  const res = await executeProveedorHealthConfirm(makeHealthConfirmInput(), deps);

  assert.equal(res.outcome, 'blocked_error');
  assert.equal(calls.blockedErrors.length, 1);
  assert.equal(calls.blockedErrors[0], healthBlockedErr);
  assert.equal(calls.directAdvances.length, 0);
  assert.equal(calls.pendingSubmissions.length, 0);
  assert.equal(calls.modalClosed, 0);
});

test('4. Flujo directPay sin preguntas configuradas (questions: []): muestra prima y avanza sin abrir modal', async () => {
  const initial = await loadInitialProveedorQuestions({
    cplan: 'COMBF1',
    cramo: 51,
    cproducto: '51',
    fetchQuestions: async () => [],
  });
  assert.equal(initial.status, 'ready');
  assert.deepEqual(initial.questions, []);
  assert.equal(
    shouldHideProveedorPrice({
      hasSelectedPlan: true,
      questionsStatus: initial.status,
      questionsCount: initial.questions.length,
    }),
    false,
    'sin preguntas la prima debe mostrarse normalmente',
  );

  let appliedPatch: Record<string, unknown> | null = null;
  let receivedAuthorizedProv: ProveedorItem | undefined;
  let openedModal = false;
  let errored = false;
  let serverValidated = false;

  const cont = await resolveProveedorContinue({
    cplan: 'COMBF1',
    cramo: 51,
    cproducto: '51',
    questionsKnown: true,
    cachedQuestions: initial.questions,
    fetchQuestions: async () => {
      throw new Error('no debe volver a consultar si ya está en caché');
    },
    validateBeforeAdvance: async () => {
      serverValidated = true;
      return { authorizedProveedor: SAMPLE_PROVEEDOR };
    },
    onResolvedNoQuestions: async (patch, validationResult) => {
      appliedPatch = patch as Record<string, unknown>;
      receivedAuthorizedProv = validationResult?.authorizedProveedor;
    },
    onOpenHealthModal: () => { openedModal = true; },
    onQuestionsError: () => { errored = true; },
  });

  assert.equal(cont.action, 'direct_advance');
  assert.equal(serverValidated, true, 'debe revalidar en el servidor antes de avanzar sin cuestionario');
  assert.equal(receivedAuthorizedProv?.xproveedor, 'CENTRO MEDICO INTEGRA');
  assert.equal(openedModal, false);
  assert.equal(errored, false);
  assert.equal((appliedPatch as { healthQuestionnaireDone?: boolean } | null)?.healthQuestionnaireDone, true);
});

test('4b. Flujo sin preguntas rechazado por servidor (plan/proveedor manipulado): muestra alerta y NO avanza', async () => {
  const invalidProvErr = Object.assign(
    new Error('El proveedor "999999999" no está habilitado para el plan "COMBF1" (ramo 51).'),
    { code: 'INVALID_COMBINADO_PROVEEDOR', httpStatus: 400 },
  );
  let advanced = false;
  let capturedErr: unknown = null;

  const res = await resolveProveedorContinue({
    cplan: 'COMBF1',
    cramo: 51,
    cproducto: '51',
    questionsKnown: true,
    cachedQuestions: [],
    fetchQuestions: async () => [],
    validateBeforeAdvance: async () => {
      throw invalidProvErr;
    },
    onResolvedNoQuestions: async () => {
      advanced = true;
    },
    onOpenHealthModal: () => {
      throw new Error('no debe abrir modal cuando no hay preguntas');
    },
    onQuestionsError: () => {
      throw new Error('debe delegar al manejador de validación');
    },
    onValidationError: (err) => {
      capturedErr = err;
    },
  });

  assert.equal(res.action, 'validation_error');
  assert.equal(advanced, false, 'NO debe avanzar a Pagos si el servidor rechaza plan/proveedor');
  assert.equal(capturedErr, invalidProvErr);
});

test('5. Fallo en carga inicial de preguntas: muestra error explícito, no oculta la prima en silencio y permite reintento', async () => {
  // 5a. Error de red
  const netFail = await loadInitialProveedorQuestions({
    cplan: 'COMBF1',
    cramo: 51,
    cproducto: '51',
    fetchQuestions: async () => { throw new Error('Network Error'); },
  });
  assert.equal(netFail.status, 'error');
  assert.equal(netFail.questionsPlan, '');
  assert.equal(netFail.errorMessage, QUESTIONS_LOAD_ERROR_MESSAGE);
  assert.equal(
    shouldHideProveedorPrice({
      hasSelectedPlan: true,
      questionsStatus: netFail.status,
      questionsCount: netFail.questions.length,
    }),
    false,
    'en estado error NO debe ocultar la prima en silencio',
  );

  // 5b. Respuesta inválida (no array)
  const invalidFail = await loadInitialProveedorQuestions({
    cplan: 'COMBF1',
    cramo: 51,
    cproducto: '51',
    fetchQuestions: async () => ({ unexpected: true }),
  });
  assert.equal(invalidFail.status, 'error');
  assert.equal(invalidFail.errorMessage, QUESTIONS_LOAD_ERROR_MESSAGE);

  // 5c. Al pulsar Continuar tras fallo, si sigue fallando notifica error y NO avanza sin validar
  let errorMsg = '';
  const retryFail = await resolveProveedorContinue({
    cplan: 'COMBF1',
    cramo: 51,
    cproducto: '51',
    questionsKnown: false,
    cachedQuestions: [],
    fetchQuestions: async () => { throw new Error('503'); },
    onResolvedNoQuestions: async () => {
      throw new Error('no debe avanzar sin validar preguntas');
    },
    onOpenHealthModal: () => {
      throw new Error('no debe abrir modal sin preguntas válidas');
    },
    onQuestionsError: (msg) => { errorMsg = msg; },
  });
  assert.equal(retryFail.action, 'error');
  assert.ok(errorMsg.length > 0);

  // 5d. Si el reintento devuelve preguntas, abre el modal y oculta la prima correctamente
  let openedQuestions: HealthQuestion[] = [];
  const retryOk = await resolveProveedorContinue({
    cplan: 'COMBF1',
    cramo: 51,
    cproducto: '51',
    questionsKnown: false,
    cachedQuestions: [],
    fetchQuestions: async () => SAMPLE_QUESTIONS,
    onResolvedNoQuestions: async () => {},
    onOpenHealthModal: (qs) => { openedQuestions = qs; },
    onQuestionsError: () => { throw new Error('no debe fallar'); },
  });
  assert.equal(retryOk.action, 'open_modal');
  assert.equal(openedQuestions.length, 1);
  assert.equal(
    shouldHideProveedorPrice({
      hasSelectedPlan: true,
      questionsStatus: 'ready',
      questionsCount: openedQuestions.length,
    }),
    true,
  );
});

test('BF: la mesa técnica manda beneficiario_final del tomador J si existe', async () => {
  const { deps, calls } = makeRecorderDeps({
    submitPolicyReview: async (payload) => {
      calls.reviewPayloads.push(payload);
      return {
        submission: { id: 'sub-bf', scoreTotal: 10 },
        scoring: { total: 10, verdict: 'emit', verdictMessage: 'ok' },
        quote: { mprima: 132, mprimaext: 132, ptasa: 1 },
        directPay: true,
        checkoutPatch: { funeralSubmissionId: 'sub-bf', directPay: true },
      };
    },
  });
  await executeProveedorHealthConfirm(
    makeHealthConfirmInput({ beneficiarioFinal: { cid: 'V-1', nombre: 'X' } }),
    deps,
  );
  assert.deepEqual(calls.reviewPayloads[0].beneficiario_final, { cid: 'V-1', nombre: 'X' });
});

test('BF: sin beneficiario_final el payload no trae la clave (igual que hoy)', async () => {
  const { deps, calls } = makeRecorderDeps({
    submitPolicyReview: async (payload) => {
      calls.reviewPayloads.push(payload);
      return {
        submission: { id: 'sub-nobf', scoreTotal: 10 },
        scoring: { total: 10, verdict: 'emit', verdictMessage: 'ok' },
        quote: { mprima: 132, mprimaext: 132, ptasa: 1 },
        directPay: true,
        checkoutPatch: { funeralSubmissionId: 'sub-nobf', directPay: true },
      };
    },
  });
  await executeProveedorHealthConfirm(makeHealthConfirmInput({ beneficiarioFinal: null }), deps);
  assert.equal('beneficiario_final' in calls.reviewPayloads[0], false);
});
