/** Visibilidad de canal (nest-api GET /canal/visibility). */
import { isBridgeChained } from './bridge-session';
import {
  collectSsoMetadataFromAllTokens,
  readMarketplaceActorSnapshot,
} from './sso-metadata';

export type MetodoPagoExelixi =
  | 'mobile'
  | 'otp'
  | 'domiciliacion'
  | 'mobile_bancamiga'
  | 'ubii';

export type TipoEmisionCanal =
  | 'emit'
  | 'emit_pay'
  | 'emit_libre_pago'
  | 'emit_convenio'
  | 'emit_garage_plus';

export interface CanalVisibilityUi {
  mostrarPasoPago: boolean;
  requierePagoVerificado: boolean;
  metodosPago: MetodoPagoExelixi[];
  planesPermitidos: string[];
}

export interface CanalVisibility {
  centidad: string;
  citem: string;
  ccanalalt?: number | null;
  cscanalalt?: number | null;
  cproducto?: string;
  cramo?: number;
  tipoEmision: TipoEmisionCanal | string | null;
  tipoPago: string[];
  planes: Array<{
    cplan: string;
    cramo: number;
    xplan?: string;
    cproducto?: string;
  }>;
  ui: CanalVisibilityUi;
}

export function resolveCanalMetadata(
  metadataCanal?: Record<string, unknown> | null,
): Record<string, unknown> | null {
  const fromTokens = collectSsoMetadataFromAllTokens();
  const snapshot = readMarketplaceActorSnapshot();
  const merged = {
    ...snapshot,
    ...fromTokens,
    ...(metadataCanal || {}),
  };
  return Object.keys(merged).length > 0 ? merged : null;
}

export function resolveCcanalaltFromMetadata(
  metadata: Record<string, unknown> | null | undefined,
): number | null {
  if (!metadata) return null;
  const raw = metadata.ccanalalt_in ?? metadata.ccanalalt;
  if (raw == null || raw === '') return null;
  const n = parseInt(String(raw), 10);
  return Number.isFinite(n) ? n : null;
}

export function resolveEntityFromMetadata(
  metadata: Record<string, unknown> | null | undefined,
): { centidad: string; citem: string } | null {
  if (!metadata) return null;

  const centidad = metadata.centidad != null
    ? String(metadata.centidad).trim().toUpperCase()
    : '';
  const citemRaw = metadata.citem
    ?? (centidad === 'P' ? metadata.cproductor : null)
    ?? (centidad === 'C' ? (metadata.ccanalalt_in ?? metadata.ccanalalt) : null);
  const citem = citemRaw != null && citemRaw !== '' ? String(citemRaw).trim() : '';

  if (centidad && citem) {
    return { centidad, citem };
  }

  const ccanalalt = resolveCcanalaltFromMetadata(metadata);
  if (ccanalalt) {
    return { centidad: 'C', citem: String(ccanalalt) };
  }

  const productor = metadata.cproductor;
  const cproducto = metadata.cproducto != null ? String(metadata.cproducto).trim() : '';
  if (productor != null && productor !== '' && cproducto) {
    return { centidad: 'P', citem: String(productor).trim() };
  }

  return null;
}

export function resolveCanalEntity(
  metadataCanal?: Record<string, unknown> | null,
): { centidad: string; citem: string } | null {
  return resolveEntityFromMetadata(resolveCanalMetadata(metadataCanal));
}

export function shouldApplyCanalRules(
  metadataCanal?: Record<string, unknown> | null,
): boolean {
  if (isBridgeChained()) return true;
  return resolveEntityFromMetadata(resolveCanalMetadata(metadataCanal)) != null;
}

export function visibilityMatchesEntity(
  canalVisibility: CanalVisibility | null | undefined,
  entity: { centidad: string; citem: string } | null,
): boolean {
  if (!canalVisibility || !entity) return false;
  const centidad = String(canalVisibility.centidad ?? '').trim().toUpperCase();
  const citem = String(canalVisibility.citem ?? '').trim();
  return centidad === entity.centidad && citem === entity.citem;
}

export function effectiveCanalVisibility(
  canalVisibility: CanalVisibility | null | undefined,
  metadataCanal?: Record<string, unknown> | null,
): CanalVisibility | null | undefined {
  if (!shouldApplyCanalRules(metadataCanal)) return null;
  const entity = resolveEntityFromMetadata(resolveCanalMetadata(metadataCanal));
  if (entity && canalVisibility && !visibilityMatchesEntity(canalVisibility, entity)) {
    return null;
  }
  return canalVisibility;
}

/**
 * Permiso para emitir como pendiente (y generar enlace de pago diferido):
 * paridad con `allowsEmitPending` de Pagos y `allowsEmitPendingServer` del backend.
 */
export function allowsEmitPending(
  canalVisibility: CanalVisibility | null | undefined,
  metadataCanal?: Record<string, unknown> | null,
): boolean {
  const meta = resolveCanalMetadata(metadataCanal);
  if (String(meta?.allowPaymentLink ?? '').trim().toLowerCase() === 'false') {
    return false;
  }

  const origen = String(meta?.origen ?? meta?.source ?? '').trim().toLowerCase();
  const allowPending =
    String(meta?.allowPendingEmission ?? '').trim().toLowerCase() === 'true'
    || String(meta?.allowPaymentLink ?? '').trim().toLowerCase() === 'true';
  const crol = String(meta?.crol ?? '').trim();
  const centidad = String(meta?.centidad ?? '').trim().toUpperCase();
  const cusuario = String(meta?.cusuario ?? '').trim();

  const isBackoffice = origen === 'backoffice';
  const isAdmin = crol === '1' || cusuario === '1' || centidad === 'A';
  const isProductor =
    crol === '5' ||
    crol === '8' ||
    centidad === 'P' ||
    (meta?.cproductor != null &&
      String(meta.cproductor).trim() !== '' &&
      String(meta.cproductor).trim() !== '80080');

  if (isBackoffice || allowPending || isAdmin || isProductor) {
    if (origen === 'marketplace' && !allowPending) {
      return false;
    }
    return true;
  }

  const effective = effectiveCanalVisibility(canalVisibility, metadataCanal);
  if (!effective?.ui) {
    return false;
  }
  return (
    effective.tipoEmision != null
    && !effective.ui.requierePagoVerificado
  );
}

export function shouldRequirePaymentVerification(
  canalVisibility: CanalVisibility | null | undefined,
): boolean | null {
  if (!canalVisibility?.ui) return null;
  if (!canalVisibility.ui.mostrarPasoPago) return false;
  return canalVisibility.ui.requierePagoVerificado;
}

export function shouldShowPaymentStep(
  canalVisibility: CanalVisibility | null | undefined,
): boolean | null {
  if (!canalVisibility?.ui) return null;
  return canalVisibility.ui.mostrarPasoPago;
}

export function labelTipoEmision(tipo: string | null | undefined): string | null {
  switch (tipo) {
    case 'emit': return 'Emisión pendiente';
    case 'emit_pay': return 'Emisión paga';
    case 'emit_libre_pago': return 'Emisión libre pago';
    case 'emit_convenio': return 'Emisión convenio';
    case 'emit_garage_plus': return 'Emisión + Garage Plus';
    default: return null;
  }
}
