import { useEmpresa } from '../empresa/EmpresaProvider';
import { useEffect, useRef, useState } from 'react';
import { FuneralPlansStep, resolvePersonasProductLabel } from '../features/plans/FuneralPlansStep';
import { FuneralHealthModal } from '../features/plans/FuneralHealthModal';
import { FuneralSubmissionPending } from '../features/plans/FuneralSubmissionPending';
import { useWizardStore } from '../store/wizardStore';
import { getProductConfig } from '../lib/product';
import { toast } from '../store/toastStore';
import { validatePlanReady } from '../lib/planContinue';
import {
  fetchFuneralHealthQuestions,
  saveFuneralHealthAnswers,
  submitFuneralPolicyReview,
  validateFuneralEmission,
  type HealthQuestion,
} from '../lib/api';
import { FREC_LABELS, getSessionId, insuredKey, insuredLabel, mapHealthToFuneral } from '../lib/personas-health';
import { toastPersonasBlocked } from '../features/plans/personasBlockedToast';
import { EmissionPlanShell } from './EmissionPlanShell';
import { isFuneralInsuredComplete } from '../features/plans/FuneralInsuredsEditor';
import { syncTitularFromTomador } from '../lib/funeral-sync';
import { continueTarjetaToPagos, shouldUseTarjetaPublicApi } from '../lib/rcv-tarjeta-flow';
import {
  TarjetaPersonasDeclaraciones,
  type TarjetaPersonasDeclaracionesResult,
} from '../features/plans/TarjetaPersonasDeclaraciones';
import { useDeferredPaymentLink } from '../hooks/useDeferredPaymentLink';

function questionnaireForPlan(
  planCramo: number | undefined,
  meta: { cproducto?: unknown; xproducto?: unknown; cramo?: unknown } | null | undefined,
  fallbackCproducto: string | undefined,
  fallbackCramo: number,
): { cramo: number; cproducto: string } {
  const label = String(meta?.xproducto ?? '').toLowerCase();
  // Igual que cproductoEfectivo del servidor: un cproducto vacío ('') cuenta como ausente.
  let cproducto = String(meta?.cproducto ?? '').trim() || String(fallbackCproducto ?? '').trim();
  if (label && !label.includes('funer') && (!cproducto || cproducto === '57')) {
    cproducto = 'otro';
  }
  const plan = Number(planCramo);
  const sso = meta?.cramo != null ? Number(meta.cramo) : NaN;
  const cramo = Number.isFinite(plan) && plan > 0
    ? plan
    : (Number.isFinite(sso) && sso > 0 ? sso : fallbackCramo);
  return { cramo, cproducto };
}


/**
 * Paso 4 — Funerario únicamente.
 * Cuestionario de salud → semáforo verde o plan sin preguntas: sigue al pago en la misma
 * sesión. Mesa técnica: confirmación al cliente (correo con link de pago tras aprobar).
 */
