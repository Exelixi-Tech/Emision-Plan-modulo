/**
 * Lógica de orquestación del flujo de Plan Proveedor / Combinado Familiar (producto 51).
 *
 * Separada de `ProveedorPlansApp.tsx` sin dependencias de DOM/JSX para poder probarla
 * directamente con `node --test` cubriendo todos los veredictos del semáforo, directPay
 * y manejo de fallos al cargar preguntas.
 */
import type {
  HealthQuestion,
  PolicyQuote,
  PremiumAdjust,
  SubmitFuneralReviewPayload,
} from '../lib/api';
import type { FuneralData, Plan, ProveedorItem } from '../types';
import {
  mapHealthToFuneral,
  planConProveedor,
  proveedorHealthPatch,
} from '../lib/personas-health.ts';

export type QuestionsLoadStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface QuestionsLoadResult {
  status: 'ready' | 'error';
  questions: HealthQuestion[];
  questionsPlan: string;
  errorMessage: string | null;
}

export const QUESTIONS_LOAD_ERROR_MESSAGE =
  'No pudimos verificar si este plan requiere cuestionario de salud. Mostramos la prima referencial; puedes reintentar ahora o al confirmar.';

/**
 * Decide si la prima debe ocultarse en `ProveedorStep`:
 * - `loading`: oculta brevemente mientras llega la respuesta.
 * - `ready` con preguntas (> 0): oculta la prima ("Verás el monto al pagar.").
 * - `ready` sin preguntas (0): muestra la prima.
 * - `error` o `idle`: fallback seguro -> NO oculta la prima en silencio (se muestra junto al aviso de error).
 */
export function shouldHideProveedorPrice(opts: {
  hasSelectedPlan: boolean;
  questionsStatus: QuestionsLoadStatus;
  questionsCount: number;
}): boolean {
  if (!opts.hasSelectedPlan) return false;
  if (opts.questionsStatus === 'error' || opts.questionsStatus === 'idle') return false;
  if (opts.questionsStatus === 'loading') return true;
  return opts.questionsCount > 0;
}

/**
 * Carga inicial de preguntas de salud con validación de respuesta y manejo explícito de errores.
 */
export async function loadInitialProveedorQuestions(params: {
  cplan: string;
  cramo: number;
  cproducto: string;
  fetchQuestions: (cplan: string, cramo: number, cproducto: string) => Promise<unknown>;
}): Promise<QuestionsLoadResult> {
  try {
    const raw = await params.fetchQuestions(params.cplan, params.cramo, params.cproducto);
    if (!Array.isArray(raw)) {
      throw new Error('Respuesta inválida al consultar el cuestionario de salud.');
    }
    return {
      status: 'ready',
      questions: raw as HealthQuestion[],
      questionsPlan: params.cplan,
      errorMessage: null,
    };
  } catch {
    return {
      status: 'error',
      questions: [],
      questionsPlan: '',
      errorMessage: QUESTIONS_LOAD_ERROR_MESSAGE,
    };
  }
}

export interface ContinueDecisionDeps {
  cplan: string;
  cramo: number;
  cproducto: string;
  questionsKnown: boolean;
  cachedQuestions: HealthQuestion[];
  fetchQuestions: (cplan: string, cramo: number, cproducto: string) => Promise<unknown>;
  /**
   * Revalidación del lado del servidor (`POST /personas/validacion`) obligatoria en el flujo
   * sin cuestionario (`questions: []`) antes de pasar a Pagos. Garantiza que plan y proveedor
   * pertenecen legítimamente al producto/ramo 51.
   */
  validateBeforeAdvance?: () => Promise<{ authorizedProveedor?: ProveedorItem } | void>;
  onResolvedNoQuestions: (
    patch: Partial<FuneralData>,
    validationResult?: { authorizedProveedor?: ProveedorItem },
  ) => Promise<void>;
  onOpenHealthModal: (questions: HealthQuestion[]) => void;
  onQuestionsError: (message: string) => void;
  onValidationError?: (err: unknown) => void;
}

export type ContinueDecisionResult =
  | { action: 'direct_advance' }
  | { action: 'open_modal'; questions: HealthQuestion[] }
  | { action: 'error' }
  | { action: 'validation_error' };

/**
 * Paso de continuación tras validar plan, proveedor, cotización y términos:
 * - Si no hay preguntas (`[]`), marca el cuestionario resuelto y avanza directo a Pagos (`directPay` / bridge).
 * - Si hay preguntas, abre el modal del cuestionario.
 * - Si falla la carga, notifica error explícito y no avanza sin validar.
 */
