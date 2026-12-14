import { useState, useMemo, createElement } from 'react';
import { useWizardStore } from '../store/wizardStore';
import { toast } from '../store/toastStore';
import { allowsEmitPending } from '../lib/canal-visibility';
import { getEffectiveSsoMetadata } from '../lib/productor-selector';
import {
  emitPendingWithPaymentLink,
  regeneratePaymentLink,
  type EmailSendResult,
  type EmitPaymentLinkResponse,
  type PaymentLinkFlow,
  type WhatsappSendResult,
} from '../lib/payment-links-api';
import { DeferredPaymentLinkCard } from '../components/DeferredPaymentLinkCard';
import { confirmWhatsappPhone } from '../store/whatsappConfirmStore';
import { formatWhatsappPhoneDisplay, resolveInsuredContactForWhatsapp } from '../lib/whatsapp-phone';
import type { IssuedPolicy } from '../types';

function getCurrentSid(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  return new URLSearchParams(window.location.search).get('sid') || undefined;
}

function restartOcrUrl(): string {
  const configured = import.meta.env.VITE_OCR_CONTINUE_BASE as string | undefined;
  const base = (configured?.replace(/\/$/, '') || '/ocr').replace(/\/$/, '');
  const params = new URLSearchParams({ wizardStep: '1' });
  try {
    const current = new URL(window.location.href);
    const product = current.searchParams.get('product') || sessionStorage.getItem('exelixi_product') || 'rcv';
    params.set('product', product);
    const token = current.searchParams.get('nexus_token') || sessionStorage.getItem('nexus_access_token_emision');
    if (token) params.set('nexus_token', token);
  } catch {
    params.set('product', 'rcv');
  }
  return `${base}/?${params.toString()}`;
}

