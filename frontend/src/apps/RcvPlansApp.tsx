import { useEffect } from 'react';
import { PlansStep } from '../features/plans/PlansStep';
import { useWizardStore } from '../store/wizardStore';
import { toast } from '../store/toastStore';
import { validatePlanReady } from '../lib/planContinue';
import { isCotizadorFlow } from '../lib/cotizador-flow';
import { continueTarjetaToPagos, shouldUseTarjetaPublicApi } from '../lib/rcv-tarjeta-flow';
import { EmissionPlanShell } from './EmissionPlanShell';
import { getEffectiveSsoMetadata, shouldShowProductorSelector } from '../lib/productor-selector';
import { useDeferredPaymentLink } from '../hooks/useDeferredPaymentLink';

/**
 * Paso 4 — RCV únicamente.
 * Sin imports de funerario, cuestionario de salud ni API /funeral.
 */
export default function RcvPlansApp() {
  const {
    category, selectedPlan, quoteState, quote, goTo,
  } = useWizardStore();
  const cotizador = isCotizadorFlow();
  const deferredLink = useDeferredPaymentLink('rcv');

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
    if (cotizador) {
      if (!ensureProductorSelected()) return;
      if (!validatePlanReady(category, selectedPlan, quoteState, quote)) return;
      const usd = quote?.mprimaext ?? quote?.mprima;
      toast.success(
        'Cotización lista',
        `${selectedPlan!.name}: ${usd != null ? `$${Number(usd).toFixed(2)} USD` : 'prima calculada'}.`,
      );
      return;
    }

    if (!validatePlanReady(category, selectedPlan, quoteState, quote)) return;

    toast.success(
      '¡Plan seleccionado!',
      `Categoría ${category} · Plan ${selectedPlan!.name} listo para emitir.`,
    );
    if (shouldUseTarjetaPublicApi()) {
      continueTarjetaToPagos();
    } else {
      window.__bridgeAdvance?.();
    }
  }

  function handleEmitPaymentLink() {
    if (!ensureProductorSelected()) return;
    if (!validatePlanReady(category, selectedPlan, quoteState, quote)) return;
    const snap = useWizardStore.getState();
    void deferredLink.emitAndCreateLink({
      plan: selectedPlan!.cplan,
      frecuencia: snap.rcv?.frecuencia || 'A',
      ndias: snap.rcv?.ndias,
    });
  }

  return (
    <EmissionPlanShell
      eyebrow={cotizador ? 'Paso 02 · Cotización' : undefined}
      title={cotizador ? 'Planes RCV disponibles' : undefined}
      subtitle={
        cotizador
          ? 'Selecciona un plan para ver la prima cotizada en USD y Bs.'
          : 'Categorías diseñadas para cada perfil de uso del vehículo.'
      }
      helpSubject="Suscripción RCV - Soporte"
      onContinuar={handleContinuar}
      continuarLabel={cotizador ? 'Ver cotización' : undefined}
      showEmitPaymentLink={!cotizador && !shouldUseTarjetaPublicApi() && deferredLink.canGenerate}
      onEmitPaymentLink={handleEmitPaymentLink}
      emitPaymentLinkBusy={deferredLink.busy}
      deferredLinkResult={deferredLink.cardNode}
    >
      <PlansStep />
    </EmissionPlanShell>
  );
}