export async function resolveProveedorContinue(
  deps: ContinueDecisionDeps,
): Promise<ContinueDecisionResult> {
  let qs: HealthQuestion[];
  if (deps.questionsKnown) {
    qs = deps.cachedQuestions;
  } else {
    try {
      const raw = await deps.fetchQuestions(deps.cplan, deps.cramo, deps.cproducto);
      if (!Array.isArray(raw)) {
        throw new Error('Respuesta inválida al consultar el cuestionario de salud.');
      }
      qs = raw as HealthQuestion[];
    } catch {
      deps.onQuestionsError('No pudimos obtener el cuestionario de salud. Intenta de nuevo.');
      return { action: 'error' };
    }
  }

  if (qs.length === 0) {
    let validationResult: { authorizedProveedor?: ProveedorItem } | undefined;
    if (deps.validateBeforeAdvance) {
      try {
        const res = await deps.validateBeforeAdvance();
        if (res && typeof res === 'object') validationResult = res;
      } catch (err: unknown) {
        if (deps.onValidationError) {
          deps.onValidationError(err);
        } else {
          deps.onQuestionsError(
            err instanceof Error
              ? err.message
              : 'No se pudo validar el plan y el proveedor en el servidor.',
          );
        }
        return { action: 'validation_error' };
      }
    }
    await deps.onResolvedNoQuestions(proveedorHealthPatch(false), validationResult);
    return { action: 'direct_advance' };
  }

  deps.onOpenHealthModal(qs);
  return { action: 'open_modal', questions: qs };
}

export interface SubmissionLockRecord {
  id: string;
  sessionId: string;
  cplan: string;
  verdict: string;
  scoreTotal: number;
  message?: string;
  createdAt: string;
}

export interface PendingSubmissionView {
  id: string;
  scoreTotal: number;
  verdict?: string;
  message?: string;
}

export interface HealthConfirmInput {
  sessionId: string;
  selectedPlan: Plan;
  selectedProveedor: ProveedorItem | null | undefined;
  cproveedor: string | number | undefined;
  cramo: number;
  cproducto: string;
  tomador: Record<string, unknown>;
  asegurado: Record<string, unknown>;
  sameInsured: boolean;
  hasBeneficiary: boolean;
  beneficiario?: Record<string, unknown>;
  funeral: FuneralData;
  quote: PolicyQuote | null;
  quoteState: string;
  documents: Record<string, unknown>;
  metadataCanal?: Record<string, unknown> | null;
  priorSubmission?: { id: string; sessionId: string; verdict: string } | null;
  questions: HealthQuestion[];
  byInsured: Record<string, Record<string, unknown>>;
  canAdvance: boolean;
  proveedorAdvancePatch: (plan: Plan) => Record<string, unknown>;
  /** Enlace de pago diferido: con veredicto verde se genera el enlace en vez de avanzar a Pagos. */
  paymentLinkMode?: boolean;
  /** Beneficiario final del tomador J (raíz del wizard); mesa técnica lo necesita en el snapshot. */
  beneficiarioFinal?: Record<string, unknown>;
}

export interface HealthConfirmReviewResponse {
  submission: { id: string; scoreTotal: number };
  scoring: { total?: number; verdict?: string; verdictMessage?: string };
  quote?: PolicyQuote | null;
  premiumAdjust?: PremiumAdjust | null;
  directPay?: boolean;
  checkoutPatch?: Record<string, unknown>;
}

export interface HealthConfirmDeps {
  saveHealthAnswers: (payload: {
    sessionId: string;
    cplan: string;
    cramo: number;
    cproducto: string;
    tomadorRif: string;
    planName: string;
    answers: { byInsured: Record<string, Record<string, unknown>> };
  }) => Promise<unknown>;
  submitPolicyReview: (payload: SubmitFuneralReviewPayload) => Promise<HealthConfirmReviewResponse>;
  onApplyFuneralHealth: (health: ReturnType<typeof mapHealthToFuneral>) => void;
  onApplyAdjustedQuote: (quote: PolicyQuote) => void;
  onCloseModal: () => void;
  onSetSubmissionMeta: (submissionId: string) => void;
  onDirectAdvance: (patch: Record<string, unknown>) => Promise<void>;
  onPaymentLink?: (ctx: {
    plan: Plan;
    health: ReturnType<typeof mapHealthToFuneral>;
    submissionId: string;
    sessionId: string;
    funeral: FuneralData;
  }) => Promise<void>;
  onSetPendingSubmission: (pending: PendingSubmissionView) => void;
  onLockSession: (lock: SubmissionLockRecord) => Promise<void>;
  onToastSuccess: (title: string, message: string) => void;
  onBlockedError: (err: unknown) => void;
}

export type HealthConfirmOutcome =
  | { outcome: 'direct_pay'; submissionId: string }
  | { outcome: 'payment_link'; submissionId: string }
  | { outcome: 'pending_review'; submissionId: string; verdict?: string; locked: boolean }
  | { outcome: 'blocked_error' };

