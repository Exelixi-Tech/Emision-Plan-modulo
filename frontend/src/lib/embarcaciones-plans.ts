import type { RecaudoAdicionalDocKey, RecaudoAdicionalFile } from '../types';

export const EMBARCACIONES_PRIMA_RECAUDOS_UMBRAL_USD = 200;

export interface RecaudoAdicionalSlot {
  key: RecaudoAdicionalDocKey;
  label: string;
  description: string;
}

export const EMBARCACIONES_RECAUDOS_MAYOR_200: readonly RecaudoAdicionalSlot[] = [
  {
    key: 'recibo_servicio',
    label: 'Copia de recibo de servicio público',
    description: 'Luz, agua, teléfono o internet vigente',
  },
  {
    key: 'referencia_bancaria',
    label: 'Referencia bancaria vigente',
    description: 'Emitida recientemente a nombre del tomador',
  },
  {
    key: 'declaracion_islr',
    label: 'Última declaración de ISLR',
    description: 'Copia de la última declaración del Impuesto Sobre la Renta',
  },
];

export type EmbarcacionUsoCategoria = 'recreo' | 'comercial';

export function resolveEmbarcacionUsoCategoria(
  uso?: string | null,
): EmbarcacionUsoCategoria | null {
  const normalized = String(uso ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();

  if (!normalized) return null;
  if (normalized.includes('recreo') || normalized.includes('deportiv')) {
    return 'recreo';
  }
  if (
    normalized.includes('comercial')
    || normalized.includes('carga')
    || normalized.includes('pasajer')
  ) {
    return 'comercial';
  }
  return null;
}

export function filterEmbarcacionesPlansByUso<
  T extends { cplan?: string; name?: string; desc?: string },
>(plans: T[], uso?: string | null): T[] {
  const categoria = resolveEmbarcacionUsoCategoria(uso);
  if (!categoria) return plans;

  const filtered = plans.filter((plan) => {
    const code = String(plan.cplan ?? '').trim();
    const text = `${plan.name ?? ''} ${plan.desc ?? ''}`.toLowerCase();
    if (categoria === 'recreo') {
      return /^ER\d/i.test(code) || text.includes('recreo');
    }
    return /^EC\d/i.test(code) || text.includes('comercial');
  });

  return filtered.length > 0 ? filtered : plans;
}

export function requiresEmbarcacionesExtraDocs(
  isEmbarcaciones: boolean,
  primaAnualUsd?: number | null,
): boolean {
  if (!isEmbarcaciones) return false;
  const amount = Number(primaAnualUsd);
  return Number.isFinite(amount) && amount > EMBARCACIONES_PRIMA_RECAUDOS_UMBRAL_USD;
}

export function getMissingEmbarcacionesExtraDocs(
  recaudos?: Partial<Record<RecaudoAdicionalDocKey, RecaudoAdicionalFile>> | null,
): RecaudoAdicionalDocKey[] {
  return EMBARCACIONES_RECAUDOS_MAYOR_200
    .filter((item) => {
      const url = recaudos?.[item.key]?.url;
      return typeof url !== 'string' || url.trim() === '';
    })
    .map((item) => item.key);
}
