import { createElement, useEffect, useRef, useState, type ReactNode } from 'react';
import { FuneralHealthModal } from '../features/plans/FuneralHealthModal';
import { useWizardStore } from '../store/wizardStore';
import { fetchFuneralHealthQuestions, saveFuneralHealthAnswers, type HealthQuestion } from '../lib/api';
import { FREC_LABELS, getSessionId } from '../lib/personas-health';
import {
  consultarCuestionario,
  estadoCuestionario,
  cproductoConsultable,
  cuestionarioExtra,
  insuredsParaCuestionario,
} from '../lib/cuestionario-optin';

export type ContinuarConExtra = (extra?: Record<string, unknown>) => void | Promise<void>;

interface Opts {
  cplan?: string;
  cproducto?: string;
  cramo?: number;
  /** false = el flujo no usa cuestionario (cotizador, tarjeta pública, Exélixi…). */
  enabled: boolean;
  frecuencia?: string;
}

/**
 * Cuestionario opt-in para RCV / cotización RCV / patrimoniales. Se consulta en silencio al elegir plan;
 * si el producto no está configurado en el panel (o la consulta falla o tarda), `gate` llama directo a
 * `continuar()` y el flujo queda igual que siempre. Si está configurado, abre el modal y al confirmar
 * guarda las respuestas y llama a `continuar({ cuestionario })`. Nunca muestra ni insinúa la prima.
 */
export function useCuestionarioOptIn({ cplan, cproducto, cramo, enabled, frecuencia }: Opts) {
  const { selectedPlan, tomador, asegurado, sameInsured } = useWizardStore();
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
      setOpen(false);
      continuarRef.current = null;
      await continuar(cuestionarioExtra(consulta, byInsured));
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
