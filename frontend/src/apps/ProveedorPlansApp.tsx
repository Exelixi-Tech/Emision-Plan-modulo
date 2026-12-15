import { useEffect, useRef, useState } from 'react';
import { ProveedorStep } from '../features/plans/ProveedorStep';
import { FuneralHealthModal } from '../features/plans/FuneralHealthModal';
import { FuneralSubmissionPending } from '../features/plans/FuneralSubmissionPending';
import { toastPersonasBlocked } from '../features/plans/personasBlockedToast';
import { useWizardStore } from '../store/wizardStore';
import { toast } from '../store/toastStore';
import { getProductConfig } from '../lib/product';
import {
  fetchFuneralHealthQuestions,
  saveFuneralHealthAnswers,
  submitFuneralPolicyReview,
  validateFuneralEmission,
  type HealthQuestion,
} from '../lib/api';
import {
  FREC_LABELS,
  getSessionId,
  insuredKey,
  insuredLabel,
  proveedorHealthPatch,
  proveedorQuestionnaireRequest,
} from '../lib/personas-health';
import {
  executeProveedorHealthConfirm,
  loadInitialProveedorQuestions,
  resolveProveedorContinue,
  shouldHideProveedorPrice,
  type QuestionsLoadStatus,
} from './proveedorPlansFlow';
import { EmissionPlanShell } from './EmissionPlanShell';
import { AlertTriangle, CheckCircle, RefreshCw, ShieldCheck } from 'lucide-react';
import { Button } from '../components/ui/Button';
import type { Plan, ProveedorItem } from '../types';
import { useDeferredPaymentLink } from '../hooks/useDeferredPaymentLink';

/**
 * Paso 4 — Plan con Proveedor de Servicio.
 * Vista autónoma sin requerir tokens de autenticación para pruebas y validación.
 *
 * Cuestionario de salud: si el producto (Combinado Familiar, 51) tiene preguntas en el panel,
 * se responden al confirmar y aplica el mismo semáforo que personas (verde → Pagos, amarillo/rojo
 * → mesa técnica). Sin preguntas, sigue directo a Pagos como siempre.
 */
