import { createElement, useEffect, useRef, useState, type ReactNode } from 'react';
import { FuneralHealthModal } from '../features/plans/FuneralHealthModal';
import { useWizardStore } from '../store/wizardStore';
import { fetchFuneralHealthQuestions, saveFuneralHealthAnswers, submitScoringFlujo, type HealthQuestion } from '../lib/api';
import { toast } from '../store/toastStore';
import { FREC_LABELS, getSessionId } from '../lib/personas-health';
import {
  consultarCuestionario,
  estadoCuestionario,
  cproductoConsultable,
  cuestionarioExtra,
  extraConScoring,
  insuredsParaCuestionario,
  resolverScoring,
  MENSAJE_MESA,
  type FlujoScoring,
} from '../lib/cuestionario-optin';



function leerLockSesion() {
  try {
    const raw = sessionStorage.getItem(`emision_funeral_submission:${getSessionId()}`);
    return raw ? (JSON.parse(raw) as { id: string; sessionId: string; verdict: string; message?: string }) : null;
  } catch {
    return null;
  }
}

export type ContinuarConExtra = (extra?: Record<string, unknown>) => void | Promise<void>;

interface Opts {
  cplan?: string;
  cproducto?: string;
  cramo?: number;
  /** false = el flujo no usa cuestionario (cotizador, tarjeta pública, Exélixi…). */
  enabled: boolean;
  frecuencia?: string;
  /** Flujo para el semáforo/bloqueo/mesa técnica del servidor al confirmar el cuestionario. */
  flujo: FlujoScoring;
}

/**
 * Cuestionario opt-in para RCV / cotización RCV / patrimoniales. Se consulta en silencio al elegir plan;
 * si el producto no está configurado en el panel (o la consulta falla o tarda), `gate` llama directo a
 * `continuar()` y el flujo queda igual que siempre. Si está configurado, abre el modal y al confirmar
 * guarda las respuestas, las evalúa en el servidor (semáforo, bloqueo, mesa técnica) y, si
 * puede seguir, llama a `continuar({ cuestionario })`. Nunca muestra ni insinúa la prima.
 */
