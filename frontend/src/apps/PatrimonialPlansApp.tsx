import { ObservacionModal } from '../features/plans/ObservacionModal';
import { useEffect, useState } from 'react';
import { PatrimonialPlansStep } from '../features/plans/PatrimonialPlansStep';
import { useWizardStore } from '../store/wizardStore';
import { toast } from '../store/toastStore';
import { validatePlanReady } from '../lib/planContinue';
import { isCotizadorFlow } from '../lib/cotizador-flow';
import { EmissionPlanShell } from './EmissionPlanShell';
import { getEffectiveSsoMetadata, isEmbarcacionesMeta, shouldShowProductorSelector } from '../lib/productor-selector';
import { useDeferredPaymentLink } from '../hooks/useDeferredPaymentLink';
import { useCuestionarioOptIn } from '../hooks/useCuestionarioOptIn';
import { resolveSsoCproducto } from '../lib/api';
import { getProductConfig } from '../lib/product';
import { getMissingEmbarcacionesExtraDocs, requiresEmbarcacionesExtraDocs } from '../lib/embarcaciones-plans';

/**
 * Paso 4 — Patrimonial (Riesgos Generales, ramo 28).
 * Flujo de selección de plan y cotización con quote-generalRisks.
 */
export default function PatrimonialPlansApp() {
  const {
    category, selectedPlan, quoteState, quote, goTo,
  } = useWizardStore();
  const [observacionOpen, setObservacionOpen] = useState(false);
  const cotizador = isCotizadorFlow();
  const deferredLink = useDeferredPaymentLink('patrimonial');
  // Cuestionario opt-in: solo si el cproducto numérico del plan está configurado en el panel.
  const cuestionario = useCuestionarioOptIn({
    cplan: selectedPlan?.cplan,
    cproducto: selectedPlan?.cproducto || resolveSsoCproducto(),
    cramo: selectedPlan?.cramo ?? getProductConfig().cramo,
    enabled: !cotizador,
    flujo: 'patrimoniales',
    frecuencia: useWizardStore.getState().rcv?.frecuencia,
  });

  useEffect(() => {
    if (cotizador) goTo(4);
  }, [cotizador, goTo]);

  function ensureProductorSelected(): boolean {
    const meta = getEffectiveSsoMetadata();
    if (!shouldShowProductorSelector(meta)) return true;
    const snap = useWizardStore.getState();
    const currentProductor = snap.rcv?.cproductor ?? snap.metadataCanal?.cproductor;
    if (!currentProductor || String(currentProductor).trim() === '80080') {
      toast.warning(
        'Productor requerido',
        'Selecciona el productor al que será asociada la póliza antes de continuar.',
      );
      return false;
    }
    return true;
  }

  function handleContinuar() {
    if (!ensureProductorSelected()) return;

    if (cotizador) {
      if (!validatePlanReady(category, selectedPlan, quoteState, quote)) return;
      const usd = quote?.mprimaext ?? quote?.mprima;
      toast.success(
        'Cotización patrimonial lista',
        `${selectedPlan!.name}: ${usd != null ? `$${Number(usd).toFixed(2)} USD` : 'prima calculada'}.`,
      );
      return;
    }

    if (!validatePlanReady(category, selectedPlan, quoteState, quote)) return;

    const meta = getEffectiveSsoMetadata();
    const embarcaciones = isEmbarcacionesMeta(meta);
    if (requiresEmbarcacionesExtraDocs(embarcaciones, quote?.mprimaext)) {
      const missing = getMissingEmbarcacionesExtraDocs(
        useWizardStore.getState().patrimoniales?.recaudosAdicionales,
      );
      if (missing.length > 0) {
        toast.warning(
          'Documentación requerida',
          'Para primas mayores a USD 200 debes adjuntar: recibo de servicio público, referencia bancaria vigente y última declaración de ISLR.',
        );
        return;
      }
    }
    const backoffice = shouldShowProductorSelector(meta) || String(meta.origen ?? '').toLowerCase() === 'backoffice';
    const marketplace = String(meta.origen ?? meta.source ?? '').trim().toLowerCase() === 'marketplace';
    if (embarcaciones && backoffice && !marketplace) {
      setObservacionOpen(true);
      return;
    }
    avanzar();
  }

  function avanzar() {
    toast.success(
      '¡Plan patrimonial seleccionado!',
      `Plan ${selectedPlan!.name} listo para emitir.`,
    );
    void cuestionario.gate((extra) => window.__bridgeAdvance?.(extra));
  }

  function handleEmitPaymentLink() {
    if (!ensureProductorSelected()) return;
    if (!validatePlanReady(category, selectedPlan, quoteState, quote)) return;
    void cuestionario.gate((extra) => {
      const snap = useWizardStore.getState();
      return deferredLink.emitAndCreateLink({
      plan: snap.selectedPlan?.cplan ?? selectedPlan!.cplan,
      frecuencia: snap.rcv?.frecuencia || 'A',
      ...(extra ? { extraState: extra } : {}),
    }).then(() => undefined);
    });
  }

  return (
    <EmissionPlanShell
      eyebrow={cotizador ? 'Paso 02 · Cotización' : undefined}
      title={cotizador ? 'Planes Patrimoniales disponibles' : undefined}
      subtitle={
        cotizador
          ? 'Selecciona un plan patrimonial para ver la prima cotizada en USD y Bs.'
          : 'Planes diseñados para proteger tus bienes patrimoniales e inmuebles.'
      }
      helpSubject="Suscripción Patrimonial - Soporte"
      onContinuar={handleContinuar}
      continuarLabel={cotizador ? 'Ver cotización' : undefined}
      showEmitPaymentLink={!cotizador && deferredLink.canGenerate}
      onEmitPaymentLink={handleEmitPaymentLink}
      continuarBusy={cuestionario.checking}
      emitPaymentLinkBusy={deferredLink.busy}
      deferredLinkResult={deferredLink.cardNode}
    >
      {cuestionario.modal}
      <PatrimonialPlansStep />
      {observacionOpen && <ObservacionModal
        initialValue={useWizardStore.getState().patrimoniales?.observacion ?? ''}
        onClose={() => setObservacionOpen(false)}
        onConfirm={observacion => {
          useWizardStore.getState().setPatrimoniales({ observacion });
          setObservacionOpen(false);
          avanzar();
        }}
      />}
    </EmissionPlanShell>
  );
}
