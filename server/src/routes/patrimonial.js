/**
 * Rutas del producto Patrimonial (Riesgos Generales) — cramo 20.
 *
 *   GET  /api/patrimonial/planes?cramo=20     → planes vigentes para riesgos generales
 *   POST /api/patrimonial/cotizacion           → cotización vía quote-generalRisks
 *   POST /api/patrimonial/quote-generalRisks   → alias directo para cotización
 *   POST /api/patrimonial/emision              → cotiza + formatea + emite vía generalRisks
 *   POST /api/patrimonial/generalRisks         → alias directo para emisión
 */
const express = require('express');
const axios = require('axios');
const patrimonialClient = require('../services/patrimonialClient');
const nestApiClient = require('../services/nestApiClient');
const { mapWizardToGeneralRisksEmitDto } = require('../services/patrimonialMapper');
const { recargoPctDelEstado } = require('../lib/scoringFlujos');
const { resolveIngresoCajaAfterPayment } = require('../services/collectionAfterPayment');
const { avisarCobroPorWhatsapp } = require('../services/whatsappAvisoCobro');
const { recordFuneralEmissionFlexible } = require('../services/nexusFuneralSubmission');
const { archiveExpedienteAfterEmit } = require('../services/expedienteArchive');

const { resolveEntityContext } = require('../services/canalClient');
const { puedeElegirProductor, withNexusMetadata } = require('../lib/nexusMetadata');

const router = express.Router();
const DEFAULT_RAMO = patrimonialClient.DEFAULT_RAMO || 28;

function patrimonialCanalMeta(req) {
  const q = req.query || {};
  const b = req.body || {};
  const stateMeta = b.metadataCanal || b.state?.metadataCanal || {};
  const hasVerifiedAuth = Boolean(
    req.nexusMetadata && typeof req.nexusMetadata === 'object' && Object.keys(req.nexusMetadata).length > 0
  );

  const meta = { ...(req.nexusMetadata || {}) };

  // Contexto general (no sensible de actor)
  const generalKeys = [
    'cgestor', 'cgestor_in', 'cproducto',
    'cusuario', 'ccanalalt', 'ccanalalt_in', 'cscanalalt', 'cscanalalt_in',
  ];
  for (const key of generalKeys) {
    if (q[key] != null && String(q[key]).trim() !== '') {
      meta[key] = String(q[key]).trim();
    }
  }

  // Si viene selección de productor en body o en state.metadataCanal
  // GET /planes no tiene body: el frontend envia la seleccion por query (appendSsoCanalQuery).
  const rawProductor = b.cproductor ?? stateMeta.cproductor ?? q.cproductor;
  const isSelected = Boolean(
    stateMeta.productorSeleccionado === true
    || (b.cproductor != null && String(b.cproductor).trim() !== '')
    || (q.cproductor != null && String(q.cproductor).trim() !== '')
  );

  const canChoose = puedeElegirProductor(req.nexusMetadata || {});

  if (canChoose && isSelected && rawProductor != null && String(rawProductor).trim() !== '') {
    const prod = String(rawProductor).trim();
    // No enumerable: no viaja al spread de meta hacia los clientes de Nest.
    Object.defineProperty(meta, 'seleccionAplicada', { value: true, enumerable: false });
    meta.cproductor = prod;
    meta.centidad = String(b.centidad ?? stateMeta.centidad ?? q.centidad ?? 'P').trim();
    meta.citem = String(b.citem ?? stateMeta.citem ?? q.citem ?? prod).trim();
  } else if (!hasVerifiedAuth) {
    // Modo standalone local / sin autenticación JWT: fallback a query / body
    const prod = b.cproductor ?? stateMeta.cproductor ?? q.cproductor;
    if (prod != null && String(prod).trim() !== '') meta.cproductor = String(prod).trim();
    const ent = b.centidad ?? stateMeta.centidad ?? q.centidad;
    if (ent != null && String(ent).trim() !== '') meta.centidad = String(ent).trim();
    const item = b.citem ?? stateMeta.citem ?? q.citem;
    if (item != null && String(item).trim() !== '') meta.citem = String(item).trim();
  } else {
    // Con JWT verificado y sin permiso de elección: cproductor, centidad y citem se blindan estrictamente con el JWT
    if (req.nexusMetadata.cproductor) {
      meta.cproductor = String(req.nexusMetadata.cproductor).trim();
      meta.centidad = String(req.nexusMetadata.centidad || 'P').trim();
      meta.citem = String(req.nexusMetadata.citem || req.nexusMetadata.cproductor).trim();
    } else {
      delete meta.cproductor;
      delete meta.centidad;
      delete meta.citem;
    }
  }

  // El ramo del JWT SSO manda; la query/body solo cubre el caso sin metadata.
  if (meta.cramo == null || String(meta.cramo).trim() === '') {
    const cramo = parseInt(String(b.cramo ?? stateMeta.cramo ?? q.cramo ?? ''), 10);
    if (Number.isFinite(cramo)) meta.cramo = cramo;
  } else {
    meta.cramo = Number(meta.cramo);
  }
  return meta;
}

