/**
 * Cuestionario opt-in en los flujos que no son de personas (RCV, cotización RCV, patrimoniales).
 * Solo se muestra si el producto (cproducto de Sis2000 del plan) está configurado en el panel de
 * scoring. Cualquier otro caso (sin configurar, error o demora de la consulta) sigue EXACTAMENTE
 * como antes: fail-open, sin bloquear ni mostrar nada extra.
 * Sin dependencias de runtime para poder probarlo con `node --test`.
 */
import type { HealthQuestion } from './api';
import { insuredKey, insuredLabel } from './personas-health.ts';

/** Espera máxima de la consulta; pasado este tiempo se sigue sin cuestionario. */
export const CUESTIONARIO_TIMEOUT_MS = 2500;
/** Un fallo no se reintenta durante este tiempo (evita esperar el timeout en cada clic). */
const FALLO_TTL_MS = 30_000;

export type FetchPreguntas = (
  cplan: string,
  cramo: number | undefined,
  cproducto: string,
  opts: { soloProducto: true; timeoutMs: number },
) => Promise<HealthQuestion[]>;

export interface ConsultaCuestionario {
  cplan: string;
  cproducto: string;
  cramo?: number;
}

/** Solo productos con cproducto numérico (Sis2000). 'EMB' (product-builder) o vacío: nunca se consulta. */
export function cproductoConsultable(cproducto: unknown): boolean {
  return /^\d+$/.test(String(cproducto ?? '').trim());
}

interface Entrada { promesa: Promise<HealthQuestion[]>; falloEn?: number; resultado?: HealthQuestion[] }
const cache = new Map<string, Entrada>();

export function limpiarCacheCuestionario(): void {
  cache.clear();
}

/**
 * Preguntas configuradas para el producto. Nunca rechaza: producto no consultable, error, timeout
 * o lista vacía devuelven `[]` (el flujo sigue sin cuestionario). Registra los fallos en consola.
 */
export function consultarCuestionario(
  q: ConsultaCuestionario,
  fetcher: FetchPreguntas,
  opts: { timeoutMs?: number; now?: () => number; log?: (msg: string, err?: unknown) => void } = {},
): Promise<HealthQuestion[]> {
  const cproducto = String(q.cproducto ?? '').trim();
  const cplan = String(q.cplan ?? '').trim();
  if (!cplan || !cproductoConsultable(cproducto)) return Promise.resolve([]);
  const timeoutMs = opts.timeoutMs ?? CUESTIONARIO_TIMEOUT_MS;
  const now = opts.now ?? Date.now;
  const log = opts.log ?? ((m, e) => console.warn(m, e));
  const key = `${cplan}|${cproducto}|${q.cramo ?? ''}`;

  const prev = cache.get(key);
  if (prev && (prev.falloEn === undefined || now() - prev.falloEn < FALLO_TTL_MS)) return prev.promesa;

  const entrada: Entrada = { promesa: Promise.resolve([]) };
  const fallo = (msg: string, err?: unknown): HealthQuestion[] => {
    entrada.falloEn = now();
    log(`[cuestionario-optin] ${msg}; el flujo sigue sin cuestionario`, err);
    return [];
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limite = new Promise<HealthQuestion[]>((resolve) => {
    timer = setTimeout(() => resolve(fallo(`sin respuesta en ${timeoutMs} ms`)), timeoutMs);
  });
  const consulta = Promise.resolve()
    .then(() => fetcher(cplan, q.cramo, cproducto, { soloProducto: true, timeoutMs }))
    .then((qs) => (Array.isArray(qs) ? qs : []))
    .catch((err) => fallo('error al consultar las preguntas', err));
  entrada.promesa = Promise.race([consulta, limite]).finally(() => { if (timer) clearTimeout(timer); });
  entrada.promesa = entrada.promesa.then((qs) => { entrada.resultado = qs; return qs; });
  cache.set(key, entrada);
  return entrada.promesa;
}

export type EstadoCuestionario =
  | { estado: 'listo'; preguntas: HealthQuestion[] }
  | { estado: 'pendiente' }
  | { estado: 'ninguno' };

/**
 * Lo que ya se sabe sin ir a la red: 'listo' (respuesta o fallo reciente en caché), 'pendiente'
 * (consulta en vuelo) o 'ninguno' (nunca consultado o fallo vencido: conviene reconsultar en segundo plano).
 */
export function estadoCuestionario(
  q: ConsultaCuestionario,
  opts: { now?: () => number } = {},
): EstadoCuestionario {
  const cplan = String(q.cplan ?? '').trim();
  const cproducto = String(q.cproducto ?? '').trim();
  if (!cplan || !cproductoConsultable(cproducto)) return { estado: 'listo', preguntas: [] };
  const e = cache.get(`${cplan}|${cproducto}|${q.cramo ?? ''}`);
  if (!e) return { estado: 'ninguno' };
  const now = opts.now ?? Date.now;
  if (e.falloEn !== undefined && now() - e.falloEn >= FALLO_TTL_MS) return { estado: 'ninguno' };
  return e.resultado ? { estado: 'listo', preguntas: e.resultado } : { estado: 'pendiente' };
}

export interface PersonaCuestionario {
  tipoDoc?: string;
  identificacion?: string;
  nombre?: string;
  apellido?: string;
}

/** Asegurados del cuestionario: el tomador y, si es otra persona, el asegurado. */
export function insuredsParaCuestionario(
  tomador: PersonaCuestionario,
  asegurado: PersonaCuestionario | null | undefined,
  sameInsured: boolean,
): Array<{ key: string; label: string }> {
  const personas: PersonaCuestionario[] = [tomador];
  if (!sameInsured && asegurado && String(asegurado.identificacion ?? '').trim()) personas.push(asegurado);
  return personas.map((p, idx) => ({ key: insuredKey(p, idx), label: insuredLabel(p, idx) }));
}

/** Parche que viaja al siguiente módulo (`__bridgeAdvance(extra)` / `extraState` del link diferido). */
export function cuestionarioExtra(
  q: ConsultaCuestionario,
  healthAnswersByInsured: Record<string, Record<string, unknown>>,
): Record<string, unknown> {
  return {
    cuestionario: {
      cproducto: q.cproducto,
      cramo: q.cramo,
      cplan: q.cplan,
      healthAnswersByInsured,
      completado: true,
    },
  };
}
