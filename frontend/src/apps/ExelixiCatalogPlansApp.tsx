import { useEffect } from 'react';
import { ExelixiCatalogPlansStep } from '../features/plans/ExelixiCatalogPlansStep';
import { useWizardStore } from '../store/wizardStore';
import { toast } from '../store/toastStore';
import { validatePlanReady } from '../lib/planContinue';
import { getExelixiCatalogProductView, continueToPagosModule, readStoredBuilderProduct } from '../lib/exelixi-catalog';
import { EmissionPlanShell } from './EmissionPlanShell';
import { useDeferredPaymentLink } from '../hooks/useDeferredPaymentLink';

/** Paso 4 — catálogo Exélixi (product-builder + product-emission). */
export default function ExelixiCatalogPlansApp() {
  const { category, selectedPlan, quoteState, quote, goTo } = useWizardStore();
  const catalog = getExelixiCatalogProductView();
  const deferredLink = useDeferredPaymentLink('exelixi');

  useEffect(() => {
    goTo(4);
  }, [goTo]);

  function ensurePlanReady(): boolean {
    // La hidratación del bridge puede pisar category con vacío; en Exélixi la
    // categoría es el nombre comercial del producto — recupérala del catálogo.
    const effectiveCategory = category || catalog?.label || '';
    if (effectiveCategory && category !== effectiveCategory) {
      useWizardStore.getState().setCategory(effectiveCategory);
    }
    return validatePlanReady(effectiveCategory, selectedPlan, quoteState, quote);
  }

  function handleContinuar() {
    if (!ensurePlanReady()) return;

    toast.success(
      '¡Plan seleccionado!',
      `${catalog?.label ?? 'Producto'} · ${selectedPlan!.name} listo para pagar.`,
    );

    const snap = useWizardStore.getState();
    continueToPagosModule({
      category: snap.category,
      selectedPlan: snap.selectedPlan,
      quote: snap.quote,
      quoteVehicleSignature: snap.quoteVehicleSignature,
      quoteState: snap.quoteState,
      ocrDone: snap.ocrDone,
    });
  }

  function handleEmitPaymentLink() {
    if (!ensurePlanReady()) return;
    const builderProduct = readStoredBuilderProduct();
    void deferredLink.emitAndCreateLink({
      plan: selectedPlan!.cplan,
      frecuencia: 'A',
      extraState: {
        exelixiCatalogFlow: true,
        ...(builderProduct ? { builderProduct } : {}),
      },
    });
  }

  return (
    <EmissionPlanShell
      subtitle="Planes comerciales configurados en product-builder para emisión genérica Exélixi."
      helpSubject="Emisión Exélixi - Soporte"
      onContinuar={handleContinuar}
      showEmitPaymentLink={deferredLink.canGenerate}
      onEmitPaymentLink={handleEmitPaymentLink}
      emitPaymentLinkBusy={deferredLink.busy}
      deferredLinkResult={deferredLink.cardNode}
    >
      <ExelixiCatalogPlansStep />
    </EmissionPlanShell>
  );
}