function asRecord(value) {
  return value && typeof value === 'object' ? value : {};
}

function resolveSubmissionRefs(state) {
  const payload = asRecord(state?.checkoutPayload);
  const canal = asRecord(state?.metadataCanal);
  return {
    submissionId: String(
      state?.patrimonialSubmissionId
      || state?.funeralSubmissionId
      || payload.patrimonialSubmissionId
      || payload.funeralSubmissionId
      || canal.patrimonialSubmissionId
      || canal.funeralSubmissionId
      || '',
    ).trim(),
    paymentSid: String(state?.paymentSid || state?.sid || payload.paymentSid || '').trim(),
    sessionId: String(
      state?.originSessionId
      || payload.originSessionId
      || canal.originSessionId
      || state?.sessionId
      || payload.sessionId
      || '',
    ).trim(),
  };
}

// ── GET /planes ─────────────────────────────────────────────────────────────
router.get('/planes', async (req, res) => {
  const meta = patrimonialCanalMeta(req);
  const entity = resolveEntityContext(meta);
  const cramo = Number.isFinite(Number(meta.cramo)) ? Number(meta.cramo) : DEFAULT_RAMO;
  try {
    const { planes } = await patrimonialClient.getPlanesPatrimonial(cramo, {
      ...meta,
      centidad: entity?.centidad || meta.centidad,
      citem: entity?.citem || meta.citem,
    });
    res.json({ success: true, planes });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const status = err.httpStatus === 400 ? 400 : 502;
    console.error('[patrimonial/planes]', msg);
    res.status(status).json({
      success: false,
      code: err.code || 'PATRIMONIAL_PLANES_ERROR',
      message: `No se pudieron obtener los planes patrimoniales: ${msg}`,
    });
  }
});

/**
 * Convierte una tasa positiva válida (solo number finito o string numérico no vacío).
 * Rechaza booleanos, objetos y arreglos que Number() coerciona indebidamente (p. ej. true -> 1).
 */
function parseOptionalPositiveRate(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return undefined;
    const n = Number(trimmed);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }
  return undefined;
}

/**
 * Detecta cotizaciones heredadas previas al fix de tasa BCV donde ptasa=1 es artificial:
 * - falta mprima o es 0 con mprimaext > 0 (objeto precalculado sin Bs),
 * - el cociente mprima / mprimaext contradice 1 Bs/$ (p. ej. 60000 / 120 = 500 vs ptasa = 1), o
 * - coberturas sin mprima > 0 (mprima sintetizado por totalPrimaExt * 1).
 */
function hasInconsistentLegacyQuoteRate(quote) {
  if (!quote || typeof quote !== 'object') return false;
  const ptasa = parseOptionalPositiveRate(quote.ptasa);
  if (ptasa !== 1) return false;
  const mprimaext = parseOptionalPositiveRate(quote.mprimaext);
  if (mprimaext == null) return false;
  const mprima = parseOptionalPositiveRate(quote.mprima);
  if (mprima == null) return true;
  if (Math.abs((mprima / mprimaext) - 1) > 0.05) return true;
  if (Array.isArray(quote.coberturas) && quote.coberturas.length > 0) {
    const hasPositiveCoverageBs = quote.coberturas.some(
      (c) => parseOptionalPositiveRate(c?.mprima) != null,
    );
    if (!hasPositiveCoverageBs) return true;
  }
  return false;
}

