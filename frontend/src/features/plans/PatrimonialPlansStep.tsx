import { useEmpresa } from '../../empresa/EmpresaProvider';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useWizardStore } from '../../store/wizardStore';
import {
  Check, Star, Shield, ChevronDown, ShieldCheck,
  Loader2, AlertTriangle, Building2, CalendarClock, UserCheck,
  Upload, FileCheck2, FileText, Ship,
} from 'lucide-react';
import type { Plan, RecaudoAdicionalDocKey } from '../../types';
import {
  patrimonialApi,
  resolveSsoCramo,
  type PlanRcv,
  getFrecuenciasByPlan,
  getBrokers,
  type CatalogItem,
} from '../../lib/api';
import { SearchSelect } from '../../components/ui/SearchSelect';
import {
  getEffectiveSsoMetadata,
  shouldShowProductorSelector,
  isProductorRole,
  isEmbarcacionesMeta,
} from '../../lib/productor-selector';
import { getProductConfig } from '../../lib/product';
import { AnimatedCounter } from '../../components/ui/AnimatedCounter';
import { toast } from '../../store/toastStore';
import {
  EMBARCACIONES_RECAUDOS_MAYOR_200,
  filterEmbarcacionesPlansByUso,
  requiresEmbarcacionesExtraDocs,
  resolveEmbarcacionUsoCategoria,
} from '../../lib/embarcaciones-plans';
import { uploadEmbarcacionRecaudo } from '../../lib/embarcaciones-recaudos-api';
import { resolveFrecuenciaAmounts } from '../../lib/frecuencia';

/** Convierte un PlanRcv de la API al tipo Plan del wizard. */
function apiPlanToWizardPlan(p: PlanRcv, aseguradora = 'La Mundial de Seguros'): Plan {
  const label = ((p.xplan ?? '').trim() || (p.xplan_c ?? '').trim() || p.cplan);
  const cramoPlan = p.cramo != null && !Number.isNaN(Number(p.cramo)) ? Number(p.cramo) : undefined;
  return {
    cplan: p.cplan,
    cramo: cramoPlan,
    name: label,
    price: 'Tarifa La Mundial',
    priceNum: 0,
    tag: 'Patrimonial',
    desc: (p.xplan ?? '').trim() || `Cobertura patrimonial ${aseguradora}.`,
    benefits: [
      'Protección integral contra riesgos generales',
      'Cobertura patrimonial y de responsabilidad civil',
      `Asistencia y respaldo ${aseguradora}`,
    ],
    sumaAsegurada: 0,
    cproducto: p.cproducto,
    coberturasAdicionales: p.coberturasAdicionales,
  };
}