/**
 * Ejecuta el envío de respuestas de salud, scoring y transición según veredicto:
 * - Verde (`directPay && checkoutPatch && canAdvance`): avanza a Pagos en la misma sesión.
 * - Amarillo / Rojo (`verdict !== 'emit'`): muestra estado pendiente y bloquea la sesión.
 * - Error / rechazo forzado (`HEALTH_BLOCKED`, duplicado, etc.): dispara `onBlockedError` (`toastPersonasBlocked`).
 */
export async function executeProveedorHealthConfirm(
  input: HealthConfirmInput,
  deps: HealthConfirmDeps,
): Promise<HealthConfirmOutcome> {
  try {
    const packed = { byInsured: input.byInsured };
    const plan = planConProveedor(input.selectedPlan, input.selectedProveedor, input.cproducto);
    const health = mapHealthToFuneral(input.byInsured, input.questions);

    await deps.saveHealthAnswers({
      sessionId: input.sessionId,
      cplan: input.selectedPlan.cplan,
      cramo: input.cramo,
      cproducto: input.cproducto,
      tomadorRif: `${String(input.tomador.tipoDoc ?? 'V')}-${String(input.tomador.identificacion ?? '')}`,
      planName: input.selectedPlan.name,
      answers: packed,
    });

    const { submission, scoring, quote: quoteAjustada, premiumAdjust, directPay, checkoutPatch } =
      await deps.submitPolicyReview({
        sessionId: input.sessionId,
        cplan: input.selectedPlan.cplan,
        cramo: input.cramo,
        cproducto: input.cproducto,
        tomador: { ...input.tomador },
        asegurado: { ...input.asegurado },
        ...(input.beneficiarioFinal ? { beneficiario_final: input.beneficiarioFinal } : {}),
        sameInsured: input.sameInsured,
        hasBeneficiary: input.hasBeneficiary || (input.funeral.beneficiarios?.length ?? 0) > 0,
        beneficiario: input.hasBeneficiary
          ? (input.beneficiario ? { ...input.beneficiario } : undefined)
          : input.funeral.beneficiarios?.[0]
            ? { ...(input.funeral.beneficiarios[0] as unknown as Record<string, unknown>) }
            : undefined,
        funeral: { ...input.funeral, ...health } as unknown as Record<string, unknown>,
        selectedPlan: { ...plan } as unknown as Record<string, unknown>,
        quote: input.quote ? ({ ...input.quote } as unknown as Record<string, unknown>) : null,
        quoteState: input.quoteState,
        healthAnswers: packed,
        documents: { ...input.documents },
        metadataCanal: input.metadataCanal ?? undefined,
        cproveedor: input.cproveedor,
        directCheckout: input.canAdvance,
        priorSubmission: input.priorSubmission ?? null,
      });

    deps.onApplyFuneralHealth(health);
    if (premiumAdjust && quoteAjustada) {
      deps.onApplyAdjustedQuote(quoteAjustada);
    }
    deps.onCloseModal();

    const verdict = scoring?.verdict;
    const verdictMessage = scoring?.verdictMessage;

    if (
      input.paymentLinkMode &&
      deps.onPaymentLink &&
      (verdict === 'emit' || (directPay && checkoutPatch))
    ) {
      await deps.onPaymentLink({
        plan,
        health,
        submissionId: submission.id,
        sessionId: input.sessionId,
        funeral: input.funeral,
      });
      return { outcome: 'payment_link', submissionId: submission.id };
    }

    if (directPay && checkoutPatch && input.canAdvance) {
      deps.onSetSubmissionMeta(submission.id);
      deps.onToastSuccess('Solicitud aprobada', 'Continúa con el pago.');
      await deps.onDirectAdvance({
        ...input.proveedorAdvancePatch(plan),
        ...checkoutPatch,
      });
      return { outcome: 'direct_pay', submissionId: submission.id };
    }

    deps.onSetPendingSubmission({
      id: submission.id,
      scoreTotal: scoring.total ?? submission.scoreTotal,
      verdict,
      message: verdictMessage,
    });

    let locked = false;
    if (verdict && verdict !== 'emit') {
      locked = true;
      await deps.onLockSession({
        id: submission.id,
        sessionId: input.sessionId,
        cplan: input.selectedPlan.cplan,
        verdict,
        scoreTotal: scoring.total ?? submission.scoreTotal,
        message: verdictMessage,
        createdAt: new Date().toISOString(),
      });
    }

    deps.onToastSuccess(
      verdict === 'emit' ? 'Puedes continuar al pago' : 'Solicitud enviada',
      verdictMessage || 'Un técnico revisará tu caso.',
    );

    return { outcome: 'pending_review', submissionId: submission.id, verdict, locked };
  } catch (err: unknown) {
    deps.onBlockedError(err);
    return { outcome: 'blocked_error' };
  }
}