export function useDeferredPaymentLink(flow: PaymentLinkFlow) {
  const store = useWizardStore();
  const [busy, setBusy] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [result, setResult] = useState<EmitPaymentLinkResponse | null>(null);

  const effectiveMeta = {
    ...getEffectiveSsoMetadata(),
    ...(store.metadataCanal || {}),
  };
  const canGenerate = allowsEmitPending(store.canalVisibility, effectiveMeta);

  // Si el store ya viene hidratado con una póliza emitida en esta sesión (?sid=),
  // se bloquea cualquier re-emisión y se muestra la tarjeta de póliza/enlace.
  const storeRecord = store as unknown as Record<string, unknown>;
  const persistedPolicy: IssuedPolicy | null =
    result?.policy
    || (storeRecord.deferredPaymentLinkGenerated === true && store.policy?.cnpoliza ? store.policy : null);
  const persistedUrl: string | null =
    result?.paymentUrl
    ?? (typeof storeRecord.deferredPaymentUrl === 'string' ? storeRecord.deferredPaymentUrl : null);
  const persistedCheckout =
    result?.checkout
    ?? (storeRecord.deferredPaymentCheckout as EmitPaymentLinkResponse['checkout'] | undefined)
    ?? null;
  const persistedWhatsapp: WhatsappSendResult | null =
    result?.whatsapp
    ?? (storeRecord.deferredPaymentWhatsapp as WhatsappSendResult | undefined)
    ?? null;
  const persistedEmail: EmailSendResult | null =
    result?.email
    ?? (storeRecord.deferredPaymentEmail as EmailSendResult | undefined)
    ?? null;
  const savedWhatsappPhone =
    typeof storeRecord.deferredWhatsappPhone === 'string' ? storeRecord.deferredWhatsappPhone : '';
  const savedCustomerEmail =
    typeof storeRecord.deferredCustomerEmail === 'string' ? storeRecord.deferredCustomerEmail : '';

  async function emitAndCreateLink(opts?: {
    extraState?: Record<string, unknown>;
    plan?: string;
    frecuencia?: string;
    ndias?: number | null;
  }): Promise<EmitPaymentLinkResponse | null> {
    if (persistedPolicy?.cnpoliza) {
      toast.info('Póliza ya emitida', `La póliza ${persistedPolicy.cnpoliza} ya fue emitida en esta sesión.`);
      return null;
    }

    const snap = useWizardStore.getState();
    const statePayload: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(snap as unknown as Record<string, unknown>)) {
      if (typeof v !== 'function') statePayload[k] = v;
    }
    if (opts?.extraState) Object.assign(statePayload, opts.extraState);

    const contact = resolveInsuredContactForWhatsapp(statePayload, flow);
    const confirmed = await confirmWhatsappPhone({
      initialPhone: savedWhatsappPhone || contact.phone,
      initialEmail: savedCustomerEmail || contact.email,
      insuredName: contact.insuredName,
      isRegenerate: false,
    });
    if (!confirmed) return null;

    setBusy(true);
    try {
      const res = await emitPendingWithPaymentLink({
        state: statePayload,
        flow,
        plan: opts?.plan ?? snap.selectedPlan?.cplan,
        frecuencia: opts?.frecuencia,
        ndias: opts?.ndias,
        sessionId: getCurrentSid(),
        whatsappPhone: confirmed.phone,
        customerEmail: confirmed.email,
      });
      setResult(res);
      snap.setPolicy(res.policy);
      await window.__bridge?.save?.({
        policy: res.policy,
        deferredPaymentLinkGenerated: true,
        deferredPaymentUrl: res.paymentUrl,
        deferredPaymentCheckout: res.checkout,
        deferredPaymentWhatsapp: res.whatsapp,
        deferredPaymentEmail: res.email,
        deferredWhatsappPhone: confirmed.phone,
        deferredCustomerEmail: confirmed.email,
      });

      if (res.paymentUrl) {
        if (res.whatsapp?.sent && res.whatsapp.to) {
          const emailNote = res.email?.sent && res.email.to ? ` y correo a ${res.email.to}` : '';
          toast.success(
            'Póliza emitida y enviada',
            `Póliza ${res.policy.cnpoliza} · Enlace enviado a ${formatWhatsappPhoneDisplay(res.whatsapp.to)}${emailNote}.`,
            6500,
          );
        } else if (res.whatsapp && !res.whatsapp.sent) {
          toast.warning(
            'Enlace generado — WhatsApp pendiente',
            res.whatsapp.error || 'No se pudo enviar el mensaje de WhatsApp, pero puedes copiar el enlace.',
            8000,
          );
        } else {
          toast.success(
            'Póliza emitida y enlace generado',
            `Póliza ${res.policy.cnpoliza} lista para cobro diferido.`,
            6000,
          );
        }
      } else {
        toast.warning(
          'Póliza emitida — enlace pendiente',
          res.paymentLinkError || 'La póliza se emitió pero falló la creación del enlace.',
          8000,
        );
      }
      return res;
    } catch (err: unknown) {
      const ax = err as { response?: { data?: { message?: string } }; message?: string };
      const msg = ax.response?.data?.message || ax.message || 'No se pudo emitir la póliza y generar el enlace.';
      toast.error('Error al generar enlace', msg, 8000);
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function handleRegenerate(opts?: { extraState?: Record<string, unknown>; frecuencia?: string }) {
    if (!persistedPolicy?.cnpoliza) return;
    const snap = useWizardStore.getState();
    const statePayload: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(snap as unknown as Record<string, unknown>)) {
      if (typeof v !== 'function') statePayload[k] = v;
    }
    if (opts?.extraState) Object.assign(statePayload, opts.extraState);

    const contact = resolveInsuredContactForWhatsapp(statePayload, flow);
    const confirmed = await confirmWhatsappPhone({
      initialPhone: savedWhatsappPhone || contact.phone,
      initialEmail: savedCustomerEmail || contact.email,
      insuredName: contact.insuredName,
      isRegenerate: true,
    });
    if (!confirmed) return;

    setRegenerating(true);
    try {
      const res = await regeneratePaymentLink({
        state: statePayload,
        flow,
        policy: persistedPolicy,
        plan: snap.selectedPlan?.cplan,
        frecuencia: opts?.frecuencia,
        sessionId: getCurrentSid(),
        whatsappPhone: confirmed.phone,
        customerEmail: confirmed.email,
      });
      setResult(res);
      await window.__bridge?.save?.({
        deferredPaymentLinkGenerated: true,
        deferredPaymentUrl: res.paymentUrl,
        deferredPaymentCheckout: res.checkout,
        deferredPaymentWhatsapp: res.whatsapp,
        deferredPaymentEmail: res.email,
        deferredWhatsappPhone: confirmed.phone,
        deferredCustomerEmail: confirmed.email,
      });
      if (res.paymentUrl) {
        if (res.whatsapp?.sent && res.whatsapp.to) {
          const emailNote = res.email?.sent && res.email.to ? ` y correo a ${res.email.to}` : '';
          toast.success(
            'Enlace regenerado y enviado',
            `Nuevo enlace enviado por WhatsApp a ${formatWhatsappPhoneDisplay(res.whatsapp.to)}${emailNote}.`,
          );
        } else if (res.whatsapp && !res.whatsapp.sent) {
          toast.warning(
            'Enlace regenerado — WhatsApp pendiente',
            res.whatsapp.error || 'No se pudo enviar por WhatsApp; copia el enlace manualmente.',
            8000,
          );
        } else {
          toast.success('Enlace regenerado', 'Nuevo enlace válido por ~1 hora.');
        }
      }
    } catch (err: unknown) {
      const ax = err as { response?: { data?: { message?: string } }; message?: string };
      toast.error('No se pudo regenerar', ax.response?.data?.message || ax.message || 'Error generando enlace.');
    } finally {
      setRegenerating(false);
    }
  }

  function handleNewQuote() {
    store.reset();
    window.location.href = restartOcrUrl();
  }

  const cardNode = useMemo(() => {
    if (!persistedPolicy) return null;
    return createElement(DeferredPaymentLinkCard, {
      policy: persistedPolicy,
      paymentUrl: persistedUrl,
      paymentLinkError: result?.paymentLinkError,
      checkout: persistedCheckout,
      whatsapp: persistedWhatsapp,
      email: persistedEmail,
      regenerating,
      onRegenerate: () => void handleRegenerate(),
      onNewQuote: handleNewQuote,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [persistedPolicy, persistedUrl, result?.paymentLinkError, persistedCheckout, persistedWhatsapp, persistedEmail, regenerating]);

  return {
    canGenerate,
    busy,
    hasEmittedLink: Boolean(persistedPolicy),
    emitAndCreateLink,
    cardNode,
  };
}
