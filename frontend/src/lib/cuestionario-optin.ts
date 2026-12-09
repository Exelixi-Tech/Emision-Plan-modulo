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

/* ───────────── Scoring (semáforo, bloqueo y mesa técnica) al confirmar el cuestionario ───────────── */

export type FlujoScoring = 'rcv' | 'rcv-cotizacion' | 'patrimoniales';

export interface RespuestaScoring {
  verdict?: string;
  sinCuestionario?: boolean;
  submission?: { id: string; estado?: string; scoreTotal?: number } | null;
  scoring?: { total?: number; verdict?: string; verdictMessage?: string };
  message?: string;
}

/** Error normalizado del POST /scoring/submissions (sin depender de axios). */
export interface ErrorScoring {
  status?: number;
  code?: string;
  message?: string;
  /** Sin respuesta del servidor (red, timeout). */
  sinRespuesta?: boolean;
  /** El cliente cortó la espera: el servidor pudo haber registrado la solicitud. Nunca se deja seguir. */
  timeout?: boolean;
}

export type ResultadoScoring =
  | { accion: 'continuar'; submissionId?: string }
  /** Amarillo/rojo/rechazo: no avanza. `lock` = solicitud en mesa técnica (bloquea el resto de la sesión). */
  | { accion: 'bloquear'; mensaje: string; lock?: { id: string; verdict: string; scoreTotal: number } }
  /** El servidor respondió con un error al registrar: no avanza, pero el cliente puede reintentar. */
  | { accion: 'reintentar'; mensaje: string };

export const MENSAJE_MESA = 'Un técnico revisará tu solicitud antes de continuar.';

/**
 * Decide qué hace el flujo tras evaluar el cuestionario. Fail-open: sin respuesta del servidor (red caída)
 * o con un servidor que aún no tiene la ruta (404) el flujo sigue como si no hubiera cuestionario.
 * Los textos nunca mencionan la prima.
 */
export async function resolverScoring(enviar: () => Promise<RespuestaScoring>): Promise<ResultadoScoring> {
  try {
    const r = await enviar();
    const verdict = r.verdict ?? r.scoring?.verdict;
    if (r.sinCuestionario || !verdict || verdict === 'emit') {
      return { accion: 'continuar', submissionId: r.submission?.id };
    }
    return {
      accion: 'bloquear',
      mensaje: r.scoring?.verdictMessage || r.message || MENSAJE_MESA,
      ...(r.submission?.id
        ? { lock: { id: r.submission.id, verdict, scoreTotal: Number(r.scoring?.total ?? r.submission.scoreTotal ?? 0) } }
        : {}),
    };
  } catch (e) {
    const err = e as ErrorScoring;
    if (err.timeout) {
      return { accion: 'reintentar', mensaje: 'La solicitud tardó más de lo esperado. Intenta de nuevo en unos segundos.' };
    }
    if (err.sinRespuesta || err.status === 404 || err.status === undefined) {
      console.warn('[cuestionario-optin] scoring sin respuesta; el flujo sigue', e);
      return { accion: 'continuar' };
    }
    if (err.code === 'HEALTH_BLOCKED') {
      // Candado de sesión: no se reabre el modal para cambiar las respuestas.
      return {
        accion: 'bloquear',
        mensaje: err.message || 'Según tus respuestas, la solicitud no puede continuar en línea.',
        lock: { id: 'bloqueado', verdict: 'blocked', scoreTotal: 0 },
      };
    }
    if (err.code === 'FUNERAL_SUBMISSION_EXISTS') {
      return { accion: 'bloquear', mensaje: err.message || MENSAJE_MESA };
    }
    return { accion: 'reintentar', mensaje: err.message || 'No pudimos registrar tu solicitud. Intenta de nuevo.' };
  }
}

/**
 * Parche que viaja a Pagos/emisión. Pagos solo deja pasar `rcv` y `metadataCanal` (lista blanca), por eso en
 * RCV y patrimoniales el cuestionario va también dentro de `rcv`. La cotización RCV no lo necesita.
 */
export function extraConScoring(
  base: Record<string, unknown>,
  flujo: FlujoScoring,
  estado: { rcv?: Record<string, unknown> | null; metadataCanal?: Record<string, unknown> | null },
  submissionId?: string,
): Record<string, unknown> {
  const extra: Record<string, unknown> = { ...base };
  if (flujo !== 'rcv-cotizacion') {
    extra.rcv = { ...(estado.rcv ?? {}), cuestionario: base.cuestionario };
  }
  if (submissionId) extra.metadataCanal = { ...(estado.metadataCanal ?? {}), funeralSubmissionId: submissionId };
  return extra;
}