/** Tolerancia relativa entre la tasa enviada por el cliente y la tasa BCV vigente del servidor. */
const CLIENT_RATE_TOLERANCE = 0.005;

function isEmbarcacionesSource(source) {
  if (!source || typeof source !== 'object') return false;
  return String(source.cproducto ?? '').trim().toUpperCase() === 'EMB'
    || String(source.xform ?? '').toLowerCase().includes('embarcacion');
}

const EMBARCACIONES_EXTRA_DOCS_THRESHOLD_USD = 200;
const EMBARCACIONES_EXTRA_DOC_KEYS = [
  'recibo_servicio',
  'referencia_bancaria',
  'declaracion_islr',
];

function getMissingEmbarcacionesExtraDocs(state) {
  const recaudos = state?.patrimoniales?.recaudosAdicionales;
  const documents = state?.documents;
  return EMBARCACIONES_EXTRA_DOC_KEYS.filter((key) => {
    const recaudoUrl = typeof recaudos?.[key]?.url === 'string' ? recaudos[key].url.trim() : '';
    const docUrl = typeof documents?.[key]?.file?.url === 'string' ? documents[key].file.url.trim() : '';
    return !recaudoUrl && !docUrl;
  });
}

/** Detecta el flujo de Embarcaciones (cproducto EMB o xform de embarcación). */
function isEmbarcacionesFlow(state, req) {
  return [state?.metadataCanal, req?.nexusMetadata, state?.selectedPlan, state]
    .some(isEmbarcacionesSource);
}