export default function FuneralPlansApp() {
  const empresa = useEmpresa();
  const {
    category, selectedPlan, quoteState, quote, funeral,
    tomador, asegurado, sameInsured, hasBeneficiary, beneficiario,
    documents, metadataCanal, setFuneral, setMetadataCanal,
    funeralSubmission, setFuneralSubmission,
  } = useWizardStore();
  const product = getProductConfig();
  // Producto de personas que se emite (solo visual): Vida, AP, Salud… o Funerario.
  const productLabel = resolvePersonasProductLabel(
    metadataCanal as Record<string, unknown> | null,
    product.label,
  );

  useEffect(() => {
    syncTitularFromTomador();
  }, [
    sameInsured,
    tomador.identificacion,
    tomador.nombre,
    tomador.apellido,
    tomador.fechaNac,
    tomador.sexo,
    tomador.telefono,
    tomador.email,
    tomador.estadoCivil,
    tomador.cestado,
    tomador.cciudad,
    tomador.direccion,
    asegurado.identificacion,
    asegurado.nombre,
    asegurado.apellido,
    asegurado.fechaNac,
    asegurado.sexo,
    asegurado.telefono,
    asegurado.email,
    asegurado.estadoCivil,
    asegurado.cestado,
    asegurado.cciudad,
    asegurado.direccion,
    asegurado.peso,
    asegurado.estatura,
  ]);

  const [healthModalOpen, setHealthModalOpen] = useState(false);
  // Tarjeta de personas: 3 declaraciones de La Mundial en lugar del cuestionario de salud.
  const [declaracionesOpen, setDeclaracionesOpen] = useState(false);
  const [healthQuestions, setHealthQuestions] = useState<HealthQuestion[]>([]);
  const [loadingQuestions, setLoadingQuestions] = useState(false);
  const [savingHealth, setSavingHealth] = useState(false);
  const [validatingEmit, setValidatingEmit] = useState(false);
  const continueModeRef = useRef<'normal' | 'payment_link'>('normal');
  const deferredLink = useDeferredPaymentLink('personas');
  const [pendingSubmission, setPendingSubmission] = useState<{
    id: string;
    scoreTotal: number;
    verdict?: string;
    message?: string;
  } | null>(null);

  // Solicitud ya enviada a mesa técnica en esta sesión (store ← sesión Nexus al recargar,
  // o sessionStorage sin puente): se vuelve a mostrar "en revisión" y no se puede recotizar
  // ni cambiar respuestas. Verde no bloquea: sigue a Pagos.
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

  // ¿El plan elegido tiene cuestionario? Con preguntas no se muestra la prima en Emisión
  // (recargos/descuentos o revisión pueden cambiarla): se ve al pagar. null = consultando.
  const [planHasQuestions, setPlanHasQuestions] = useState<boolean | null>(null);
  useEffect(() => {
    if (!selectedPlan?.cplan) {
      setPlanHasQuestions(null);
      return;
    }
    let cancelled = false;
    setPlanHasQuestions(null);
    const { cramo, cproducto } = questionnaireForPlan(
      selectedPlan.cramo,
      metadataCanal,
      product.cproducto,
      product.cramo,
    );
    fetchFuneralHealthQuestions(selectedPlan.cplan, cramo, cproducto)
      .then((qs) => { if (!cancelled) setPlanHasQuestions(qs.length > 0); })
      // Sin poder confirmarlo, se oculta la prima (no se muestra un monto que podría cambiar).
      .catch(() => { if (!cancelled) setPlanHasQuestions(true); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPlan?.cplan, selectedPlan?.cramo, metadataCanal?.cproducto, metadataCanal?.cramo]);
  const hidePrice = !shouldUseTarjetaPublicApi() && Boolean(selectedPlan) && planHasQuestions !== false;

  const healthInsureds = (funeral.asegurados || [])
    .filter((a) => String(a.identificacion || '').trim())
    .map((a, idx) => ({
      key: insuredKey(a, idx),
      label: insuredLabel(a, idx),
    }));

  async function handleContinuar(mode: 'normal' | 'payment_link' = 'normal') {
    continueModeRef.current = mode;
    if (pendingSubmission || (funeralSubmission && funeralSubmission.verdict !== 'emit')) {
      toast.warning('Solicitud en revisión', 'Esta solicitud ya fue enviada a mesa técnica. Un técnico te contactará.');
      return;
    }
    if (!validatePlanReady(category, selectedPlan, quoteState, quote)) return;
    if (!selectedPlan?.cplan) return;
    // Solo cuando se piden las fechas del viaje (viajero por días): ahí están los selects del destino.
    if (
      /^VIAJ/i.test(String(selectedPlan.cplan)) &&
      funeral.viajeFdesde &&
      !(funeral.viajeEstadoDestino && funeral.viajeCiudadDestino)
    ) {
      toast.warning('Falta el destino del viaje', 'Indica el estado y la ciudad de destino del viaje.');
      return;
    }
    const incomplete = (funeral.asegurados || []).findIndex(
      (a, idx) => !isFuneralInsuredComplete(a, idx === 0),
    );
    if (incomplete >= 0) {
      toast.warning(
        incomplete === 0 ? 'Faltan datos del titular' : 'Faltan datos del asegurado',
        incomplete === 0
          ? 'Completa estatura, peso, dirección y contacto del titular en el formulario.'
          : 'Completa todos los datos del asegurado adicional (incluye profesión y ocupación o actividad económica) antes de continuar.',
        7000,
      );
      return;
    }
    setValidatingEmit(true);
    try {
      await validateFuneralEmission({
        state: {
          tomador,
          funeral,
          selectedPlan,
          sameInsured,
          asegurado,
          metadataCanal,
        },
        plan: selectedPlan.cplan,
      });
      if (shouldUseTarjetaPublicApi()) {
        setDeclaracionesOpen(true);
        return;
      }
      await openHealthModal();
    } catch (err) {
      toastPersonasBlocked(err);
    } finally {
      setValidatingEmit(false);
    }
  }

  /** Tarjeta: las declaraciones viajan a Sis2000 (dec_persona_politica, dec_term_y_cod, dec_diagnos_enferm, dec_descrip_enferm). */
  function handleDeclaracionesTarjeta(r: TarjetaPersonasDeclaracionesResult) {
    if (!r.aceptaMecanismos || !r.buenaSalud) return;
    useWizardStore.getState().setTomador({ personaPoliticamenteExpuesta: r.personaPoliticamenteExpuesta });
    setFuneral({
      aceptaTerminos: r.aceptaMecanismos,
      diagnosticoEnfermedad: !r.buenaSalud,
      descripcionEnfermedad: r.detalleSalud,
      // En tarjeta las declaraciones sustituyen al cuestionario; Pagos exige esta marca para emitir.
      healthQuestionnaireDone: true,
    });
    setDeclaracionesOpen(false);
    continueTarjetaToPagos();
  }

  function emptyAnswersByInsured() {
    const people = healthInsureds.length
      ? healthInsureds
      : [{ key: 'aseg-0', label: 'Asegurado' }];
    const byInsured: Record<string, Record<string, unknown>> = {};
    for (const person of people) byInsured[person.key] = {};
    return byInsured;
  }

  async function openHealthModal() {
    if (!selectedPlan?.cplan) return;
    setLoadingQuestions(true);
    try {
      const { cramo: effectiveCramo, cproducto: effectiveCproducto } = questionnaireForPlan(
        selectedPlan.cramo,
        metadataCanal,
        product.cproducto,
        product.cramo,
      );
      const qs = await fetchFuneralHealthQuestions(selectedPlan.cplan, effectiveCramo, effectiveCproducto);
      setHealthQuestions(qs);
      if (qs.length === 0) {
        setHealthModalOpen(false);
        await handleHealthConfirm(emptyAnswersByInsured(), qs);
        return;
      }
      setHealthModalOpen(true);
    } catch {
      toast.error(
        'Error al cargar preguntas',
        'No pudimos obtener el cuestionario de salud. Intenta de nuevo.',
      );
      setHealthModalOpen(false);
    } finally {
      setLoadingQuestions(false);
    }
  }

  async function handleHealthConfirm(
    byInsured: Record<string, Record<string, unknown>>,
    questions: HealthQuestion[] = healthQuestions,
  ) {
    if (!selectedPlan?.cplan) return;

    // Tarjeta (sin sesión SSO): no pasa por mesa técnica, sigue a Pagos como RCV con tarjeta.
    // Con una enfermedad declarada no se emite en línea.
    if (shouldUseTarjetaPublicApi()) {
      const conEnfermedad = Object.values(byInsured).some((a) => a?.diagnosticoEnfermedad === true);
      if (conEnfermedad) {
        setHealthModalOpen(false);
        toast.warning(
          'Cuestionario de salud',
          'Con una enfermedad declarada la póliza no se puede emitir en línea con la tarjeta. Comunícate con ' + empresa.nombre + '.',
          9000,
        );
        return;
      }
      const health = mapHealthToFuneral(byInsured, questions);
      if (!health.aceptaTerminos) {
        toast.warning('Términos pendientes', 'Debes aceptar los términos para continuar.');
        return;
      }
      setFuneral(health);
      setHealthModalOpen(false);
      continueTarjetaToPagos();
      return;
    }

    setSavingHealth(true);
    try {
      const sessionId = getSessionId();
      const packed = { byInsured };

      const { cramo: effectiveCramo, cproducto: effectiveCproducto } = questionnaireForPlan(
        selectedPlan.cramo,
        metadataCanal,
        product.cproducto,
        product.cramo,
      );

      await saveFuneralHealthAnswers({
        sessionId,
        cplan: selectedPlan.cplan,
        cramo: effectiveCramo,
        cproducto: effectiveCproducto,
        tomadorRif: `${tomador.tipoDoc}-${tomador.identificacion}`,
        planName: selectedPlan.name,
        answers: packed,
      });

      const canAdvance = typeof window.__bridgeAdvance === 'function' && sessionId !== 'standalone';
      const bfRaw = (useWizardStore.getState() as unknown as { beneficiario_final?: unknown }).beneficiario_final;
      const bfTomador = bfRaw && typeof bfRaw === 'object' && !Array.isArray(bfRaw)
        ? { ...(bfRaw as Record<string, unknown>) }
        : undefined;
      const { submission, scoring, quote: quoteAjustada, premiumAdjust, directPay, checkoutPatch } = await submitFuneralPolicyReview({
        sessionId,
        cplan: selectedPlan.cplan,
        cramo: effectiveCramo,
        cproducto: effectiveCproducto,
        tomador: { ...tomador },
        asegurado: { ...asegurado },
        // BF de tomador J (raíz del wizard): mesa técnica crea el cobro solo con el snapshot.
        ...(bfTomador ? { beneficiario_final: bfTomador } : {}),
        sameInsured,
        hasBeneficiary: hasBeneficiary || (funeral.beneficiarios?.length ?? 0) > 0,
        beneficiario: hasBeneficiary
          ? { ...beneficiario }
          : funeral.beneficiarios?.[0]
            ? { ...funeral.beneficiarios[0] }
            : undefined,
        funeral: { ...funeral, ...mapHealthToFuneral(byInsured, questions) },
        selectedPlan: { ...selectedPlan, cproductoCuestionario: effectiveCproducto },
        quote: quote ? { ...quote } : null,
        quoteState,
        healthAnswers: packed,
        documents: { ...documents },
        metadataCanal: metadataCanal ?? undefined,
        directCheckout: canAdvance,
        priorSubmission: funeralSubmission
          ? { id: funeralSubmission.id, sessionId: funeralSubmission.sessionId, verdict: funeralSubmission.verdict }
          : null,
      });

      setFuneral(mapHealthToFuneral(byInsured, questions));
      // La emisión recalcula el recargo con este mismo producto (cproductoParaEmision lo toma de
      // cproductoCuestionario, sin pisar selectedPlan.cproducto): lo cobrado y lo de Sis2000 coinciden.
      const snapPlan = useWizardStore.getState().selectedPlan;
      if (snapPlan && snapPlan.cplan === selectedPlan.cplan && snapPlan.cproductoCuestionario !== effectiveCproducto) {
        useWizardStore.getState().setSelectedPlan({ ...snapPlan, cproductoCuestionario: effectiveCproducto });
      }
      // Recargo/descuento por respuestas: Pagos cobra la prima ajustada (misma que emite el servidor).
      // Sin aviso de montos: con cuestionario el cliente ve la prima recién al pagar.
      if (premiumAdjust && quoteAjustada) {
        const snap = useWizardStore.getState();
        snap.setQuote({ ...(snap.quote ?? quoteAjustada), ...quoteAjustada }, snap.quoteVehicleSignature ?? '');
      }
      setHealthModalOpen(false);
      const verdict = (scoring as { verdict?: string }).verdict;
      const verdictMessage = (scoring as { verdictMessage?: string }).verdictMessage;

      if (continueModeRef.current === 'payment_link' && (verdict === 'emit' || (directPay && checkoutPatch))) {
        const nextMetadata = { ...(metadataCanal ?? {}), funeralSubmissionId: submission.id };
        const nextFuneral = { ...funeral, ...mapHealthToFuneral(byInsured, questions) };
        setMetadataCanal(nextMetadata);
        await deferredLink.emitAndCreateLink({
          plan: selectedPlan.cplan,
          frecuencia: funeral.frecuencia || 'A',
          extraState: {
            funeral: nextFuneral,
            metadataCanal: nextMetadata,
            funeralSubmissionId: submission.id,
            ...(sessionId !== 'standalone' ? { originSessionId: sessionId } : {}),
          },
        });
        return;
      }

      if (directPay && checkoutPatch && canAdvance) {
        // Verde / sin preguntas: solicitud aprobada sin correo. Se pasa a Pagos con los mismos
        // datos de cobro que el link (requirePayment): Pagos exige el pago antes de emitir.
        setMetadataCanal({ ...(metadataCanal ?? {}), funeralSubmissionId: submission.id });
        toast.success('Solicitud aprobada', 'Continúa con el pago.');
        await window.__bridgeAdvance?.(checkoutPatch);
        return;
      }

      setPendingSubmission({
        id: submission.id,
        scoreTotal: scoring.total ?? submission.scoreTotal,
        verdict,
        message: verdictMessage,
      });

      // Amarillo / rojo: queda bloqueado en esta sesión aunque recargue la página.
      if (verdict && verdict !== 'emit') {
        const lock = {
          id: submission.id,
          sessionId,
          cplan: selectedPlan.cplan,
          verdict,
          scoreTotal: scoring.total ?? submission.scoreTotal,
          message: verdictMessage,
          createdAt: new Date().toISOString(),
        };
        setFuneralSubmission(lock);
        try { sessionStorage.setItem(`emision_funeral_submission:${sessionId}`, JSON.stringify(lock)); } catch { /* ignore */ }
        try { await window.__bridge?.save?.(); } catch { /* ignore */ }
      }

      toast.success(
        verdict === 'emit' ? 'Puedes continuar al pago' : 'Solicitud enviada',
        verdictMessage || 'Un técnico revisará tu caso.',
      );
    } catch (err: unknown) {
      toastPersonasBlocked(err);
    } finally {
      setSavingHealth(false);
    }
  }

  return (
    <>
      <EmissionPlanShell
        subtitle={
          productLabel === product.label
            ? 'Planes funerarios para proteger a tu grupo familiar.'
            : `Planes de ${productLabel} para proteger a tu grupo familiar.`
        }
        helpSubject={`Suscripción ${productLabel} - Soporte`}
        onContinuar={() => { void handleContinuar('normal'); }}
        hideContinuar={Boolean(pendingSubmission)}
        continuarBusy={validatingEmit && continueModeRef.current === 'normal'}
        showEmitPaymentLink={!pendingSubmission && !shouldUseTarjetaPublicApi() && deferredLink.canGenerate}
        onEmitPaymentLink={() => { void handleContinuar('payment_link'); }}
        emitPaymentLinkBusy={deferredLink.busy || (validatingEmit && continueModeRef.current === 'payment_link')}
        deferredLinkResult={deferredLink.cardNode}
      >
        <FuneralPlansStep hidePrice={hidePrice} />
      </EmissionPlanShell>

      {selectedPlan && (
        <FuneralHealthModal
          open={healthModalOpen}
          plan={selectedPlan}
          quote={null /* con cuestionario la prima se ve al pagar */}
          frecuenciaLabel={FREC_LABELS[funeral.frecuencia ?? 'A'] ?? 'Pago anual'}
          questions={healthQuestions}
          loadingQuestions={loadingQuestions}
          insureds={healthInsureds}
          initialByInsured={funeral.healthAnswersByInsured}
          saving={savingHealth}
          onClose={() => !savingHealth && setHealthModalOpen(false)}
          onConfirm={(byInsured) => handleHealthConfirm(byInsured)}
        />
      )}

      <TarjetaPersonasDeclaraciones
        open={declaracionesOpen}
        onClose={() => setDeclaracionesOpen(false)}
        onConfirm={handleDeclaracionesTarjeta}
      />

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