export function useCuestionarioOptIn({ cplan, cproducto, cramo, enabled, frecuencia, flujo }: Opts) {
  const { selectedPlan, tomador, asegurado, sameInsured, funeralSubmission, setFuneralSubmission } = useWizardStore();
  const activo = enabled && Boolean(cplan) && cproductoConsultable(cproducto);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const enCurso = useRef(false);
  const [questions, setQuestions] = useState<HealthQuestion[]>([]);
  const continuarRef = useRef<ContinuarConExtra | null>(null);

  const [consultaGate, setConsultaGate] = useState<{ cplan: string; cproducto: string; cramo?: number } | null>(null);
  const consulta = consultaGate ?? { cplan: String(cplan ?? ''), cproducto: String(cproducto ?? ''), cramo };
  const consultar = (c = consulta) => consultarCuestionario(c, fetchFuneralHealthQuestions);

  // Prefetch silencioso: sin spinner ni cambios visibles. Los fallos solo quedan en consola.
  useEffect(() => {
    if (activo) void consultar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activo, cplan, cproducto, cramo]);

  /**
   * `override`: para flujos donde el plan se conoce justo antes de avanzar (cotización RCV) y el
   * estado de React aún no se actualizó.
   */
  async function gate(
    continuar: ContinuarConExtra,
    override?: { cplan?: string; cramo?: number },
    /** true = el flujo ya está en "busy" (cotización RCV): se puede esperar la consulta (máx. 2,5 s). */
    esperar = false,
  ): Promise<void> {
    const c = override
      ? { cplan: String(override.cplan ?? ''), cproducto: String(cproducto ?? ''), cramo: override.cramo ?? cramo }
      : consulta;
    if (!enabled || !c.cplan || !cproductoConsultable(c.cproducto)) return continuar();
    if (enCurso.current) return; // reentrada mientras se espera la consulta: se ignora
    // Solicitud ya enviada a mesa técnica en esta sesión (amarillo/rojo): no se avanza ni se responde de nuevo.
    const lock = funeralSubmission ?? leerLockSesion();
    if (lock && lock.verdict !== 'emit' && lock.sessionId === getSessionId()) {
      toast.warning('Solicitud en revisión', lock.message || MENSAJE_MESA, 9000);
      return;
    }
    let qs: HealthQuestion[];
    const st = estadoCuestionario(c);
    if (st.estado === 'listo') {
      qs = st.preguntas;
    } else if (st.estado === 'pendiente' || esperar) {
      enCurso.current = true;
      setChecking(true);
      try { qs = await consultar(c); } finally { enCurso.current = false; setChecking(false); }
    } else {
      // Sin dato (nunca consultado o fallo vencido): nunca se espera en el clic; se reintenta en segundo plano.
      void consultar(c);
      return continuar();
    }
    if (qs.length === 0) return continuar();
    if (override) setConsultaGate(c);
    continuarRef.current = continuar;
    setQuestions(qs);
    setOpen(true);
  }

  async function handleConfirm(byInsured: Record<string, Record<string, unknown>>) {
    const continuar = continuarRef.current;
    if (!continuar) return;
    setSaving(true);
    try {
      try {
        await saveFuneralHealthAnswers(
          {
            sessionId: getSessionId(),
            cplan: consulta.cplan,
            cramo,
            cproducto: consulta.cproducto,
            tomadorRif: `${tomador.tipoDoc}-${tomador.identificacion}`,
            planName: selectedPlan?.name,
            answers: { byInsured },
          },
          { timeoutMs: 3000 },
        );
      } catch (err) {
        // El guardado local no bloquea: las respuestas viajan igual en el estado del flujo.
        console.warn('[cuestionario-optin] no se pudieron guardar las respuestas; se continúa', err);
      }
      const st = useWizardStore.getState();
      const sessionId = getSessionId();
      const resultado = await resolverScoring(() => submitScoringFlujo({
        flujo,
        sessionId,
        cplan: consulta.cplan,
        cproducto: consulta.cproducto,
        cramo: consulta.cramo ?? cramo,
        tomador: st.tomador as unknown as Record<string, unknown>,
        asegurado: st.asegurado as unknown as Record<string, unknown> | null,
        sameInsured: st.sameInsured,
        selectedPlan: st.selectedPlan as unknown as Record<string, unknown> | null,
        quote: st.quote as unknown as Record<string, unknown> | null,
        ...(flujo === 'patrimoniales'
          ? { patrimoniales: st.patrimoniales as unknown as Record<string, unknown> }
          : { vehicle: st.vehicle as unknown as Record<string, unknown> }),
        rcv: st.rcv as unknown as Record<string, unknown> | null,
        metadataCanal: st.metadataCanal as unknown as Record<string, unknown> | null,
        answers: { byInsured },
        priorSubmission: st.funeralSubmission
          ? { id: st.funeralSubmission.id, sessionId: st.funeralSubmission.sessionId, verdict: st.funeralSubmission.verdict }
          : null,
      }));
      if (resultado.accion !== 'continuar') {
        setOpen(false);
        continuarRef.current = null;
        if (resultado.accion === 'reintentar') {
          // El modal sigue cerrado pero el flujo no avanza: al pulsar Continuar se vuelve a abrir.
          toast.error('No pudimos registrar tu solicitud', resultado.mensaje, 9000);
          return;
        }
        if (resultado.lock) {
          const lock = {
            ...resultado.lock, sessionId, cplan: consulta.cplan, message: resultado.mensaje,
            createdAt: new Date().toISOString(),
          };
          setFuneralSubmission(lock);
          try { sessionStorage.setItem(`emision_funeral_submission:${sessionId}`, JSON.stringify(lock)); } catch { /* ignore */ }
          try { await window.__bridge?.save?.(); } catch { /* ignore */ }
        }
        toast.warning(resultado.lock && resultado.lock.verdict !== 'blocked' ? 'Solicitud enviada' : 'Cuestionario', resultado.mensaje, 9000);
        return;
      }
      setOpen(false);
      continuarRef.current = null;
      await continuar(extraConScoring(
        cuestionarioExtra(consulta, byInsured), flujo,
        { rcv: st.rcv as unknown as Record<string, unknown>, metadataCanal: st.metadataCanal as unknown as Record<string, unknown> },
        resultado.submissionId,
      ));
    } finally {
      setSaving(false);
    }
  }

  const modal: ReactNode =
    open && selectedPlan
      ? createElement(FuneralHealthModal, {
          open,
          plan: selectedPlan,
          quote: null, // la prima no se muestra ni se relaciona con el cuestionario
          frecuenciaLabel: FREC_LABELS[frecuencia ?? 'A'] ?? 'Pago anual',
          questions,
          loadingQuestions: false,
          insureds: insuredsParaCuestionario(tomador, asegurado, sameInsured),
          saving,
          onClose: () => { if (!saving) setOpen(false); },
          onConfirm: (byInsured: Record<string, Record<string, unknown>>) => { void handleConfirm(byInsured); },
        })
      : null;

  return { gate, modal, checking };
}
