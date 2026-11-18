import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  X, ShieldCheck, ClipboardList, Loader2, AlertCircle, Check,
} from 'lucide-react';
import type { Plan, PolicyQuote } from '../../types';
import type { HealthQuestion } from '../../lib/api';
import { Textarea, Select } from '../../components/ui/FormField';
import { Button } from '../../components/ui/Button';

export type HealthInsuredTab = { key: string; label: string };

interface Props {
  open: boolean;
  plan: Plan;
  quote: PolicyQuote | null;
  frecuenciaLabel: string;
  questions: HealthQuestion[];
  loadingQuestions: boolean;
  insureds: HealthInsuredTab[];
  initialByInsured?: Record<string, Record<string, unknown>>;
  saving: boolean;
  onClose: () => void;
  onConfirm: (byInsured: Record<string, Record<string, unknown>>) => void;
}

function isVisible(q: HealthQuestion, answers: Record<string, unknown>): boolean {
  if (!q.showIf?.field) return true;
  const actual = answers[q.showIf.field];
  const expected = q.showIf.equals;
  // Boolean (incl. "true"/"false" desde JSON/config)
  if (expected === true || expected === false || expected === 'true' || expected === 'false') {
    const want = expected === true || expected === 'true';
    return actual === want;
  }
  // Selección múltiple: la hija aparece si la opción está entre las marcadas.
  if (Array.isArray(actual)) return actual.map(String).includes(String(expected));
  return String(actual ?? '') === String(expected);
}

function requiresYes(q: HealthQuestion): boolean {
  if (q.type !== 'boolean') return false;
  if (q.blockIfFalse === true) return true;
  return q.id === 'aceptaTerminos';
}

function validateAnswers(
  questions: HealthQuestion[],
  answers: Record<string, unknown>,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const q of questions) {
    if (!isVisible(q, answers)) continue;
    const val = answers[q.id];
    // Todas las preguntas visibles son obligatorias (pedido 18-nov-2026): sin respuestas por defecto.
    if (q.type === 'boolean') {
      if (typeof val !== 'boolean') {
        errors[q.id] = 'Responde Sí o No.';
      } else if (requiresYes(q) && val !== true) {
        errors[q.id] = q.blockReason || 'Debes responder Sí para continuar.';
      }
      continue;
    }
    // Lista sin opciones configuradas: no se puede responder, así que no bloquea al cliente.
    if ((q.type === 'select' || q.type === 'multi_select') && !(q.options ?? []).length) continue;
    if (q.type === 'text') {
      if (!String(val ?? '').trim()) errors[q.id] = 'Este campo es obligatorio';
    } else if (q.type === 'select') {
      if (!String(val ?? '').trim()) errors[q.id] = 'Selecciona una opción';
    } else if (q.type === 'multi_select') {
      const picked = Array.isArray(val) ? val : [];
      if (picked.length === 0) errors[q.id] = 'Selecciona al menos una opción';
    }
  }
  return errors;
}

function toggleMultiAnswer(
  current: unknown,
  value: string,
  checked: boolean,
): string[] {
  const list = Array.isArray(current) ? [...current.map(String)] : [];
  if (checked) {
    if (!list.includes(value)) list.push(value);
  } else {
    return list.filter((v) => v !== value);
  }
  return list;
}

function joinInsuredNames(names: string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} y ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;
}

function isInsuredReady(
  questions: HealthQuestion[],
  answers: Record<string, unknown>,
): boolean {
  return Object.keys(validateAnswers(questions, answers)).length === 0;
}

function questionCardClass(hasError: boolean, filled: boolean): string {
  const ring = hasError ? 'ring-1 ring-rose-300' : '';
  const tone = filled
    ? 'bg-gradient-to-br from-indigo-50 to-violet-50 border border-indigo-200/70'
    : 'bg-slate-50 border border-slate-200';
  return `rounded-2xl p-4 ${tone} ${ring}`;
}

