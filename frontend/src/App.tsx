import { useEffect, useState } from 'react';
import { useSessionTokenDelegation } from './hooks/useSessionTokenDelegation';
import { isFunerarioLike, isPatrimoniales } from './lib/product';
import { getProductId, isCombinadoFamiliar } from './lib/product';
import { isExelixiCatalogFlow } from './lib/exelixi-catalog';
import { resolveSsoCproducto, resolveSsoCramo } from './lib/api';
import { useWizardStore } from './store/wizardStore';
import RcvPlansApp from './apps/RcvPlansApp';
import FuneralPlansApp from './apps/FuneralPlansApp';
import PatrimonialPlansApp from './apps/PatrimonialPlansApp';
import ExelixiCatalogPlansApp from './apps/ExelixiCatalogPlansApp';
import ProveedorPlansApp from './apps/ProveedorPlansApp';
import { DevFlowSwitcher } from './components/DevFlowSwitcher';
import RcvCotizacionApp from './apps/RcvCotizacionApp';
import { isRcvCotizacionFlow } from './lib/rcv-cotizacion-api';

type FlowType = 'proveedor' | 'funerario' | 'rcv' | 'exelixi';

const PROVEEDOR_PRODUCTS = new Set(['proveedor', 'combinado_familiar']);
/**
 * cproducto Sis2000 que abren Plan Proveedor (Combinado Familiar = 51).
 * Interruptor del flujo: VACIO por defecto => desactivado y todo sigue igual que antes (Combinado
 * se emite por el flujo de personas). En QA se activa con VITE_LAMUNDIAL_PRODUCTOS_PROVEEDOR=51 en
 * frontend/.env.production.local (no versionado) y se recompila; produccion, cuando se apruebe.
 */
const PROVEEDOR_CPRODUCTOS = new Set(
  String(import.meta.env.VITE_LAMUNDIAL_PRODUCTOS_PROVEEDOR || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);

/**
 * Plan Proveedor / Combinado Familiar: cproducto SSO 51, o cramo SSO 51 solo cuando el SSO
 * no declara explícitamente otro cproducto distinto, o producto proveedor/combinado familiar.
 * `?flow=proveedor` solo vale en desarrollo local: en QA/producción abriría el flujo con cualquier producto.
 */
function isProveedorFlow(): boolean {
  // Desactivado (variable vacia): ni el cproducto, ni el cramo, ni el producto, ni ?flow= abren el flujo nuevo.
  if (PROVEEDOR_CPRODUCTOS.size === 0) return false;
  const ssoCproducto = resolveSsoCproducto();
  if (PROVEEDOR_CPRODUCTOS.has(ssoCproducto)) return true;
  // Si el SSO declara otro cproducto explícito distinto, no usar el fallback por cramo=51.
  if (!ssoCproducto) {
    const ssoCramo = resolveSsoCramo();
    if (ssoCramo != null && PROVEEDOR_CPRODUCTOS.has(String(ssoCramo))) return true;
  }
  if (PROVEEDOR_PRODUCTS.has(getProductId())) return true;
  if (isCombinadoFamiliar()) return true;
  if (!import.meta.env.DEV) return false;
  try {
    const flow = (new URLSearchParams(window.location.search).get('flow') || '').toLowerCase();
    return flow === 'proveedor' || flow === 'plan-proveedor' || flow === 'proveedores' || flow === 'combinado_familiar';
  } catch {
    return false;
  }
}

/** Solo desarrollo local: selector manual de flujo (no se compila en QA/producción). */
function DevApp() {
  const [flow, setFlow] = useState<FlowType>(isProveedorFlow() ? 'proveedor' : 'rcv');
  const app = {
    proveedor: <ProveedorPlansApp />,
    exelixi: <ExelixiCatalogPlansApp />,
    funerario: <FuneralPlansApp />,
    rcv: <RcvPlansApp />,
  }[flow];
  return (
    <>
      {app}
      <DevFlowSwitcher currentFlow={flow} onSelectFlow={setFlow} />
    </>
  );
}

/**
 * Enrutador por producto — RCV, funerario/vida/AP, patrimoniales y catálogo Exélixi en apps aisladas.
 * Plan proveedor / Combinado Familiar: solo si VITE_LAMUNDIAL_PRODUCTOS_PROVEEDOR esta activa.
 * El flujo La Mundial no importa lógica del catálogo Exélixi.
 * Productos personas (wizard FuneralPlansApp): funerario (57), vida (76), ap (78), ap79 (79).
 */
/**
 * En flujo encadenado (sid) el producto (rcv | funerario | ...) lo fija el bridge al hidratar la sesión.
 * Antes de eso sessionStorage puede traer el producto de una emisión anterior en la misma pestaña
 * (p. ej. Funerario y luego RCV en Sis2000): se espera la hidratación para no abrir la app equivocada.
 */
function useProductoListo(): boolean {
  const [listo, setListo] = useState(() => !window.__bridge?.active);
  useEffect(() => {
    if (listo) return;
    let vigente = true;
    const marcar = () => { if (vigente) setListo(true); };
    const respaldo = window.setTimeout(marcar, 8000);
    Promise.resolve(window.__bridge?.ready).then(marcar, marcar);
    return () => { vigente = false; window.clearTimeout(respaldo); };
  }, [listo]);
  return listo;
}

export default function App() {
  useSessionTokenDelegation();
  // Suscripción granular (primitivo): solo re-renderiza App si cambian cproducto o cramo en metadataCanal,
  // evitando re-renderizar todo el árbol cuando cambian otros campos (ej. funeralSubmissionId, cproductor).
  useWizardStore((s) => {
    const meta = s.metadataCanal as Record<string, unknown> | null | undefined;
    return `${String(meta?.cproducto ?? '').trim()}|${String(meta?.cramo ?? '').trim()}`;
  });
  const productoListo = useProductoListo();
  if (!productoListo) return null;
  // Emitir RCV desde cotización de SysIP: solo si el token trae cotizacionID; sin él, todo sigue igual.
  if (isRcvCotizacionFlow()) return <RcvCotizacionApp />;
  if (import.meta.env.DEV && new URLSearchParams(window.location.search).has('devflow')) return <DevApp />;
  if (isExelixiCatalogFlow()) return <ExelixiCatalogPlansApp />;
  if (isProveedorFlow()) return <ProveedorPlansApp />;
  if (isFunerarioLike()) return <FuneralPlansApp />;
  if (isPatrimoniales()) return <PatrimonialPlansApp />;
  return <RcvPlansApp />;
}