export function PatrimonialPlansStep() {
  const empresa = useEmpresa();
  const {
    patrimoniales, selectedPlan, setSelectedPlan, setCategory,
    quote, quoteState, quoteError, rcv, setRcv, metadataCanal,
  } = useWizardStore();

  const product = getProductConfig();
  /** Ramo del SSO; el del producto solo cubre el canal que no lo declara. */
  const ssoCramo = resolveSsoCramo() ?? product.cramo;

  // Detección de rol y sesión de Backoffice Sis2000
  const effectiveMeta = {
    ...getEffectiveSsoMetadata(),
    ...(metadataCanal || {}),
  };
  const showProductorSelector = shouldShowProductorSelector(effectiveMeta);
  const isUserProductor = isProductorRole(effectiveMeta);

  const [brokers, setBrokers] = useState<CatalogItem[]>([]);
  const [brokersLoading, setBrokersLoading] = useState(false);

  const initialProductorId = () => {
    if (isUserProductor) {
      return String(effectiveMeta.cproductor ?? effectiveMeta.citem ?? '').trim();
    }
    const current = rcv.cproductor ?? effectiveMeta.cproductor;
    if (current && String(current).trim() !== '80080') {
      return String(current).trim();
    }
    return '';
  };
  const [selectedProductorId, setSelectedProductorId] = useState<string>(initialProductorId);

  const esEmbarcacion = isEmbarcacionesMeta(effectiveMeta);
  const brokersCproducto = esEmbarcacion ? 'EMB' : undefined;

  useEffect(() => {
    if (!showProductorSelector) return;
    let cancelled = false;
    setBrokersLoading(true);
    getBrokers(brokersCproducto)
      .then((items) => {
        if (!cancelled) setBrokers(items);
      })
      .catch((err) => {
        console.error('Error cargando productores:', err);
        if (!cancelled) toast.error('No se pudieron cargar los productores', 'Intenta recargar antes de continuar.');
      })
      .finally(() => {
        if (!cancelled) setBrokersLoading(false);
      });
    return () => { cancelled = true; };
  }, [showProductorSelector, brokersCproducto]);

  const handleSelectProductor = (val: string, lbl: string) => {
    setSelectedProductorId(val);
    const store = useWizardStore.getState();
    store.setMetadataCanal({
      ...(store.metadataCanal || {}),
      cproductor: val,
      centidad: 'P',
      citem: val,
      xproductor: lbl,
      /** El servidor emite con este productor (no con el del token) si el rol es técnico. */
      productorSeleccionado: true,
    });
    setRcv({
      cproductor: val,
      xproductor: lbl,
    });
    setSelectedPlan(null);
  };

  const [apiPlans, setApiPlans] = useState<Plan[]>([]);
  const [plansLoading, setPlansLoading] = useState(false);
  const [plansError, setPlansError] = useState(false);

  const [apiFrecuencias, setApiFrecuencias] = useState<CatalogItem[]>([]);
  const [frecLoading, setFrecLoading] = useState(false);

  const [recaudoStatus, setRecaudoStatus] = useState<
    Partial<Record<RecaudoAdicionalDocKey, { status: 'idle' | 'uploading' | 'error'; error?: string }>>
  >({});

  const embarcacionUso = patrimoniales?.embarcacion?.uso;
  const embarcacionUsoCategoria = esEmbarcacion
    ? resolveEmbarcacionUsoCategoria(embarcacionUso)
    : null;
  const visiblePlans = useMemo(
    () => (esEmbarcacion ? filterEmbarcacionesPlansByUso(apiPlans, embarcacionUso) : apiPlans),
    [esEmbarcacion, apiPlans, embarcacionUso],
  );

  useEffect(() => {
    if (!esEmbarcacion || !selectedPlan?.cplan || visiblePlans.length === 0) return;
    const belongs = visiblePlans.some((p) => p.cplan === selectedPlan.cplan);
    if (!belongs) {
      setSelectedPlan(null);
    }
  }, [esEmbarcacion, selectedPlan?.cplan, visiblePlans, setSelectedPlan]);

  const handleUploadRecaudo = async (
    key: RecaudoAdicionalDocKey,
    label: string,
    file: File,
  ) => {
    setRecaudoStatus((prev) => ({ ...prev, [key]: { status: 'uploading' } }));
    try {
      const snap = useWizardStore.getState();
      const cedulaTitular =
        snap.sameInsured === false && snap.asegurado?.identificacion
          ? snap.asegurado.identificacion
          : snap.tomador?.identificacion;
      const uploaded = await uploadEmbarcacionRecaudo(file, key, cedulaTitular);
      const store = useWizardStore.getState();
      store.setPatrimoniales({
        recaudosAdicionales: {
          ...(store.patrimoniales?.recaudosAdicionales || {}),
          [key]: uploaded,
        },
      });
      setRecaudoStatus((prev) => ({ ...prev, [key]: { status: 'idle' } }));
      toast.success('Documento cargado', `${label} adjuntado correctamente.`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'No se pudo cargar el documento.';
      setRecaudoStatus((prev) => ({ ...prev, [key]: { status: 'error', error: msg } }));
      toast.error('Error al subir recaudo', msg);
    }
  };

  const activeFrecuencia = rcv?.frecuencia || 'A';

  // ── Carga de planes patrimoniales del ramo del SSO ──────────────────────────
  useEffect(() => {
    if (showProductorSelector && !selectedProductorId) {
      setApiPlans([]);
      setPlansLoading(false);
      setSelectedPlan(null);
      return;
    }

    let cancelled = false;
    setPlansLoading(true);
    setPlansError(false);

    patrimonialApi.planes(ssoCramo)
      .then((res) => {
        if (cancelled) return;
        const mapped = (res.data.planes ?? []).map((p) => apiPlanToWizardPlan(p, empresa.nombreLargo));
        setApiPlans(mapped);
        setSelectedPlan(null);
      })
      .catch(() => {
        if (cancelled) return;
        setPlansError(true);
        setApiPlans([]);
      })
      .finally(() => {
        if (!cancelled) setPlansLoading(false);
      });

    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ssoCramo, showProductorSelector, selectedProductorId]);

  const activeCramo = selectedPlan?.cramo ?? ssoCramo;

  // ── Carga de frecuencias ──────────────────────────────────────────────────
  useEffect(() => {
    const planCode = selectedPlan?.cplan;
    if (!planCode) {
      setApiFrecuencias([]);
      return;
    }

    let cancelled = false;
    setFrecLoading(true);
    getFrecuenciasByPlan(planCode, activeCramo)
      .then((items) => {
        if (!cancelled) {
          setApiFrecuencias(items);
          const currentValid = items.find((i) => String(i.code) === activeFrecuencia);
          if (!currentValid && items.length > 0) {
            setRcv({ frecuencia: String(items[0].code) });
          }
        }
      })
      .catch((err) => console.error('Error cargando frecuencias', err))
      .finally(() => {
        if (!cancelled) setFrecLoading(false);
      });

    return () => { cancelled = true; };
  }, [selectedPlan?.cplan, selectedPlan?.cramo, activeCramo, setRcv, activeFrecuencia]);

  // ── Cotización contra quote-generalRisks ────────────────────────────────────
  const planCode = selectedPlan?.cplan ?? '';
  const quoteSig = planCode
    ? `patrimonial|${planCode}|${activeFrecuencia}|${activeCramo}|${selectedProductorId || ''}`
    : '';

  const activeSigRef = useRef('');

  useEffect(() => {
    if (!quoteSig || !planCode) return;

    const snap = useWizardStore.getState();
    if (snap.quoteVehicleSignature === quoteSig) return;

    activeSigRef.current = quoteSig;
    snap.setQuoteState('loading');

    const effectiveProd = selectedProductorId || undefined;
    patrimonialApi.cotizar({
      cplan: planCode,
      cramo: activeCramo,
      ifrecuencia: activeFrecuencia,
      pdescuento: 0,
      precargo: 0,
      cproductor: effectiveProd,
      centidad: effectiveProd ? 'P' : undefined,
      citem: effectiveProd,
    })
      .then((r) => {
        if (activeSigRef.current !== quoteSig) return;
        useWizardStore.getState().setQuote(
          {
            mprima: r.data.mprima,
            mprimaext: r.data.mprimaext,
            ptasa: r.data.ptasa,
            coberturas: r.data.coberturas,
          },
          quoteSig,
        );
      })
      .catch((err: unknown) => {
        if (activeSigRef.current !== quoteSig) return;
        const ax = err as { response?: { data?: { message?: string } }; message?: string };
        const message =
          ax.response?.data?.message?.trim()
          || ax.message
          || 'No pudimos obtener la tarifa patrimonial.';
        useWizardStore.getState().setQuoteState('error', message);
        toast.warning('Cotización no disponible', message, 9000);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteSig]);

  const isLoadingQuote = quoteState === 'loading';
  const hasRealQuote = quoteState === 'ready' && Boolean(quote);
  const annualUsd = hasRealQuote ? quote!.mprimaext : 0;
  const freqAmounts = resolveFrecuenciaAmounts(hasRealQuote ? quote : null, activeFrecuencia, {
    quoteBasis: 'annual-total',
  });
  const isFraccionado = hasRealQuote && freqAmounts.cuotas > 1;
  const displayUsd = isFraccionado ? freqAmounts.installmentUsd : annualUsd;
  const displayVes = isFraccionado ? freqAmounts.installmentVes : (quote?.mprima ?? 0);
  const showExtraRecaudos = hasRealQuote && requiresEmbarcacionesExtraDocs(esEmbarcacion, annualUsd);

  return (
    <div className="animate-fade-in space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap -mt-2">
        <p className="text-slate-500 text-sm leading-relaxed max-w-md">
          Selecciona el plan patrimonial para asegurar el bien o inmueble.
        </p>
        <div className="flex items-center gap-2 flex-wrap">
          {embarcacionUsoCategoria && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-sky-50 border border-sky-200 text-xs font-bold text-sky-700">
              <Ship size={11} />
              <span>
                {embarcacionUsoCategoria === 'recreo'
                  ? 'Planes de Uso Recreo'
                  : 'Planes de Uso Comercial'}
              </span>
            </span>
          )}
          {patrimoniales?.datosBien && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-50 border border-indigo-200 text-xs font-bold text-indigo-700">
              <Building2 size={11} />
              <span className="truncate max-w-[200px]">
                {patrimoniales.datosBien}
                {patrimoniales.tipo && ` · ${patrimoniales.tipo}`}
              </span>
            </span>
          )}
        </div>
      </div>

      {/* Selector de Productor (Backoffice Sis2000 - solo para roles no-productor) */}
      {showProductorSelector && (
        <div className="rounded-2xl border-2 border-indigo-100 bg-gradient-to-r from-indigo-50/60 via-white to-violet-50/40 p-4 sm:p-5 shadow-sm">
          <div className="flex items-center justify-between gap-2 mb-2">
            <label className="text-[0.68rem] font-black text-indigo-950 uppercase tracking-widest inline-flex items-center gap-1.5">
              <UserCheck size={14} className="text-indigo-600" />
              Productor asociado a la póliza *
            </label>
            {selectedProductorId && (
              <span className="text-[0.65rem] font-bold text-indigo-700 bg-indigo-100/80 px-2 py-0.5 rounded-full">
                Cód: {selectedProductorId}
              </span>
            )}
          </div>
          <SearchSelect
            options={brokers.map((b) => ({ value: String(b.code), label: `${b.code} - ${b.label}` }))}
            value={selectedProductorId || undefined}
            onChange={(val, lbl) => handleSelectProductor(val, lbl)}
            placeholder="Seleccione el productor..."
            loading={brokersLoading}
            disabled={brokersLoading}
            noOptionsText="No se encontraron productores"
          />
          {!selectedProductorId ? (
            <p className="text-[0.72rem] font-semibold text-amber-700 mt-2">
              Selecciona el productor para consultar y calcular los planes autorizados para la emisión.
            </p>
          ) : (
            <p className="text-[0.72rem] font-medium text-slate-500 mt-1.5">
              La póliza emitida quedará asociada a este productor en Sis2000.
            </p>
          )}
        </div>
      )}

      {/* Selectores */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Selector de plan */}
        <div>
          <label className="text-[0.62rem] font-black text-slate-500 uppercase tracking-widest mb-2 inline-flex items-center gap-1.5">
            <Star size={11} className="text-indigo-500" />
            Plan patrimonial
          </label>
          <div className="relative group">
            <div className={`absolute left-3 top-1/2 -translate-y-1/2 w-9 h-9 rounded-lg grid place-items-center pointer-events-none transition-all ${selectedPlan
              ? 'bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-[0_4px_14px_rgba(99,102,241,0.3)]'
              : 'bg-slate-100 text-slate-500'
              }`}>
              {plansLoading ? <Loader2 size={14} className="animate-spin" /> : <Check size={15} strokeWidth={2.5} />}
            </div>
            <select
              value={selectedPlan?.cplan ?? ''}
              onChange={(e) => {
                const found = visiblePlans.find((p) => p.cplan === e.target.value);
                if (found) setCategory(found.name);
                setSelectedPlan(found ?? null);
              }}
              disabled={plansLoading || visiblePlans.length === 0}
              className="w-full pl-14 pr-10 py-3.5 rounded-xl border-2 border-slate-200 bg-white text-sm font-bold text-slate-900 appearance-none cursor-pointer hover:border-indigo-300 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100 transition-all disabled:opacity-50 disabled:cursor-not-allowed disabled:bg-slate-50"
            >
              {plansLoading ? (
                <option value="">Cargando planes...</option>
              ) : showProductorSelector && !selectedProductorId ? (
                <option value="">Selecciona un productor primero</option>
              ) : plansError ? (
                <option value="">Error al cargar planes</option>
              ) : visiblePlans.length === 0 ? (
                <option value="">Sin planes disponibles</option>
              ) : (
                <>
                  <option value="" disabled>— Elige un plan —</option>
                  {visiblePlans.map((p) => (
                    <option key={p.cplan} value={p.cplan ?? ''}>{p.name}</option>
                  ))}
                </>
              )}
            </select>
            <ChevronDown size={16} className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" />
          </div>
        </div>

        {/* Selector de frecuencia */}
        <div>
          <label className="text-[0.62rem] font-black text-slate-500 uppercase tracking-widest mb-2 inline-flex items-center gap-1.5">
            <CalendarClock size={11} className="text-emerald-500" />
            Frecuencia de pago
          </label>
          <div className="relative group">
            <div className={`absolute left-3 top-1/2 -translate-y-1/2 w-9 h-9 rounded-lg grid place-items-center pointer-events-none transition-all ${activeFrecuencia
              ? 'bg-gradient-to-br from-emerald-500 to-teal-500 text-white shadow-[0_4px_14px_rgba(16,185,129,0.3)]'
              : 'bg-slate-100 text-slate-500'
              }`}>
              {frecLoading ? <Loader2 size={14} className="animate-spin" /> : <CalendarClock size={15} strokeWidth={2.5} />}
            </div>
            <select
              value={activeFrecuencia}
              onChange={(e) => setRcv({ frecuencia: e.target.value })}
              disabled={frecLoading || apiFrecuencias.length === 0 || !selectedPlan}
              className="w-full pl-14 pr-10 py-3.5 rounded-xl border-2 border-slate-200 bg-white text-sm font-bold text-slate-900 appearance-none cursor-pointer hover:border-indigo-300 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100 transition-all disabled:opacity-50 disabled:cursor-not-allowed disabled:bg-slate-50"
            >
              {frecLoading ? (
                <option value="">Cargando...</option>
              ) : !selectedPlan ? (
                <option value="">Selecciona un plan primero</option>
              ) : apiFrecuencias.length === 0 ? (
                <option value="">Sin frecuencias</option>
              ) : (
                apiFrecuencias.map((f) => (
                  <option key={f.code} value={String(f.code)}>{f.label}</option>
                ))
              )}
            </select>
            <ChevronDown size={16} className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" />
          </div>
        </div>
      </div>

      {/* Detalle del plan + prima */}
      {selectedPlan ? (
        <article className="relative rounded-2xl border-2 border-indigo-500/40 bg-gradient-to-br from-indigo-50/90 via-violet-50/40 to-white p-4 sm:p-6 shadow-[0_24px_48px_-12px_rgba(15,26,90,0.22)] animate-spring-in overflow-hidden">
          <div className="absolute -top-12 -right-12 w-40 h-40 rounded-full bg-indigo-500/12 blur-3xl pointer-events-none" />
          <div className="relative">
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4 mb-5">
              <div className="min-w-0 flex-1">
                <span className="inline-block px-2 py-0.5 rounded-md bg-white text-slate-500 text-[0.62rem] font-bold mb-2 uppercase tracking-wider border border-slate-200">
                  {selectedPlan.tag}
                </span>
                <h3 className="font-display font-black text-slate-900 text-xl sm:text-2xl leading-tight break-words">{selectedPlan.name}</h3>
                <p className="text-xs text-slate-500 mt-1.5 leading-relaxed max-w-md">{selectedPlan.desc}</p>
                {quoteState === 'error' && (
                  <p className="mt-3 text-xs font-semibold text-rose-700 bg-rose-50 px-3 py-2 rounded-md border border-rose-200 leading-relaxed normal-case">
                    <AlertTriangle size={12} strokeWidth={2.4} className="inline mr-1 -mt-0.5" />
                    {quoteError || 'No se pudo obtener la cotización del plan seleccionado.'}
                  </p>
                )}
              </div>

              <div className="w-full sm:w-auto sm:shrink-0 text-left sm:text-right">
                <div className="flex items-end gap-1 sm:justify-end">
                  <span className="text-base sm:text-[1.2rem] font-display font-black text-slate-500 leading-none pb-1 sm:pb-2">$</span>
                  {isLoadingQuote && !hasRealQuote ? (
                    <span className="text-4xl sm:text-5xl font-display font-black gradient-text-indigo leading-none inline-flex items-center gap-2">
                      <Loader2 size={28} className="animate-spin opacity-70" />
                      <span className="opacity-50">---</span>
                    </span>
                  ) : (
                    <span className="text-4xl sm:text-5xl font-display font-black gradient-text-indigo leading-none tabular-nums">
                      <AnimatedCounter value={displayUsd} duration={500} decimals={hasRealQuote ? 2 : 0} />
                    </span>
                  )}
                </div>
                <p className="text-[0.7rem] text-slate-500 font-semibold mt-1 uppercase">
                  {freqAmounts.periodSuffix}
                </p>
                {hasRealQuote && displayVes > 0 && (
                  <p className="text-[0.65rem] font-bold text-indigo-700/80 mt-1.5 tabular-nums">
                    ≈ Bs {displayVes.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </p>
                )}
                {isFraccionado && freqAmounts.annualUsd > 0 && (
                  <p className="text-[0.65rem] font-semibold text-slate-500 mt-1 tabular-nums">
                    Prima anual: ${freqAmounts.annualUsd.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} · {freqAmounts.cuotas} cuotas
                  </p>
                )}
              </div>
            </div>

            <div className="divider-soft mb-5" />

            <p className="text-[0.62rem] font-black text-slate-500 uppercase tracking-widest mb-3 inline-flex items-center gap-1.5">
              <Shield size={11} className="text-indigo-500" />
              Coberturas y beneficios incluidos
            </p>

            {quote?.coberturas && quote.coberturas.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {quote.coberturas.map((c, i) => {
                  const coverageName = (c.name || c.xcobertura || (c as unknown as Record<string, string>).xdescripcion || (c as unknown as Record<string, string>).xdescripcion_l || '').trim();
                  const suma = c.sumaAsegurada ?? c.msuma ?? c.msumamax ?? 0;
                  return (
                    <div key={i} className="flex items-center justify-between p-3 rounded-xl bg-slate-50/80 border border-slate-100 text-xs">
                      <span className="font-semibold text-slate-800 flex items-center gap-2">
                        <span className="w-4 h-4 rounded-full bg-emerald-500 text-white grid place-items-center flex-shrink-0 shadow-[0_2px_8px_rgba(16,185,129,0.3)]">
                          <Check size={9} strokeWidth={3.5} />
                        </span>
                        {coverageName || `Cobertura ${c.ccobertura || i + 1}`}
                      </span>
                      {suma != null && suma > 0 && (
                        <span className="font-bold text-indigo-700 ml-2">
                          ${suma.toLocaleString('en-US')}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2.5">
                {selectedPlan.benefits.map((b) => (
                  <li key={b} className="flex items-start gap-2 text-xs text-slate-700">
                    <span className="w-4 h-4 rounded-full bg-emerald-500 text-white grid place-items-center flex-shrink-0 mt-0.5 shadow-[0_2px_8px_rgba(16,185,129,0.3)]">
                      <Check size={9} strokeWidth={3.5} />
                    </span>
                    <span className="leading-relaxed font-medium">{b}</span>
                  </li>
                ))}
              </ul>
            )}

            <div className="mt-5 pt-4 border-t border-indigo-100/80 flex items-center justify-between gap-2 flex-wrap">
              <div className="inline-flex items-center gap-1.5 text-[0.7rem] font-bold text-indigo-600">
                <ShieldCheck size={11} />
                Plan patrimonial seleccionado
              </div>
            </div>
          </div>
        </article>
      ) : (
        <div className="text-center py-14 px-4 rounded-2xl border-2 border-dashed border-slate-200 bg-gradient-to-br from-slate-50/70 to-white">
          <div className="w-14 h-14 rounded-2xl bg-white border border-slate-200 grid place-items-center mx-auto mb-3 shadow-sm">
            <Shield size={22} className="text-slate-500" />
          </div>
          <p className="text-sm text-slate-500 font-medium">
            {plansLoading
              ? 'Cargando planes disponibles...'
              : showProductorSelector && !selectedProductorId
                ? 'Selecciona un productor para ver los planes disponibles.'
                : 'Elige un plan en el selector para ver la cotización.'}
          </p>
        </div>
      )}

      {/* Documentación adicional requerida cuando prima anual > USD 200 (Embarcaciones) */}
      {showExtraRecaudos && (
        <section className="rounded-2xl border-2 border-amber-200 bg-amber-50/60 p-4 sm:p-5 shadow-sm space-y-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-700 grid place-items-center shrink-0">
              <FileText size={18} />
            </div>
            <div className="min-w-0">
              <h4 className="text-sm font-black text-amber-950">
                Documentación adicional requerida (Prima &gt; USD 200)
              </h4>
              <p className="text-xs text-amber-800/90 mt-0.5 leading-relaxed">
                Por superar el umbral de USD 200 de prima anual, adjunta los siguientes 3 recaudos en formato JPG, PNG o PDF para poder continuar.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3">
            {EMBARCACIONES_RECAUDOS_MAYOR_200.map((slot) => {
              const uploaded = patrimoniales?.recaudosAdicionales?.[slot.key];
              const slotState = recaudoStatus[slot.key];
              const isUploading = slotState?.status === 'uploading';
              const hasFile = Boolean(uploaded?.url);
              const hasError = slotState?.status === 'error';

              return (
                <div
                  key={slot.key}
                  className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 p-3.5 rounded-xl bg-white border border-amber-200/80"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-bold text-slate-900">{slot.label}</span>
                      {hasFile && !isUploading && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-[0.65rem] font-bold text-emerald-700">
                          <FileCheck2 size={11} />
                          Cargado
                        </span>
                      )}
                      {isUploading && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-200 text-[0.65rem] font-bold text-indigo-700">
                          <Loader2 size={11} className="animate-spin" />
                          Subiendo…
                        </span>
                      )}
                    </div>
                    <p className="text-[0.72rem] text-slate-500 mt-0.5">{slot.description}</p>
                    {hasFile && uploaded?.name && (
                      <p className="text-[0.7rem] font-semibold text-emerald-700 mt-1 truncate">
                        {uploaded.name}
                      </p>
                    )}
                    {hasError && slotState?.error && (
                      <p className="text-[0.7rem] font-semibold text-rose-600 mt-1">
                        Error: {slotState.error}
                      </p>
                    )}
                  </div>

                  <label
                    className={`inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold border transition-all shrink-0 ${
                      isUploading
                        ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
                        : hasFile
                          ? 'bg-white text-indigo-700 border-indigo-200 hover:bg-indigo-50 cursor-pointer'
                          : 'bg-indigo-600 text-white border-indigo-600 hover:bg-indigo-700 cursor-pointer'
                    }`}
                  >
                    {isUploading ? (
                      <>
                        <Loader2 size={13} className="animate-spin" />
                        <span>Subiendo…</span>
                      </>
                    ) : (
                      <>
                        <Upload size={13} />
                        <span>{hasFile ? 'Cambiar' : 'Adjuntar'}</span>
                      </>
                    )}
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp,application/pdf"
                      disabled={isUploading}
                      className="sr-only"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file) {
                          void handleUploadRecaudo(slot.key, slot.label, file);
                        }
                      }}
                    />
                  </label>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}