export function FuneralHealthModal({
  open,
  plan,
  quote,
  frecuenciaLabel,
  questions,
  loadingQuestions,
  insureds,
  initialByInsured,
  saving,
  onClose,
  onConfirm,
}: Props) {
  const tabs = insureds.length > 0 ? insureds : [{ key: 'aseg-0', label: 'Asegurado' }];
  const [activeKey, setActiveKey] = useState(tabs[0].key);
  const [byInsured, setByInsured] = useState<Record<string, Record<string, unknown>>>({});
  const [visited, setVisited] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    const next: Record<string, Record<string, unknown>> = {};
    for (const t of tabs) {
      next[t.key] = { ...(initialByInsured?.[t.key] ?? {}) };
    }
    setByInsured(next);
    setActiveKey(tabs[0].key);
    setVisited({ [tabs[0].key]: true });
    setErrors({});
  }, [open, plan.cplan, initialByInsured, tabs.map((t) => t.key).join('|')]);

  const answers = byInsured[activeKey] ?? {};
  const liveErrors = useMemo(
    () => validateAnswers(questions, answers),
    [questions, answers],
  );

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose, saving]);

  const visibleQuestions = useMemo(
    () => questions.filter((q) => isVisible(q, answers)),
    [questions, answers],
  );

  if (!open) return null;

  const setAnswer = (id: string, value: unknown) => {
    setByInsured((prev) => {
      const current = { ...(prev[activeKey] ?? {}), [id]: value };
      for (const q of questions) {
        if (q.showIf?.field === id && !isVisible(q, current)) {
          delete current[q.id];
        }
      }
      return { ...prev, [activeKey]: current };
    });
    setErrors((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const handleSubmit = () => {
    const filled: Record<string, Record<string, unknown>> = {};
    for (const t of tabs) {
      filled[t.key] = { ...(byInsured[t.key] ?? {}) };
      const nextErrors = validateAnswers(questions, filled[t.key]);
      const pending = !visited[t.key] || Object.keys(nextErrors).length > 0;
      if (pending) {
        setByInsured(filled);
        setActiveKey(t.key);
        setVisited((prev) => ({ ...prev, [t.key]: true }));
        setErrors(nextErrors);
        return;
      }
    }
    onConfirm(filled);
  };

  const activeIdx = Math.max(0, tabs.findIndex((t) => t.key === activeKey));
  const pendingTabs = tabs.filter((t) => {
    if (!visited[t.key]) return true;
    return !isInsuredReady(questions, byInsured[t.key] ?? {});
  });
  const pendingNames = joinInsuredNames(pendingTabs.map((t) => t.label));

  const modal = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="health-modal-title"
      className="fixed inset-0 z-[120] flex items-stretch sm:items-center justify-center p-0 sm:p-3"
    >
      <div
        className="absolute inset-0 bg-[#091133]/55 backdrop-blur-sm"
        onClick={saving ? undefined : onClose}
        aria-hidden
      />

      <div className="relative w-full sm:max-w-2xl h-[100dvh] sm:h-[min(88dvh,40rem)] min-h-0 flex flex-col bg-white rounded-none sm:rounded-3xl shadow-[0_32px_80px_-20px_rgba(9,17,51,0.45)] overflow-hidden animate-spring-in">
        {/* Header */}
        <div className="shrink-0 flex items-start justify-between gap-3 px-4 sm:px-6 pt-[max(0.75rem,env(safe-area-inset-top))] sm:pt-5 pb-3 border-b border-slate-100 bg-gradient-to-br from-indigo-50/80 via-white to-white">
          <div className="min-w-0">
            <p className="text-[0.62rem] font-black tracking-[0.22em] uppercase text-fuchsia-500 mb-0.5 inline-flex items-center gap-1.5">
              <ClipboardList size={11} />
              Confirmación · Salud
            </p>
            <h2 id="health-modal-title" className="font-display text-lg sm:text-2xl font-black text-slate-900 leading-tight">
              Cuestionario de salud
            </h2>
            <p className="hidden [@media(min-height:700px)]:block text-xs text-slate-500 mt-1 leading-relaxed">
              Declara la salud de cada asegurado. En Sí/No, si no marcas el interruptor cuenta como No.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="flex-shrink-0 w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-white border border-slate-200 grid place-items-center text-slate-500 hover:text-slate-800 hover:border-slate-300 transition-colors disabled:opacity-40 touch-manipulation"
            aria-label="Cerrar cuestionario y volver al plan"
          >
            <X size={16} />
          </button>
        </div>

        {/* Plan preview */}
        <div className="shrink-0 px-4 sm:px-6 py-2.5 sm:py-3 bg-slate-50/80 border-b border-slate-100">
          <div className="rounded-xl sm:rounded-2xl border border-indigo-100 bg-white px-3 py-2.5 sm:p-4 shadow-sm">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[0.6rem] font-black uppercase tracking-wider text-indigo-500">
                  Plan confirmado
                </p>
                <p className="font-display font-black text-slate-900 text-sm sm:text-lg leading-tight truncate">{plan.name}</p>
                <p className="text-[0.7rem] sm:text-xs text-slate-500 truncate">{frecuenciaLabel}</p>
              </div>
              {quote && (
                <div className="text-right shrink-0">
                  <p className="text-xl sm:text-2xl font-display font-black gradient-text-indigo tabular-nums">
                    ${quote.mprimaext.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </p>
                  <p className="text-[0.6rem] text-slate-500 font-semibold uppercase">Prima</p>
                </div>
              )}
            </div>
          </div>
        </div>

        {tabs.length > 0 && (
          <div className="shrink-0 px-4 sm:px-6 pt-2.5 pb-1">
            <p className="text-[0.65rem] font-bold text-slate-500 mb-1.5">
              Asegurado {activeIdx + 1} de {tabs.length}
            </p>
            <div className="flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
              {tabs.map((t) => {
                const ready = visited[t.key] && isInsuredReady(questions, byInsured[t.key] ?? {});
                return (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => {
                      setActiveKey(t.key);
                      setVisited((prev) => ({ ...prev, [t.key]: true }));
                      setErrors({});
                    }}
                    className={`shrink-0 max-w-[13rem] truncate px-3 py-1.5 rounded-full text-xs font-bold border inline-flex items-center gap-1.5 transition-colors ${activeKey === t.key
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : ready
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:border-emerald-300'
                          : 'bg-amber-50 text-amber-800 border-amber-200 hover:border-amber-300'
                      }`}
                  >
                    {ready ? <Check size={12} strokeWidth={2.6} /> : <AlertCircle size={12} strokeWidth={2.4} />}
                    {t.label}
                  </button>
                );
              })}
            </div>
            {questions.length > 0 && tabs.length > 1 && (
              pendingTabs.length > 0 ? (
                <p className="mt-2 text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 leading-relaxed">
                  Falta responder las preguntas de {pendingNames}.
                </p>
              ) : (
                <p className="mt-2 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 leading-relaxed">
                  Los {tabs.length} asegurados ya respondieron el cuestionario.
                </p>
              )
            )}
          </div>
        )}

        {/* Questions — único tramo con scroll; header/footer fijos */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain touch-pan-y px-4 sm:px-6 py-3 sm:py-4 space-y-3">
          {loadingQuestions ? (
            <div className="flex flex-col items-center justify-center py-12 gap-3 text-slate-500">
              <Loader2 size={28} className="animate-spin text-indigo-500" />
              <p className="text-sm font-medium">Cargando preguntas del plan…</p>
            </div>
          ) : visibleQuestions.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 gap-2 text-slate-500">
              <AlertCircle size={24} className="text-amber-500" />
              <p className="text-sm font-medium">No hay preguntas configuradas para este plan.</p>
            </div>
          ) : (
            visibleQuestions.map((q, idx) => {
              const nested = Boolean(q.showIf?.field);
              const err = errors[q.id] || (answers[q.id] !== undefined ? liveErrors[q.id] : undefined);
              const label = (q.label || '').trim() || 'Pregunta';
              return (
                <div
                  key={q.id}
                  className={`animate-fade-in ${nested ? 'pl-3 sm:pl-5 border-l-2 border-violet-200' : ''}`}
                  style={{ animationDelay: `${idx * 40}ms` }}
                >
                  {q.type === 'boolean' ? (
                    <div className={questionCardClass(Boolean(err), typeof answers[q.id] === 'boolean')}>
                      <p className="font-bold text-sm text-slate-700 leading-snug">{label} *</p>
                      {q.description && (
                        <p className="mt-1 text-[0.78rem] leading-relaxed text-slate-500">{q.description}</p>
                      )}
                      <div className="mt-3 grid grid-cols-2 gap-2" role="radiogroup" aria-label={label}>
                        {([true, false] as const).map((v) => {
                          const picked = answers[q.id] === v;
                          return (
                            <button
                              key={String(v)}
                              type="button"
                              role="radio"
                              aria-checked={picked}
                              onClick={() => setAnswer(q.id, v)}
                              className={`rounded-xl border px-3 py-2.5 text-sm font-semibold transition-colors ${picked
                                  ? 'border-indigo-500 bg-indigo-600 text-white'
                                  : 'border-slate-200 bg-white text-slate-700 hover:border-indigo-200'
                                }`}
                            >
                              {v ? 'Sí' : 'No'}
                            </button>
                          );
                        })}
                      </div>
                      {err && <p className="text-xs text-rose-500 font-medium mt-1.5">{err}</p>}
                    </div>
                  ) : q.type === 'text' ? (
                    <div className={questionCardClass(Boolean(err), Boolean(String(answers[q.id] ?? '').trim()))}>
                      <p className="font-bold text-sm text-slate-700 leading-snug">
                        {label} *
                      </p>
                      {q.description && (
                        <p className="mt-1 text-[0.78rem] leading-relaxed text-slate-500">{q.description}</p>
                      )}
                      <Textarea
                        className="mt-3"
                        value={String(answers[q.id] ?? '')}
                        onChange={(e) => setAnswer(q.id, e.target.value)}
                        rows={3}
                      />
                      {err && <p className="text-xs text-rose-500 font-medium mt-1.5">{err}</p>}
                    </div>
                  ) : q.type === 'multi_select' ? (
                    <div className={questionCardClass(Boolean(err), (Array.isArray(answers[q.id]) ? answers[q.id] as unknown[] : []).length > 0)}>
                      <p className="font-bold text-sm text-slate-700 leading-snug">
                        {label} *
                      </p>
                      {q.description && (
                        <p className="mt-1 text-[0.78rem] leading-relaxed text-slate-500">{q.description}</p>
                      )}
                      <div className="mt-3 space-y-2">
                        {(q.options ?? []).map((o) => {
                          const picked = Array.isArray(answers[q.id])
                            ? (answers[q.id] as string[]).includes(o.value)
                            : false;
                          return (
                            <label
                              key={o.value}
                              className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-white px-3 py-2.5 cursor-pointer hover:border-indigo-200"
                            >
                              <input
                                type="checkbox"
                                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600"
                                checked={picked}
                                onChange={(e) =>
                                  setAnswer(
                                    q.id,
                                    toggleMultiAnswer(answers[q.id], o.value, e.target.checked),
                                  )
                                }
                              />
                              <span className="text-sm font-medium text-slate-700">{o.label}</span>
                            </label>
                          );
                        })}
                      </div>
                      {err && <p className="text-xs text-rose-500 font-medium mt-1.5">{err}</p>}
                    </div>
                  ) : (
                    <div className={questionCardClass(Boolean(err), Boolean(String(answers[q.id] ?? '').trim()))}>
                      <p className="font-bold text-sm text-slate-700 leading-snug">
                        {label} *
                      </p>
                      {q.description && (
                        <p className="mt-1 text-[0.78rem] leading-relaxed text-slate-500">{q.description}</p>
                      )}
                      <Select
                        className="mt-3"
                        value={String(answers[q.id] ?? '')}
                        onChange={(e) => setAnswer(q.id, e.target.value)}
                      >
                        <option value="">— Seleccionar —</option>
                        {(q.options ?? []).map((o) => (
                          <option key={o.value} value={o.value}>{o.label}</option>
                        ))}
                      </Select>
                      {err && <p className="text-xs text-rose-500 font-medium mt-1.5">{err}</p>}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="shrink-0 px-4 sm:px-6 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t border-slate-100 bg-white flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="hidden sm:flex items-center gap-2 text-xs text-slate-500 order-2 sm:order-1 min-w-0">
            <ShieldCheck size={13} className="text-emerald-500 shrink-0" />
            <span className="font-medium truncate">
              {pendingTabs.length > 0 && questions.length > 0 && tabs.length > 1
                ? `Falta: ${pendingNames}`
                : 'Respuestas almacenadas de forma segura'}
            </span>
          </div>
          <div className="flex items-center gap-2 w-full sm:w-auto sm:ml-auto order-1 sm:order-2">
            <Button variant="secondary" onClick={onClose} disabled={saving} className="flex-1 sm:flex-none min-w-[6.5rem]">
              Volver
            </Button>
            <Button
              variant="primary"
              onClick={handleSubmit}
              disabled={saving || loadingQuestions || visibleQuestions.length === 0}
              className="flex-1 sm:flex-none sm:min-w-[11rem] btn-shine"
            >
              {saving ? (
                <>
                  <Loader2 size={15} className="animate-spin" />
                  Guardando…
                </>
              ) : (
                <>
                  Confirmar y continuar
                  <Check size={15} />
                </>
              )}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}
