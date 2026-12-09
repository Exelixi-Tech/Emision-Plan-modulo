import { useCallback, useEffect, useState } from 'react';
import { PlansStep } from '../features/plans/PlansStep';
import { RcvObservacionesField } from '../features/plans/RcvObservacionesField';
import { useWizardStore } from '../store/wizardStore';
import { toast } from '../store/toastStore';
import { validatePlanReady } from '../lib/planContinue';
import { isCotizadorFlow } from '../lib/cotizador-flow';
import { continueTarjetaToPagos, shouldUseTarjetaPublicApi } from '../lib/rcv-tarjeta-flow';
import { EmissionPlanShell } from './EmissionPlanShell';
import { getEffectiveSsoMetadata, shouldShowProductorSelector } from '../lib/productor-selector';
import { useDeferredPaymentLink } from '../hooks/useDeferredPaymentLink';
import { useCuestionarioOptIn } from '../hooks/useCuestionarioOptIn';
import { resolveSsoCproducto } from '../lib/api';
import { getProductConfig } from '../lib/product';

/**
 * Paso 4 — RCV únicamente.
 * Cuestionario de salud opt-in: solo si el producto (cproducto del plan) está configurado en el
 * panel de scoring; si no, o si la consulta falla o tarda, el flujo es el de siempre.
 */
export default function RcvPlansApp() {
  const {
    category, selectedPlan, quoteState, quote, goTo,
  } = useWizardStore();
  const cotizador = isCotizadorFlow();
  // Flujo tarjeta: el plan lo define la tarjeta → no se muestra este paso.
  const [tarjetaAuto, setTarjetaAuto] = useState(() => !cotizador && shouldUseTarjetaPublicApi());

  const handleTarjetaAutoReady = useCallback(() => {
    const s = useWizardStore.getState();
    if (!validatePlanReady(s.category, s.selectedPlan, s.quoteState, s.quote)) {
      setTarjetaAuto(false);
      return;
    }
    continueTarjetaToPagos();
  }, []);
  const handleTarjetaAutoFallback = useCallback(() => setTarjetaAuto(false), []);
  const deferredLink = useDeferredPaymentLink('rcv');
  const cuestionario = useCuestionarioOptIn({
    cplan: selectedPlan?.cplan,
    cproducto: selectedPlan?.cproducto || resolveSsoCproducto(),
    cramo: selectedPlan?.cramo ?? getProductConfig().cramo,
    enabled: !cotizador && !tarjetaAuto && !shouldUseTarjetaPublicApi(),
    flujo: 'rcv',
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
      void cuestionario.gate((extra) => window.__bridgeAdvance?.(extra));
    }
  }

  function handleEmitPaymentLink() {
    if (!ensureProductorSelected()) return;
    if (!validatePlanReady(category, selectedPlan, quoteState, quote)) return;
    void cuestionario.gate((extra) => {
      const snap = useWizardStore.getState();
      return deferredLink.emitAndCreateLink({
      plan: snap.selectedPlan?.cplan ?? selectedPlan!.cplan,
      frecuencia: snap.rcv?.frecuencia || 'A',
      ndias: snap.rcv?.ndias,
      ...(extra ? { extraState: extra } : {}),
    }).then(() => undefined);
    });
  }

  return (
    <EmissionPlanShell
      eyebrow={cotizador ? 'Paso 02 · Cotización' : undefined}
      title={cotizador ? 'Planes RCV disponibles' : (tarjetaAuto ? 'Antes de emitir' : undefined)}
      subtitle={
        cotizador
          ? 'Selecciona un plan para ver la prima cotizada en USD y Bs.'
          : tarjetaAuto
            ? 'Tu plan viene definido por la tarjeta de activación. Responde para continuar.'
            : 'Categorías diseñadas para cada perfil de uso del vehículo.'
      }
      helpSubject="Suscripción RCV - Soporte"
      onContinuar={handleContinuar}
      continuarLabel={cotizador ? 'Ver cotización' : undefined}
      hideContinuar={tarjetaAuto}
      showEmitPaymentLink={!cotizador && !tarjetaAuto && !shouldUseTarjetaPublicApi() && deferredLink.canGenerate}
      onEmitPaymentLink={handleEmitPaymentLink}
      continuarBusy={cuestionario.checking}
      emitPaymentLinkBusy={deferredLink.busy}
      deferredLinkResult={deferredLink.cardNode}
    >
      {cuestionario.modal}
      <PlansStep
        autoContinue={tarjetaAuto}
        onAutoReady={handleTarjetaAutoReady}
        onAutoFallback={handleTarjetaAutoFallback}
      />
      {/* Observaciones de la póliza: solo cuando se va a emitir (el cotizador no emite;
          con tarjeta el paso se salta solo). */}
      {!cotizador && !tarjetaAuto && selectedPlan && (
        <div className="mt-6">
          <RcvObservacionesField />
        </div>
      )}
    </EmissionPlanShell>
  );
}
