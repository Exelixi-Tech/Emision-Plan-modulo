import { useEffect, useState } from 'react';
import { MessageSquare, Phone, Mail, ShieldCheck, X, AlertCircle, CheckCircle2 } from 'lucide-react';
import { Button } from './ui/Button';
import { useWhatsappConfirmStore } from '../store/whatsappConfirmStore';
import {
  formatWhatsappPhoneDisplay,
  normalizeContactEmail,
  normalizeWhatsappPhone,
} from '../lib/whatsapp-phone';

export function WhatsappPhoneConfirmModal() {
  const open = useWhatsappConfirmStore((s) => s.open);
  const request = useWhatsappConfirmStore((s) => s.request);
  const accept = useWhatsappConfirmStore((s) => s.accept);
  const cancel = useWhatsappConfirmStore((s) => s.cancel);

  const [phoneInput, setPhoneInput] = useState('');
  const [emailInput, setEmailInput] = useState('');

  useEffect(() => {
    if (open && request) {
      setPhoneInput(request.initialPhone || '');
      setEmailInput(request.initialEmail || '');
    }
  }, [open, request]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, cancel]);

  if (!open || !request) return null;

  const normalizedPhone = normalizeWhatsappPhone(phoneInput);
  const isPhoneValid = Boolean(normalizedPhone);
  const trimmedEmail = emailInput.trim();
  const normalizedEmail = normalizeContactEmail(trimmedEmail);
  const isEmailValid = trimmedEmail === '' || Boolean(normalizedEmail);
  const canSubmit = isPhoneValid && isEmailValid;

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!normalizedPhone || !isEmailValid) return;
    accept({ phone: normalizedPhone, email: normalizedEmail });
  }

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-950/55 backdrop-blur-sm animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="wa-confirm-title"
    >
      <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
        <div className="flex items-start justify-between gap-3 px-6 pt-5 pb-4 border-b border-slate-100 bg-gradient-to-r from-emerald-50/80 via-white to-indigo-50/40">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500 text-white grid place-items-center shrink-0 shadow-md shadow-emerald-500/25">
              <MessageSquare size={20} />
            </div>
            <div>
              <p className="text-[0.62rem] font-black uppercase tracking-widest text-emerald-700">
                Envío por WhatsApp y correo
              </p>
              <h3 id="wa-confirm-title" className="font-display text-lg font-bold text-slate-900 leading-snug">
                {request.isRegenerate
                  ? 'Confirmar contacto para reenviar enlace'
                  : 'Confirmar contacto del asegurado'}
              </h3>
            </div>
          </div>
          <button
            type="button"
            onClick={cancel}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
            aria-label="Cerrar"
          >
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
            {request.isRegenerate
              ? 'Verifica los datos de contacto del asegurado. Se generará un nuevo enlace de pago (sin re-emitir la póliza) y se enviará por WhatsApp y correo electrónico.'
              : 'Verifica los datos de contacto del asegurado. Al confirmar, la póliza se emitirá como pendiente y se enviará el enlace de pago por WhatsApp y correo electrónico.'}
          </p>

          {request.insuredName && (
            <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-3.5 py-2.5 text-xs text-slate-700 flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-500 uppercase tracking-wider text-[0.62rem]">Asegurado</span>
              <span className="font-bold text-slate-900 truncate">{request.insuredName}</span>
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="wa-phone-input" className="block text-xs font-bold text-slate-700">
              Teléfono WhatsApp del asegurado
            </label>
            <div className="relative">
              <Phone size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                id="wa-phone-input"
                type="tel"
                autoFocus
                value={phoneInput}
                onChange={(e) => setPhoneInput(e.target.value)}
                placeholder="Ej. 04241234567 o 584241234567"
                className="w-full rounded-xl border border-slate-300 bg-white pl-10 pr-3.5 py-2.5 text-sm font-mono font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500"
              />
            </div>
            {isPhoneValid ? (
              <p className="text-xs text-emerald-700 font-medium flex items-center gap-1.5 pt-0.5">
                <CheckCircle2 size={13} className="shrink-0" />
                WhatsApp a <span className="font-mono font-bold">{formatWhatsappPhoneDisplay(normalizedPhone)}</span> ({normalizedPhone})
              </p>
            ) : (
              <p className="text-xs text-amber-700 font-medium flex items-center gap-1.5 pt-0.5">
                <AlertCircle size={13} className="shrink-0" />
                Ingresa un número móvil válido (ej. 0424-1234567 o 584241234567).
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="wa-email-input" className="block text-xs font-bold text-slate-700">
              Correo electrónico del asegurado <span className="font-normal text-slate-400">(opcional)</span>
            </label>
            <div className="relative">
              <Mail size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                id="wa-email-input"
                type="email"
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                placeholder="cliente@correo.com"
                className="w-full rounded-xl border border-slate-300 bg-white pl-10 pr-3.5 py-2.5 text-sm font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
              />
            </div>
            {trimmedEmail === '' ? (
              <p className="text-xs text-slate-500 flex items-center gap-1.5 pt-0.5">
                <AlertCircle size={13} className="shrink-0 text-slate-400" />
                Sin correo: se enviará únicamente por WhatsApp.
              </p>
            ) : isEmailValid ? (
              <p className="text-xs text-indigo-700 font-medium flex items-center gap-1.5 pt-0.5">
                <CheckCircle2 size={13} className="shrink-0" />
                También se enviará correo a <span className="font-semibold">{normalizedEmail}</span>
              </p>
            ) : (
              <p className="text-xs text-amber-700 font-medium flex items-center gap-1.5 pt-0.5">
                <AlertCircle size={13} className="shrink-0" />
                Ingresa un correo electrónico válido o déjalo vacío.
              </p>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
            <div className="hidden sm:flex items-center gap-1 text-[0.65rem] text-slate-400">
              <ShieldCheck size={12} className="text-emerald-500" />
              Puedes corregirlo antes de enviar
            </div>
            <div className="flex items-center gap-2.5 w-full sm:w-auto justify-end">
              <Button type="button" variant="secondary" size="sm" onClick={cancel}>
                Cancelar
              </Button>
              <Button type="submit" variant="success" size="sm" disabled={!canSubmit}>
                <MessageSquare size={14} />
                Confirmar y enviar
              </Button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