export default function ProveedorPlansApp() {
  const {
    selectedPlan,
    cproveedor,
    xproveedor,
    funeral,
    tomador,
    asegurado,
    sameInsured,
    hasBeneficiary,
    beneficiario,
    documents,
    metadataCanal,
    setFuneral,
    setMetadataCanal,
    funeralSubmission,
    setFuneralSubmission,
  } = useWizardStore();
  const product = getProductConfig();
  const questionnaire = proveedorQuestionnaireRequest(metadataCanal, product);

  const [confirmed, setConfirmed] = useState(false);
  const continueModeRef = useRef<'normal' | 'payment_link'>('normal');
  const deferredLink = useDeferredPaymentLink('proveedor');
  const [healthModalOpen, setHealthModalOpen] = useState(false);
  const [healthQuestions, setHealthQuestions] = useState<HealthQuestion[]>([]);
  /** Plan al que corresponden `healthQuestions` ('' = sin consultar). */
  const [questionsPlan, setQuestionsPlan] = useState('');
  const [questionsStatus, setQuestionsStatus] = useState<QuestionsLoadStatus>('idle');
  const [questionsError, setQuestionsError] = useState<string | null>(null);
  const [questionsRetryTick, setQuestionsRetryTick] = useState(0);
  const [loadingQuestions, setLoadingQuestions] = useState(false);
  const [savingHealth, setSavingHealth] = useState(false);
  const [pendingSubmission, setPendingSubmission] = useState<{
    id: string;
    scoreTotal: number;
    verdict?: string;
    message?: string;
  } | null>(null);

  // Solicitud ya enviada a mesa técnica en esta sesión (igual que personas): se vuelve a mostrar
  // "en revisión" al recargar y no se puede responder de nuevo. Verde no bloquea.
  useEffect(() => {
    if (pendingSubmission) return;
    let lock = funeralSubmission;
    if (!lock) {
      try {
        const raw = sessionStorage.getItem(`emision_funeral_submission:${getSessionId()}`);
        if (raw) lock = JSON.parse(raw) as typeof funeralSubmission;
      } catch { /* ignore */ }
    }
    if (!lock || lock.verdict === 'emit') return;
    if (lock.sessionId !== getSessionId()) return;
    if (!funeralSubmission) setFuneralSubmission(lock);
    setPendingSubmission({
      id: lock.id,
      scoreTotal: lock.scoreTotal,
      verdict: lock.verdict,
      message: lock.message,
    });
    setHealthModalOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [funeralSubmission]);

  // ¿El producto tiene preguntas para este plan? Sin preguntas el cuestionario se da por resuelto
  // (comportamiento de siempre). Con preguntas queda pendiente hasta responderlas al confirmar.
  // Si la carga falla, se muestra un aviso explícito con opción de reintento y NO se oculta la prima en silencio.
  useEffect(() => {
    const cplan = selectedPlan?.cplan;
    if (!cplan) {
      setHealthQuestions([]);
      setQuestionsPlan('');
      setQuestionsStatus('idle');
      setQuestionsError(null);
      return;
    }
    let cancelled = false;
    setQuestionsStatus('loading');
    setQuestionsError(null);
    void loadInitialProveedorQuestions({
      cplan,
      cramo: questionnaire.cramo,
      cproducto: questionnaire.cproducto,
      fetchQuestions: fetchFuneralHealthQuestions,
    }).then((result) => {
      if (cancelled) return;
      setHealthQuestions(result.questions);
      setQuestionsPlan(result.questionsPlan);
      setQuestionsStatus(result.status);
      setQuestionsError(result.errorMessage);
      if (result.status === 'ready' && result.questions.length === 0) {
        setFuneral(proveedorHealthPatch(false));
      } else if (result.status === 'error' && result.errorMessage) {
        toast.warning('No se pudo verificar el cuestionario', result.errorMessage, 6000);
      }
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPlan?.cplan, questionnaire.cramo, questionnaire.cproducto, questionsRetryTick]);

  const questionsKnown =
    questionsStatus === 'ready' && Boolean(selectedPlan?.cplan) && questionsPlan === selectedPlan?.cplan;
  const hidePrice = shouldHideProveedorPrice({
    hasSelectedPlan: Boolean(selectedPlan),
    questionsStatus: questionsKnown ? 'ready' : questionsStatus,
    questionsCount: healthQuestions.length,
  });

  const healthInsureds = (funeral.asegurados || [])
    .filter((a) => String(a.identificacion || '').trim())
    .map((a, idx) => ({
      key: insuredKey(a, idx),
      label: insuredLabel(a, idx),
    }));

  /** Datos del proveedor para el siguiente módulo (Pagos los usa para registrarlo en adproveedor). */
  function proveedorAdvancePatch(plan: Plan, authorizedProveedor?: ProveedorItem) {
    const snap = useWizardStore.getState();
    const prov = authorizedProveedor ?? snap.selectedProveedor;
    return {
      cproveedor: String(prov?.cci_rif ?? snap.cproveedor),
      xproveedor: prov?.xproveedor ?? snap.xproveedor,
      cplan_proveedor: prov?.cplan ?? snap.cplan_proveedor,
      cramo_proveedor: prov?.cramo ?? snap.cramo_proveedor,
      cclave_num: prov?.cclave_num ?? snap.cclave_num,
      itiposerv: prov?.itiposerv ?? snap.itiposerv,
      selectedProveedor: prov,
      selectedPlan: plan,
    };
  }

  /** Sin cuestionario: tras revalidar plan y proveedor en el servidor, sigue a Pagos. */
  async function advanceSinCuestionario(authorizedProveedor?: ProveedorItem) {
    if (!selectedPlan) return;
    const providerLabel = authorizedProveedor?.xproveedor || xproveedor || 'Proveedor de servicio';
    toast.success(
      '¡Plan y Proveedor listos!',
      `Plan: ${selectedPlan.name} · Proveedor: ${providerLabel}`,
      6000,
    );

    if (typeof window !== 'undefined' && window.__bridgeAdvance) {
      await window.__bridgeAdvance(proveedorAdvancePatch(selectedPlan, authorizedProveedor));
    } else {
      setConfirmed(true);
    }
  }

  async function handleContinuar(mode: 'normal' | 'payment_link' = 'normal') {
    continueModeRef.current = mode;
    if (pendingSubmission || (funeralSubmission && funeralSubmission.verdict !== 'emit')) {
      toast.warning('Solicitud en revisión', 'Esta solicitud ya fue enviada a mesa técnica. Un técnico te contactará.');
      return;
    }

    if (!selectedPlan) {
      toast.warning('Plan requerido', 'Por favor selecciona un plan para continuar.');
      return;
    }

    if (!cproveedor) {
      toast.warning('Proveedor requerido', 'Por favor selecciona un proveedor de servicio.');
      return;
    }

    const snap = useWizardStore.getState();
    // Sin cotización lista (o de otro plan) no se avanza: Pagos cobraría una prima que no corresponde.
    const quoteMatchesPlan = String(snap.quoteVehicleSignature ?? '').includes(`:${selectedPlan.cplan}|`);
    if (snap.quoteState === 'loading') {
      toast.warning('Cotización en proceso', 'Por favor espera mientras calculamos la prima...', 3000);
      return;
    }
    if (snap.quoteState !== 'ready' || !snap.quote || !quoteMatchesPlan) {
      toast.warning(
        'Cotización no disponible',
        snap.quoteError?.trim() || 'No pudimos obtener la tarifa de este plan. Revisa los datos de los asegurados.',
        6000,
      );
      return;
    }

    if (!snap.funeral.aceptaTerminos) {
      toast.warning('Términos y condiciones', 'Debes aceptar los términos y condiciones para continuar.');
      return;
    }

    setLoadingQuestions(true);
    try {
      await resolveProveedorContinue({
        cplan: selectedPlan.cplan,
        cramo: questionnaire.cramo,
        cproducto: questionnaire.cproducto,
        questionsKnown,
        cachedQuestions: healthQuestions,
        fetchQuestions: async (cplan, cramo, cproducto) => {
          const qs = await fetchFuneralHealthQuestions(cplan, cramo, cproducto);
          if (Array.isArray(qs)) {
            setHealthQuestions(qs);
            setQuestionsPlan(cplan);
            setQuestionsStatus('ready');
            setQuestionsError(null);
          }
          return qs;
        },
        validateBeforeAdvance: async () => {
          const current = useWizardStore.getState();
          const validationRes = await validateFuneralEmission({
            state: {
              tomador: current.tomador,
              funeral: current.funeral,
              selectedPlan: {
                ...selectedPlan,
                cramo: questionnaire.cramo,
                cproducto: questionnaire.cproducto,
                ...(current.selectedProveedor ? { proveedor: current.selectedProveedor } : {}),
              },
              sameInsured: current.sameInsured,
              asegurado: current.asegurado,
              metadataCanal: current.metadataCanal,
              cproveedor: current.cproveedor,
              selectedProveedor: current.selectedProveedor,
            },
            plan: selectedPlan.cplan,
          });
          return { authorizedProveedor: validationRes.authorizedProveedor };
        },
        onResolvedNoQuestions: async (patch, validationResult) => {
          setFuneral(patch);
          if (continueModeRef.current === 'payment_link') {
            const cur = useWizardStore.getState();
            await deferredLink.emitAndCreateLink({
              plan: selectedPlan.cplan,
              frecuencia: cur.funeral?.frecuencia || 'A',
              extraState: {
                ...proveedorAdvancePatch(selectedPlan, validationResult?.authorizedProveedor),
                funeral: { ...cur.funeral, ...patch },
              },
            });
            return;
          }
          await advanceSinCuestionario(validationResult?.authorizedProveedor);
        },
        onOpenHealthModal: (qs) => {
          setHealthQuestions(qs);
          setHealthModalOpen(true);
        },
        onQuestionsError: (message) => {
          setQuestionsStatus('error');
          setQuestionsError(message);
          toast.error('Error al cargar preguntas', message);
        },
        onValidationError: (err) => {
          toastPersonasBlocked(err);
        },
      });
    } finally {
      setLoadingQuestions(false);
    }
  }

  /** Mismo camino que personas: guarda respuestas, scoring y semáforo en el servidor (Nexus). */
  async function handleHealthConfirm(byInsured: Record<string, Record<string, unknown>>) {
    if (!selectedPlan?.cplan) return;
    setSavingHealth(true);
    try {
      const sessionId = getSessionId();
      const snap = useWizardStore.getState();
      const canAdvance = typeof window.__bridgeAdvance === 'function' && sessionId !== 'standalone';
      // BF de tomador J (raíz del wizard): mesa técnica crea el cobro solo con el snapshot.
      const bfRaw = (snap as unknown as { beneficiario_final?: unknown }).beneficiario_final;
      const bfTomador = bfRaw && typeof bfRaw === 'object' && !Array.isArray(bfRaw)
        ? { ...(bfRaw as Record<string, unknown>) }
        : undefined;

      await executeProveedorHealthConfirm(
        {
          sessionId,
          selectedPlan,
          selectedProveedor: snap.selectedProveedor,
          cproveedor: snap.cproveedor,
          cramo: questionnaire.cramo,
          cproducto: questionnaire.cproducto,
          tomador: tomador as unknown as Record<string, unknown>,
          asegurado: asegurado as unknown as Record<string, unknown>,
          sameInsured,
          hasBeneficiary,
          beneficiario: beneficiario as unknown as Record<string, unknown>,
          funeral: snap.funeral,
          quote: snap.quote,
          quoteState: snap.quoteState,
          documents: documents as unknown as Record<string, unknown>,
          metadataCanal: metadataCanal as Record<string, unknown> | null,
          priorSubmission: funeralSubmission
            ? { id: funeralSubmission.id, sessionId: funeralSubmission.sessionId, verdict: funeralSubmission.verdict }
            : null,
          questions: healthQuestions,
          byInsured,
          canAdvance,
          proveedorAdvancePatch,
          paymentLinkMode: continueModeRef.current === 'payment_link',
          beneficiarioFinal: bfTomador,
        },
        {
          saveHealthAnswers: saveFuneralHealthAnswers,
          submitPolicyReview: submitFuneralPolicyReview,
          onApplyFuneralHealth: (health) => setFuneral(health),
          onApplyAdjustedQuote: (quoteAjustada) => {
            const cur = useWizardStore.getState();
            cur.setQuote({ ...(cur.quote ?? quoteAjustada), ...quoteAjustada }, cur.quoteVehicleSignature ?? '');
          },
          onCloseModal: () => setHealthModalOpen(false),
          onSetSubmissionMeta: (submissionId) =>
            setMetadataCanal({ ...(metadataCanal ?? {}), funeralSubmissionId: submissionId }),
          onDirectAdvance: async (patch) => {
            await window.__bridgeAdvance?.(patch);
          },
          onPaymentLink: async ({ plan, health, submissionId, sessionId: sid, funeral: f }) => {
            const nextMetadata = { ...(metadataCanal ?? {}), funeralSubmissionId: submissionId };
            setMetadataCanal(nextMetadata);
            await deferredLink.emitAndCreateLink({
              plan: selectedPlan.cplan,
              frecuencia: f?.frecuencia || 'A',
              extraState: {
                ...proveedorAdvancePatch(plan),
                funeral: { ...f, ...health },
                metadataCanal: nextMetadata,
                funeralSubmissionId: submissionId,
                ...(sid !== 'standalone' ? { originSessionId: sid } : {}),
              },
            });
          },
          onSetPendingSubmission: (pending) => setPendingSubmission(pending),
          onLockSession: async (lock) => {
            setFuneralSubmission(lock);
            try { sessionStorage.setItem(`emision_funeral_submission:${lock.sessionId}`, JSON.stringify(lock)); } catch { /* ignore */ }
            try { await window.__bridge?.save?.(); } catch { /* ignore */ }
          },
          onToastSuccess: (title, message) => toast.success(title, message),
          onBlockedError: (err) => toastPersonasBlocked(err),
        },
      );
    } finally {
      setSavingHealth(false);
    }
  }

  function handleEmitPaymentLink() {
    void handleContinuar('payment_link');
  }

  return (
    <>
      <EmissionPlanShell
        eyebrow="Paso 04 · Plan y Proveedor"
        title="Planes con Proveedor de Servicio"
        subtitle="Selecciona el plan que mejor se adapte a tus necesidades y elige tu proveedor de salud o asistencia."
        helpSubject="Suscripción Proveedor - Soporte"
        onContinuar={() => { void handleContinuar('normal'); }}
        continuarLabel="Confirmar y Continuar"
        hideContinuar={Boolean(pendingSubmission)}
        continuarBusy={loadingQuestions && continueModeRef.current === 'normal'}
        showEmitPaymentLink={!pendingSubmission && deferredLink.canGenerate}
        onEmitPaymentLink={handleEmitPaymentLink}
        emitPaymentLinkBusy={deferredLink.busy || ((loadingQuestions || savingHealth) && continueModeRef.current === 'payment_link')}
        deferredLinkResult={deferredLink.cardNode}
      >
        <ProveedorStep hidePrice={hidePrice} />

        {selectedPlan && questionsStatus === 'error' && questionsError && (
          <div
            role="alert"
            className="mt-4 p-4 rounded-2xl bg-amber-50 border border-amber-300 text-amber-950 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle size={18} className="text-amber-600 shrink-0 mt-0.5" />
              <div className="text-xs leading-relaxed">
                <p className="font-bold text-amber-900">No se pudo cargar el cuestionario de salud</p>
                <p className="text-amber-800 mt-0.5">{questionsError}</p>
              </div>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setQuestionsRetryTick((n) => n + 1)}
              className="shrink-0 border-amber-300 text-amber-950 hover:bg-amber-100 inline-flex items-center gap-1.5"
            >
              <RefreshCw size={13} />
              Reintentar
            </Button>
          </div>
        )}

        {confirmed && (
          <div className="mt-6 p-5 rounded-2xl bg-emerald-50 border-2 border-emerald-200 text-emerald-950 animate-spring-in">
            <div className="flex items-start gap-3.5">
              <div className="w-10 h-10 rounded-xl bg-emerald-500 text-white grid place-items-center shrink-0 shadow-md shadow-emerald-200">
                <CheckCircle size={22} strokeWidth={2.5} />
              </div>
              <div className="flex-1 min-w-0">
                <h4 className="font-bold text-base text-emerald-900 flex items-center gap-2">
                  <ShieldCheck size={18} className="text-emerald-600" />
                  Plan y Proveedor Seleccionados
                </h4>
                <p className="text-xs text-emerald-800 mt-1 leading-relaxed">
                  Resumen de la selección para continuar con el flujo:
                </p>
                <div className="mt-3 p-3 bg-white/80 rounded-xl border border-emerald-200/80 font-mono text-xs text-slate-800 space-y-1">
                  <div><strong>cplan:</strong> <span className="text-indigo-600 font-bold">"{selectedPlan?.cplan}"</span> ({selectedPlan?.name})</div>
                  <div><strong>cproveedor:</strong> <span className="text-emerald-700 font-bold">"{String(cproveedor)}"</span> ({xproveedor || 'Proveedor'})</div>
                  <div><strong>frecuencia:</strong> <span className="text-violet-600 font-bold">"{funeral.frecuencia}"</span></div>
                </div>
                <div className="mt-4 flex gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setConfirmed(false)}
                    className="border-emerald-300 text-emerald-900 hover:bg-emerald-100"
                  >
                    Modificar selección
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}
      </EmissionPlanShell>

      {selectedPlan && (
        <FuneralHealthModal
          open={healthModalOpen}
          plan={selectedPlan}
          quote={null /* con cuestionario la prima se ve al pagar */}
          frecuenciaLabel={FREC_LABELS[funeral.frecuencia ?? 'A'] ?? 'Pago anual'}
          questions={healthQuestions}
          loadingQuestions={false}
          insureds={healthInsureds}
          initialByInsured={funeral.healthAnswersByInsured}
          saving={savingHealth}
          onClose={() => !savingHealth && setHealthModalOpen(false)}
          onConfirm={(byInsured) => { void handleHealthConfirm(byInsured); }}
        />
      )}

      {pendingSubmission && (
        <FuneralSubmissionPending
          tomadorEmail={tomador.email}
          planName={selectedPlan?.name}
          verdict={pendingSubmission.verdict}
          message={pendingSubmission.message}
        />
      )}
    </>
  );
}
