import { TopStepper } from '../components/TopStepper';
import { TopProgressBar } from '../components/TopProgressBar';
import { AuroraBackground } from '../components/AuroraBackground';
import { Toaster } from '../components/Toaster';
import { WelcomeSplash } from '../components/WelcomeSplash';
import { WhatsappPhoneConfirmModal } from '../components/WhatsappPhoneConfirmModal';
import { Button } from '../components/ui/Button';
import { ChevronRight, Sparkles, ShieldCheck, Link2 } from 'lucide-react';
import { useProductConfig } from '../hooks/useProductConfig';
import { useCanalVisibility } from '../hooks/useCanalVisibility';
import { useUiFlags } from '../lib/ui-flags';
import { getProductId } from '../lib/product';

const EMPRESA_ID = Number(import.meta.env.VITE_EMPRESA_ID ?? 1);

interface Props {
  subtitle: string;
  helpSubject: string;
  onContinuar: () => void;
  children: React.ReactNode;
  eyebrow?: string;
  title?: string;
  continuarLabel?: string;
  hideContinuar?: boolean;
  continuarBusy?: boolean;
  onEmitPaymentLink?: () => void;
  showEmitPaymentLink?: boolean;
  emitPaymentLinkBusy?: boolean;
  deferredLinkResult?: React.ReactNode;
}

/** Shell visual compartido del paso 4 — sin lógica de producto. */
export function EmissionPlanShell({
  subtitle,
  helpSubject: _helpSubject,
  onContinuar,
  children,
  eyebrow,
  title,
  continuarLabel = 'Confirmar plan',
  hideContinuar = false,
  continuarBusy = false,
  onEmitPaymentLink,
  showEmitPaymentLink = false,
  emitPaymentLinkBusy = false,
  deferredLinkResult,
}: Props) {
  void _helpSubject;
  useCanalVisibility();
  const { config } = useProductConfig(EMPRESA_ID, getProductId(), 'emision');
  const { hideStepper, hideFooterBar } = useUiFlags(config);
  const actionsHidden = hideContinuar || Boolean(deferredLinkResult);
  const actionsBusy = continuarBusy || emitPaymentLinkBusy;
  return (
    <div className="min-h-screen relative">
      <WelcomeSplash />
      <Toaster />
      <WhatsappPhoneConfirmModal />
      <AuroraBackground />
      <div className="lg:hidden">
        <TopProgressBar />
      </div>

      <main className="flex-1 min-h-screen pt-[72px] lg:pt-10 px-4 sm:px-6 lg:px-10 pb-[calc(7.5rem+env(safe-area-inset-bottom))] lg:pb-12">
        <div className="max-w-5xl mx-auto">
          {!hideStepper && <TopStepper />}

          <header className="mb-6 sm:mb-8 animate-fade-in">
            <div className="flex items-start justify-between gap-4 flex-wrap">
              <div className="min-w-0">
                <p className="text-[0.68rem] font-black tracking-[0.22em] gradient-text-indigo uppercase mb-2 inline-flex items-center gap-1.5">
                  <Sparkles size={11} className="text-indigo-500" />
                  {eyebrow ?? 'Paso 04 · Cobertura'}
                </p>
                <h1 className="font-display text-[1.7rem] sm:text-[2.5rem] font-black text-slate-900 tracking-tight leading-tight">
                  {title ?? 'Elige tu plan ideal'}
                </h1>
                <p className="text-slate-500 text-sm mt-2 max-w-xl leading-relaxed">{subtitle}</p>
              </div>
            </div>
          </header>

          <section className="surface-card overflow-hidden step-enter">
            <div className="p-4 sm:p-8 lg:p-10">{deferredLinkResult ?? children}</div>

            {!hideFooterBar && !deferredLinkResult && (
              <div className="hidden md:flex items-center justify-between gap-4 px-8 lg:px-10 py-5 border-t border-slate-100/80 bg-gradient-to-b from-slate-50/50 to-white/40 backdrop-blur-sm">
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <ShieldCheck size={13} className="text-emerald-500" />
                  <span className="font-medium">Cifrado de extremo a extremo · TLS 1.3</span>
                </div>
                {!actionsHidden && (
                  <div className="flex items-center gap-2.5 flex-wrap justify-end">
                    {showEmitPaymentLink && onEmitPaymentLink && (
                      <Button
                        variant="secondary"
                        onClick={onEmitPaymentLink}
                        disabled={actionsBusy}
                        className="min-w-[200px]"
                      >
                        <Link2 size={15} />
                        {emitPaymentLinkBusy ? 'Emitiendo y generando…' : 'Emitir y generar link de pago'}
                      </Button>
                    )}
                    <Button
                      variant="primary"
                      onClick={onContinuar}
                      disabled={actionsBusy}
                      className="min-w-[180px]"
                    >
                      {continuarBusy ? 'Validando…' : continuarLabel}
                      {!continuarBusy && <ChevronRight size={15} />}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </main>

      {!actionsHidden && (
        <div className="md:hidden fixed bottom-0 left-0 right-0 z-50 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-white/95 backdrop-blur-md border-t border-slate-200 shadow-[0_-8px_24px_rgba(15,23,42,0.08)] space-y-2">
          {showEmitPaymentLink && onEmitPaymentLink && (
            <Button
              variant="secondary"
              className="w-full"
              onClick={onEmitPaymentLink}
              disabled={actionsBusy}
            >
              <Link2 size={15} />
              {emitPaymentLinkBusy ? 'Emitiendo y generando…' : 'Emitir y generar link de pago'}
            </Button>
          )}
          <Button
            variant="primary"
            className="w-full"
            onClick={onContinuar}
            disabled={actionsBusy}
          >
            {continuarBusy ? 'Validando…' : continuarLabel}
          </Button>
        </div>
      )}
    </div>
  );
}
