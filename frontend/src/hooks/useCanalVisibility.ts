import { useEffect } from 'react';
import { catalogoApi } from '../lib/api';
import {
  resolveCanalEntity,
  resolveCanalMetadata,
  shouldApplyCanalRules,
  visibilityMatchesEntity,
  type CanalVisibility,
} from '../lib/canal-visibility';
import { isBridgeChained } from '../lib/bridge-session';
import { useWizardStore } from '../store/wizardStore';
import { getProductConfig } from '../lib/product';

async function waitForBridgeHydration(): Promise<void> {
  if (typeof window === 'undefined') return;
  const ready = window.__bridge?.ready;
  if (ready) {
    try {
      await ready;
    } catch {
      /* ignore */
    }
  }
}

/**
 * Carga visibilidad de canal en Emisión para evaluar permisos de emisión pendiente
 * y generación de enlaces de pago diferido en cualquier flujo de planes.
 */
export function useCanalVisibility(): void {
  const metadataCanal = useWizardStore((s) => s.metadataCanal);
  const setCanalVisibility = useWizardStore((s) => s.setCanalVisibility);
  const selectedPlan = useWizardStore((s) => s.selectedPlan);

  const entity = resolveCanalEntity(metadataCanal);
  const entityKey = entity ? `${entity.centidad}/${entity.citem}` : '';

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      await waitForBridgeHydration();
      if (cancelled) return;

      const storeMeta = useWizardStore.getState().metadataCanal;
      const storeVisibility = useWizardStore.getState().canalVisibility;
      const currentEntity = resolveCanalEntity(storeMeta);

      if (!shouldApplyCanalRules(storeMeta)) return;
      if (!currentEntity && !isBridgeChained()) return;

      const matches = visibilityMatchesEntity(storeVisibility, currentEntity);
      if (matches && storeVisibility?.tipoEmision && storeVisibility.ui) return;

      if (!matches && storeVisibility) {
        setCanalVisibility(null);
      }

      const mergedMeta = resolveCanalMetadata(storeMeta);
      const productCfg = getProductConfig();
      const cproducto = selectedPlan?.cproducto != null
        ? String(selectedPlan.cproducto)
        : mergedMeta?.cproducto != null
          ? String(mergedMeta.cproducto)
          : productCfg.cproducto;

      const cramo = mergedMeta?.cramo != null
        ? parseInt(String(mergedMeta.cramo), 10)
        : selectedPlan?.cramo ?? productCfg.cramo;

      try {
        const res = await catalogoApi.canalVisibility({
          cproducto: cproducto || undefined,
          cramo: Number.isFinite(cramo) ? cramo : undefined,
        });
        if (cancelled) return;
        if (res.data.canalVisibility) {
          setCanalVisibility(res.data.canalVisibility as CanalVisibility);
        }
      } catch {
        /* fail-open: si no responde, se mantienen las reglas del JWT */
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [entityKey, selectedPlan?.cproducto, selectedPlan?.cramo, setCanalVisibility]);
}
