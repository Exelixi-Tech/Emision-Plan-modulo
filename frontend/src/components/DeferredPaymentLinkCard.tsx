import { useState } from 'react';
import { PolizaRcvCard } from './PolizaRcvCard';
import {
  CheckCircle2, Copy, ExternalLink, Link2, RefreshCw, FileDown, AlertTriangle, Clock, Loader2, MessageSquare, Mail,
} from 'lucide-react';
import type { IssuedPolicy } from '../types';
import type { EmailSendResult, PaymentLinkCheckoutInfo, WhatsappSendResult } from '../lib/payment-links-api';
import { toast } from '../store/toastStore';
import { formatQuoteUsdMoney, formatQuoteVesLabel } from '../lib/money';
import { formatWhatsappPhoneDisplay } from '../lib/whatsapp-phone';

interface Props {
  policy: IssuedPolicy;
  paymentUrl: string | null;
  paymentLinkError?: string;
  checkout?: PaymentLinkCheckoutInfo | null;
  whatsapp?: WhatsappSendResult | null;
  email?: EmailSendResult | null;
  regenerating?: boolean;
  onRegenerate?: () => void;
  onNewQuote?: () => void;
}

export function DeferredPaymentLinkCard({
  policy,
  paymentUrl,
  paymentLinkError,
  checkout,
  whatsapp,
  email,
  regenerating = false,
  onRegenerate,
  onNewQuote,
}: Props) {
  const [copiedUrl, setCopiedUrl] = useState(false);
  const anexos = (policy.url_anexos ?? []).filter((a) => a?.url);

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Copiado al portapapeles', label, 2500);
      if (text === paymentUrl) {
        setCopiedUrl(true);
        window.setTimeout(() => setCopiedUrl(false), 2500);
      }
    } catch {
      toast.error('No se pudo copiar', 'Copia el texto manualmente.');
    }
  }

  return (
    <div className="animate-fade-in space-y-5">
      <div className="rounded-2xl border-2 border-emerald-200 bg-gradient-to-br from-emerald-50/90 via-white to-indigo-50/40 p-5 sm:p-6">
        <div className="flex items-start gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-emerald-500 text-white grid place-items-center shrink-0 shadow-[0_6px_16px_rgba(16,185,129,0.35)]">
            <CheckCircle2 size={22} strokeWidth={2.3} />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[0.65rem] font-black uppercase tracking-widest text-emerald-700">
              Póliza emitida con recibos pendientes
            </p>
            <h2 className="font-display text-xl sm:text-2xl font-black text-slate-900 mt-0.5">
              Enlace de pago listo para el cliente
            </h2>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              La póliza ya fue registrada en Sis2000 sin cobro previo. Abrir el enlace cobrará los recibos pendientes sin volver a emitir la póliza.
            </p>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="rounded-xl bg-white border border-slate-200 px-3.5 py-2.5">
            <p className="text-[0.6rem] font-bold uppercase tracking-wider text-slate-400">N° de póliza</p>
            <div className="flex items-center justify-between gap-2 mt-1">
              <span className="font-mono font-bold text-sm text-slate-900 truncate">
                {policy.cnpoliza || policy.number}
              </span>
              <button
                type="button"
                onClick={() => void copyText(policy.cnpoliza || policy.number, `Póliza ${policy.cnpoliza}`)}
                className="p-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-600 shrink-0"
                title="Copiar número de póliza"
              >
                <Copy size={12} />
              </button>
            </div>
          </div>

          <div className="rounded-xl bg-white border border-slate-200 px-3.5 py-2.5">
            <p className="text-[0.6rem] font-bold uppercase tracking-wider text-slate-400">Recibo inicial</p>
            <p className="font-mono font-bold text-sm text-slate-800 mt-1 truncate">
              {policy.cnrecibo || 'Generado en Sis2000'}
            </p>
          </div>

          <div className="rounded-xl bg-white border border-slate-200 px-3.5 py-2.5">
            <p className="text-[0.6rem] font-bold uppercase tracking-wider text-slate-400">
              {checkout?.fraccionado ? `1ª de ${checkout.cuotas} cuotas` : 'Monto a cobrar'}
            </p>
            <p className="font-display font-bold text-sm text-indigo-700 mt-1 tabular-nums">
              {checkout?.totalVes ? formatQuoteVesLabel(checkout.totalVes) : '—'}
              {checkout?.totalUsd ? ` · ${formatQuoteUsdMoney(checkout.totalUsd)}` : ''}
            </p>
          </div>
        </div>

        {checkout?.fraccionado && (
          <div className="mt-3 rounded-xl border border-indigo-200 bg-indigo-50/70 px-3.5 py-2.5 text-xs text-indigo-900">
            <strong>Pago fraccionado:</strong> al abrir el enlace, el cliente deberá pagar la 1ª cuota (Pago Móvil o Débito OTP) y domiciliar obligatoriamente el resto de las cuotas en SyPago.
          </div>
        )}
      </div>

      {/* Enlace de pago */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-600">
            <Link2 size={14} className="text-indigo-600" />
            Enlace de pago (SSO Nexus)
          </div>
          <span className="inline-flex items-center gap-1 text-[0.65rem] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
            <Clock size={11} />
            Vigencia aproximada: 1 hora
          </span>
        </div>

        {paymentUrl ? (
          <>
            <div className="flex items-stretch gap-2 flex-col sm:flex-row">
              <input
                type="text"
                readOnly
                value={paymentUrl}
                onFocus={(e) => e.currentTarget.select()}
                className="flex-1 min-w-0 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 font-mono text-xs text-slate-700 focus:outline-none"
              />
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void copyText(paymentUrl, 'Enlace de pago copiado')}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition-colors"
                >
                  <Copy size={14} />
                  {copiedUrl ? 'Copiado' : 'Copiar enlace'}
                </button>
                <a
                  href={paymentUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold transition-colors"
                >
                  <ExternalLink size={14} />
                  Abrir
                </a>
              </div>
            </div>
            {whatsapp?.sent && whatsapp.to && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/80 px-3.5 py-2.5 flex items-center gap-2 text-xs text-emerald-900">
                <MessageSquare size={14} className="text-emerald-600 shrink-0" />
                <span>
                  Enlace enviado por WhatsApp al <strong className="font-mono">{formatWhatsappPhoneDisplay(whatsapp.to)}</strong>.
                </span>
              </div>
            )}
            {whatsapp && !whatsapp.sent && (
              <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 flex items-start gap-2 text-xs text-amber-900">
                <AlertTriangle size={14} className="text-amber-600 shrink-0 mt-0.5" />
                <span>
                  No se pudo enviar por WhatsApp{whatsapp.error ? `: ${whatsapp.error}` : ''}. Puedes copiar el enlace o usar «Regenerar enlace».
                </span>
              </div>
            )}
            {email?.sent && email.to && (
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/80 px-3.5 py-2.5 flex items-center gap-2 text-xs text-indigo-900">
                <Mail size={14} className="text-indigo-600 shrink-0" />
                <span>
                  Enlace enviado por correo electrónico a <strong className="font-mono">{email.to}</strong>
                  {email.redirected && email.originalTo ? ` (QA · destinatario original: ${email.originalTo})` : ''}.
                </span>
              </div>
            )}
            {email && !email.sent && !email.skipped && (
              <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 flex items-start gap-2 text-xs text-amber-900">
                <AlertTriangle size={14} className="text-amber-600 shrink-0 mt-0.5" />
                <span>
                  No se pudo enviar el correo electrónico{email.error ? `: ${email.error}` : ''}.
                </span>
              </div>
            )}
          </>
        ) : (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 flex items-start gap-2.5 text-xs text-amber-900">
            <AlertTriangle size={16} className="text-amber-600 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-bold">La póliza se emitió, pero no se pudo generar el enlace en Nexus.</p>
              {paymentLinkError && <p className="text-amber-800">{paymentLinkError}</p>}
              <p>Usa «Regenerar enlace» para solicitar un enlace nuevo sin volver a emitir la póliza.</p>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between gap-3 flex-wrap pt-1">
          {onRegenerate && (
            <button
              type="button"
              disabled={regenerating}
              onClick={onRegenerate}
              className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-600 hover:text-indigo-800 disabled:opacity-50"
            >
              {regenerating ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
              {regenerating ? 'Generando nuevo enlace…' : 'Regenerar enlace (sin re-emitir)'}
            </button>
          )}
          {onNewQuote && (
            <button
              type="button"
              onClick={onNewQuote}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-800 ml-auto"
            >
              Iniciar nueva cotización
            </button>
          )}
        </div>
      </div>

      {policy.polizaRcv && <PolizaRcvCard poliza={policy.polizaRcv} />}

      {/* Documentos emitidos */}
      {(policy.urlpoliza || policy.url_conductor_habitual || policy.url_club_arys || anexos.length > 0) && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-2">
          <p className="text-[0.65rem] font-bold uppercase tracking-wider text-slate-400">
            Documentos de la póliza
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {policy.urlpoliza && (
              <a
                href={policy.urlpoliza}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2.5 text-xs font-bold text-indigo-900 hover:bg-indigo-100 transition-colors"
              >
                <FileDown size={15} className="shrink-0" />
                <span className="flex-1">Cuadro de póliza</span>
                <ExternalLink size={13} />
              </a>
            )}
            {anexos.map((anexo, i) => (
              <a
                key={anexo.codigo || anexo.url}
                href={anexo.url}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs font-bold text-slate-800 hover:bg-slate-100 transition-colors"
              >
                <FileDown size={15} className="shrink-0" />
                <span className="flex-1">{anexo.titulo || `Anexo ${i + 1}`}</span>
                <ExternalLink size={13} />
              </a>
            ))}
            {policy.url_conductor_habitual && (
              <a
                href={policy.url_conductor_habitual}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs font-bold text-slate-800 hover:bg-slate-100 transition-colors"
              >
                <ExternalLink size={15} className="shrink-0" />
                <span className="flex-1">Anexo conductor habitual</span>
              </a>
            )}
            {policy.url_club_arys && (
              <a
                href={policy.url_club_arys}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs font-bold text-slate-800 hover:bg-slate-100 transition-colors"
              >
                <ExternalLink size={15} className="shrink-0" />
                <span className="flex-1">Club Arys</span>
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