// ── POST /cotizacion /quote-generalRisks ──────────────────────────────────────
async function handleQuote(req, res) {
  const body = req.body || {};
  const cplan = String(
    body.cplan ||
    body.state?.selectedPlan?.cplan ||
    body.plan ||
    '',
  ).trim();

  const meta = patrimonialCanalMeta(req);
  const entity = resolveEntityContext(meta);

  const cramo = [body.cramo, body.state?.cramo, body.state?.metadataCanal?.cramo, meta.cramo, DEFAULT_RAMO]
    .map((v) => Number(v))
    .find((v) => Number.isFinite(v) && v > 0);

  const ifrecuencia = String(
    body.ifrecuencia ||
    body.frecuencia ||
    body.state?.rcv?.frecuencia ||
    body.state?.frecuencia ||
    'A',
  ).trim();

  // La tasa nunca se toma del cliente: quoteGeneralRisks resuelve la tasa BCV vigente en servidor.
  const cuotas = body.cuotas != null
    ? Number(body.cuotas)
    : (body.ncuota != null ? Number(body.ncuota) : (body.state?.cuotas != null ? Number(body.state.cuotas) : 1));

  const pdescuento = Number(body.pdescuento ?? 0);
  // Cuestionario de scoring: solo con SCORING_RECARGO_NO_PERSONAS=true y estado con cuestionario completado.
  const precargoCuestionario = body.precargo == null && body.state ? await recargoPctDelEstado(body.state) : 0;
  const precargo = Number(body.precargo ?? 0) + precargoCuestionario;

  if (!cplan) {
    return res.status(400).json({
      success: false,
      status: false,
      code: 'MISSING_PLAN',
      message: 'cplan es obligatorio para cotizar.',
    });
  }

  const cproductor = meta.cproductor;
  const centidad = entity?.centidad || meta.centidad || (cproductor ? 'P' : undefined);
  const citem = entity?.citem || meta.citem || (cproductor ? String(cproductor) : undefined);
  // El canal solo se envia a la cotizacion si hubo un productor elegido y autorizado; sin
  // seleccion, el payload queda igual que antes (no depende de que Nest acepte estos campos).
  const canalCotizacion = meta.seleccionAplicada ? { cproductor, centidad, citem } : {};

  try {
    const quote = await patrimonialClient.quoteGeneralRisks({
      cramo,
      cplan,
      cuotas,
      ifrecuencia,
      pdescuento,
      precargo,
      ...canalCotizacion,
    });

    return res.json({
      success: true,
      status: true,
      mprima: quote.mprima,
      mprimaext: quote.mprimaext,
      ptasa: quote.ptasa,
      ptasamon: quote.ptasa,
      sumaAsegurada: quote.sumaAsegurada,
      coberturas: quote.coberturas,
      data: quote.data,
      recordset: quote.recordset,
      metadata: {
        cramo,
        cplan,
        ifrecuencia,
        cproductor,
        centidad,
        citem,
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[patrimonial/cotizacion]', msg);
    return res.status(err.httpStatus || 502).json({
      success: false,
      status: false,
      code: err.code || 'PATRIMONIAL_QUOTE_ERROR',
      message: `No se pudo cotizar el plan patrimonial: ${msg}`,
      stage: 'quote',
    });
  }
}

router.post('/cotizacion', handleQuote);
router.post('/quote-generalRisks', handleQuote);

// ── POST /emision /generalRisks ───────────────────────────────────────────────
async function handleEmit(req, res) {
  const { state: rawState, plan: bodyPlan, frecuencia } = req.body || {};
  const state = withNexusMetadata(rawState, req.nexusMetadata);

  if (!state || !state.tomador) {
    // Si viene en el formato directo generalRisks (keys, tomador, bien_asegurado...)
    if (req.body?.keys && req.body?.tomador && req.body?.bien_asegurado) {
      try {
        const emitted = await patrimonialClient.createEmissionGeneralRisk(req.body);
        return res.status(201).json({
          success: true,
          status: true,
          message: emitted.message || 'Póliza generada exitosamente',
          cnpoliza: emitted.cnpoliza,
          urlpoliza: emitted.urlpoliza,
          lapso: emitted.lapso,
          mes: emitted.mes,
          cnrecibo: emitted.cnrecibo,
          ncuota: emitted.ncuota,
          policy: {
            number: emitted.cnpoliza,
            cnpoliza: emitted.cnpoliza,
            cnrecibo: emitted.cnrecibo,
            urlpoliza: emitted.urlpoliza,
            lapso: emitted.lapso,
            mes: emitted.mes,
            ncuota: emitted.ncuota,
            emittedAt: new Date().toISOString(),
          },
        });
      } catch (directErr) {
        return res.status(directErr.httpStatus || 502).json({
          success: false,
          status: false,
          code: directErr.code || 'PATRIMONIAL_EMIT_ERROR',
          message: directErr.message,
          stage: 'emit',
        });
      }
    }

    return res.status(400).json({
      success: false,
      status: false,
      code: 'MISSING_STATE',
      message: 'state.tomador o payload generalRisks (keys, tomador, bien_asegurado) requerido para emitir la póliza.',
    });
  }

  const cplan = bodyPlan || state.selectedPlan?.cplan || state.cplan;
  if (!cplan) {
    return res.status(400).json({
      success: false,
      status: false,
      code: 'MISSING_PLAN',
      message: 'cplan es obligatorio para emitir. Debe venir del plan elegido (SSO/catálogo), no de un valor fijo de laboratorio.',
    });
  }
  const cramo = [state.cramo, state.metadataCanal?.cramo, patrimonialCanalMeta(req).cramo, DEFAULT_RAMO]
    .map((v) => Number(v))
    .find((v) => Number.isFinite(v) && v > 0);
  const ifrecuencia = frecuencia || state.rcv?.frecuencia || state.frecuencia || 'A';
  if (hasInconsistentLegacyQuoteRate(state.quote)) {
    return res.status(409).json({
      success: false,
      status: false,
      code: 'STALE_QUOTE_RATE',
      message: 'La cotización tiene una tasa desactualizada (1 Bs/$). Vuelve al paso de plan para recotizar con la tasa BCV vigente antes de emitir.',
      stage: 'emit',
    });
  }
  const cuotas = state.cuotas != null ? Number(state.cuotas) : 1;

  // Tasa BCV autoritativa del servidor (la del cliente solo se usa para detectar cotizaciones viejas).
  let liveBcvRate = 0;
  try {
    liveBcvRate = await patrimonialClient.fetchCurrentBcvUsdRate();
  } catch (rateErr) {
    console.warn('[patrimonial/emision] error consultando tasa BCV:', rateErr?.message);
    liveBcvRate = 0;
  }
  if (!(liveBcvRate > 0)) {
    return res.status(503).json({
      success: false,
      status: false,
      code: 'BCV_RATE_UNAVAILABLE',
      message: 'No se pudo obtener la tasa BCV vigente para emitir. Intente nuevamente.',
      stage: 'emit',
    });
  }
  const clientRateValues = [state.quote?.ptasa, state.ptasamon]
    .filter((v) => v != null && !(typeof v === 'string' && v.trim() === ''));
  // Tasa con la que se emite: siempre una tasa oficial del servidor, nunca el valor crudo del cliente.
  // La emisión ocurre después del pago: si la cotización se hizo con la tasa oficial de un día
  // previo reciente (p. ej. se cruzó de día), se emite con esa tasa oficial en lugar de bloquear.
  let emitRate = liveBcvRate;
  let staleClientRate = false;
  const resolvedRates = [];
  for (const raw of clientRateValues) {
    const clientRate = parseOptionalPositiveRate(raw);
    if (clientRate == null) {
      staleClientRate = true;
      break;
    }
    if (Math.abs(clientRate - liveBcvRate) / liveBcvRate <= CLIENT_RATE_TOLERANCE) {
      resolvedRates.push(liveBcvRate);
      continue;
    }
    let officialRate = 0;
    try {
      officialRate = await patrimonialClient.findRecentBcvUsdRateMatching(clientRate, {
        tolerance: CLIENT_RATE_TOLERANCE,
      });
    } catch (rateErr) {
      console.warn('[patrimonial/emision] error consultando tasas BCV previas:', rateErr?.message);
      officialRate = 0;
    }
    if (!(officialRate > 0)) {
      staleClientRate = true;
      break;
    }
    resolvedRates.push(officialRate);
  }
  if (!staleClientRate && resolvedRates.length > 0) {
    // Todas las tasas informadas deben resolver a la misma tasa oficial.
    if (resolvedRates.some((r) => r !== resolvedRates[0])) staleClientRate = true;
    else emitRate = resolvedRates[0];
  }
  if (staleClientRate) {
    return res.status(409).json({
      success: false,
      status: false,
      code: 'STALE_QUOTE_RATE',
      message: 'La tasa de la cotización no coincide con la tasa BCV vigente. Vuelve al paso de plan para recotizar antes de emitir.',
      stage: 'emit',
    });
  }

  const metaCanal = state.metadataCanal || {};
  const seleccionAplicada = puedeElegirProductor(req.nexusMetadata || {})
    && (rawState?.metadataCanal?.productorSeleccionado === true || rawState?.metadataCanal?.productorSeleccionado === 'true');
  const entity = resolveEntityContext(metaCanal);
  const cproductor = metaCanal.cproductor;
  const centidad = entity?.centidad || metaCanal.centidad || (cproductor ? 'P' : undefined);
  const citem = entity?.citem || metaCanal.citem || (cproductor ? String(cproductor) : undefined);
  const canalCotizacion = seleccionAplicada ? { cproductor, centidad, citem } : {};

  // Revalidación en servidor: si un técnico eligió productor, debe estar habilitado para EMB.
  // Sin selección aplicada se emite con el productor del JWT y no se consulta la lista.
  if (seleccionAplicada && isEmbarcacionesFlow(state, req)) {
    const productorEfectivo = Number(cproductor);
    if (Number.isFinite(productorEfectivo) && productorEfectivo > 0) {
      let allowedBrokers;
      try {
        allowedBrokers = await nestApiClient.getValrepBrokers('EMB');
      } catch (brokersErr) {
        const msg = brokersErr instanceof Error ? brokersErr.message : String(brokersErr);
        console.error('[patrimonial/emision] no se pudo validar productor EMB:', msg);
        return res.status(brokersErr.httpStatus || 502).json({
          success: false,
          status: false,
          code: brokersErr.code || 'BROKERS_FILTER_UNAVAILABLE',
          message: msg,
          stage: 'emit',
        });
      }
      const habilitado = Array.isArray(allowedBrokers)
        && allowedBrokers.some((b) => Number(b.code) === productorEfectivo);
      if (!habilitado) {
        return res.status(403).json({
          success: false,
          status: false,
          code: 'PRODUCTOR_NOT_ALLOWED_FOR_PRODUCT',
          message: 'El productor seleccionado no está habilitado para emitir este producto.',
          stage: 'emit',
        });
      }
    }
  }

  try {
    // 1. Cotiza para autorizar prima y tasa (con una tasa BCV oficial del servidor)
    const cotizacion = await patrimonialClient.quoteGeneralRisks({
      cramo,
      cplan,
      ptasamon: emitRate,
      cuotas,
      ifrecuencia,
      pdescuento: 0,
      // Con la bandera apagada (por defecto) es 0, igual que siempre.
      precargo: await recargoPctDelEstado(state),
      ...canalCotizacion,
    });

    if (
      isEmbarcacionesFlow(state, req)
      && Number(cotizacion?.mprimaext) > EMBARCACIONES_EXTRA_DOCS_THRESHOLD_USD
    ) {
      const missing = getMissingEmbarcacionesExtraDocs(state);
      if (missing.length > 0) {
        return res.status(400).json({
          success: false,
          status: false,
          code: 'MISSING_REQUIRED_DOCS',
          missing,
          message: 'Para primas mayores a USD 200 se requieren recibo de servicio público, referencia bancaria y última declaración de ISLR.',
          stage: 'emit',
        });
      }
    }

    // 2. Construye el payload generalRisks
    const { payload, metadata } = mapWizardToGeneralRisksEmitDto(state, cotizacion, {
      plan: cplan,
      frecuencia: ifrecuencia,
      cramo,
    });

    const meta = state.metadataCanal || {};
    console.log(
      `[patrimonial/emision] metadataCanal cproductor=${meta.cproductor ?? 'default'} ccanalalt=${meta.ccanalalt ?? 'default'} cusuario=${meta.cusuario ?? 'default'}`,
    );

    // 3. Emite contra nest-api generalRisks
    const emitted = await patrimonialClient.createEmissionGeneralRisk(payload);
    const obs = String(state?.patrimoniales?.observacion ?? state?.observacion ?? '').trim().slice(0, 255);
    if (obs && emitted.cnpoliza) {
      try {
        await patrimonialClient.savePolicyObservacion({
          cnpoliza: emitted.cnpoliza, fanopol: emitted.fanopol ?? emitted.lapso,
          fmespol: emitted.fmespol ?? emitted.mes, xobserva: obs, cusuario: meta.cusuario,
        });
      } catch (error) {
        console.warn('[Patrimonial] No se pudo guardar la observación:', error.message);
      }
    }

    // 4. Archiva expediente OCR
    await archiveExpedienteAfterEmit({
      state,
      emission: emitted,
      empresaNombre: req.empresa?.nombre,
      empresaId: req.empresa?.id,
      authToken: req.nexusToken,
    });

    // 5. Genera recibo de caja si aplica
    const emitMetadata = { ...metadata };
    const url_ingreso_caja = await resolveIngresoCajaAfterPayment(state, {
      cnrecibo: emitted.cnrecibo,
      mpagoFallback: cotizacion.mprima,
      metadata: emitMetadata,
    });
    void avisarCobroPorWhatsapp({
      flujo: 'patrimonial/emision',
      centidad: (state.metadataCanal || {}).centidad,
      telefono: state.tomador?.telefono,
      nombre: state.tomador?.nombre,
      apellido: state.tomador?.apellido,
      emission: emitted,
      urlIngresoCaja: url_ingreso_caja,
      metadata: emitMetadata,
    });

    const emissionRecord = {
      cnpoliza: emitted.cnpoliza,
      cnrecibo: emitted.cnrecibo,
      urlpoliza: emitted.urlpoliza,
      url_ingreso_caja,
      lapso: emitted.lapso,
      mes: emitted.mes,
      ncuota: emitted.ncuota,
      emittedAt: new Date().toISOString(),
      quote: {
        mprima: cotizacion.mprima,
        mprimaext: cotizacion.mprimaext,
        ptasa: cotizacion.ptasa,
      },
    };

    // 6. Registra en Nexus historial
    const refs = resolveSubmissionRefs(state);
    try {
      await recordFuneralEmissionFlexible(refs, emissionRecord);
    } catch (saveErr) {
      console.warn('[patrimonial/emision] no se pudo registrar en historial Nexus:', saveErr?.message);
    }

    return res.status(201).json({
      success: true,
      status: true,
      message: emitted.message || 'Póliza generada exitosamente',
      cnpoliza: emitted.cnpoliza,
      urlpoliza: emitted.urlpoliza,
      lapso: emitted.lapso,
      mes: emitted.mes,
      cnrecibo: emitted.cnrecibo,
      ncuota: emitted.ncuota,
      policy: {
        number: emitted.cnpoliza,
        cnpoliza: emitted.cnpoliza,
        cnrecibo: emitted.cnrecibo,
        urlpoliza: emitted.urlpoliza,
        url_ingreso_caja,
        lapso: emitted.lapso,
        mes: emitted.mes,
        ncuota: emitted.ncuota,
        internalPolicyId: metadata.internalPolicyId,
        emittedAt: emissionRecord.emittedAt,
        quote: {
          mprima: cotizacion.mprima,
          mprimaext: cotizacion.mprimaext,
          ptasa: cotizacion.ptasa,
        },
        metadata: emitMetadata,
      },
      emission: emissionRecord,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const httpStatus = err.httpStatus || 502;
    console.error('[patrimonial/emision]', err.code || '', msg);
    return res.status(httpStatus).json({
      success: false,
      code: err.code || 'PATRIMONIAL_EMIT_ERROR',
      message: msg,
      ...(err.endpoint ? { endpoint: err.endpoint } : {}),
      stage: 'emit',
    });
  }
}

router.post('/emision', handleEmit);
router.post('/generalRisks', handleEmit);

// ── POST /recaudos ──────────────────────────────────────────────────────────
async function handleUploadRecaudo(req, res) {
  const rawContentType = req.headers?.['content-type'];
  const contentType = Array.isArray(rawContentType) ? rawContentType[0] : String(rawContentType || '');
  if (!/^multipart\/form-data\b/i.test(contentType.trim())) {
    return res.status(400).json({
      success: false,
      code: 'INVALID_CONTENT_TYPE',
      message: 'Se requiere multipart/form-data para subir recaudos.',
    });
  }

  const ocrBase = String(process.env.OCR_API_URL || 'http://127.0.0.1:4001').replace(/\/$/, '');
  const headers = {
    'content-type': contentType,
  };
  const contentLength = req.headers?.['content-length'];
  if (contentLength != null && String(contentLength).trim() !== '') {
    headers['content-length'] = String(contentLength).trim();
  }
  const internalKey = process.env.EXPEDIENTE_INTERNAL_KEY;
  if (internalKey) {
    headers['x-expediente-key'] = internalKey;
  }
  const empresaId = req.empresa?.id != null ? String(req.empresa.id).trim() : '';
  if (empresaId) {
    headers['x-empresa-id'] = empresaId;
  }
  const empresaNombre = req.empresa?.nombre != null ? String(req.empresa.nombre).trim() : '';
  if (empresaNombre) {
    headers['x-empresa-nombre'] = empresaNombre;
  }

  try {
    const upstream = await axios.post(
      `${ocrBase}/api/documents/upload-internal`,
      req,
      {
        headers,
        maxBodyLength: 26 * 1024 * 1024,
        maxContentLength: 26 * 1024 * 1024,
        timeout: 30000,
        validateStatus: () => true,
      },
    );
    const payload = upstream.data && typeof upstream.data === 'object'
      ? upstream.data
      : {
        success: upstream.status >= 200 && upstream.status < 300,
        message: typeof upstream.data === 'string' && upstream.data.trim()
          ? upstream.data.trim()
          : 'Respuesta inesperada del servicio documental.',
      };
    return res.status(upstream.status).json(payload);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[patrimonial/recaudos]', msg);
    return res.status(502).json({
      success: false,
      code: 'OCR_UPLOAD_UNAVAILABLE',
      message: 'No se pudo subir el recaudo al servicio documental.',
    });
  }
}

router.post('/recaudos', handleUploadRecaudo);

module.exports = router;
module.exports.handleEmit = handleEmit;
module.exports.handleQuote = handleQuote;
module.exports.handleUploadRecaudo = handleUploadRecaudo;
// Expuesto solo para pruebas.
module.exports.patrimonialCanalMeta = patrimonialCanalMeta;
