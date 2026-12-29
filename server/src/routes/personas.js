/**
 * Rutas del producto Funerario (personas) — ramo 9.
 *
 *   GET  /api/personas/planes?cramo=9   → planes del canal SSO (no lista fija)
 *   POST /api/personas/cotizacion       → cotización (getCotizacionPer)
 *   POST /api/personas/validacion       → póliza vigente (paso 4, antes del técnico)
 *   POST /api/personas/emision          → cotiza + valida + emite (pasos 4–6)
 *
 * Estas rutas hablan con nest-api (módulo personas, QA por defecto) vía
 * personasClient.js. Multi-tenant: protegidas por nexusAuth (montadas en index.js).
 */
const express = require('express');
const personasClient = require('../services/personasClient');
const personasMapper = require('../services/personasMapper');
const { resolveNedadAsegurado } = personasMapper;
const { assertPersonasCanEmit } = require('../services/assertPersonasCanEmit');
const { resolveIngresoCajaAfterPayment } = require('../services/collectionAfterPayment');
const { registrarPendiente } = require('../services/postEmisionPendiente');
const {
  recordFuneralEmissionFlexible,
} = require('../services/nexusFuneralSubmission');
const { registerIssuedPolicy } = require('../services/nexusEmisionFeed');
const { archiveExpedienteAfterEmit } = require('../services/expedienteArchive');
const { resolveEntityContext } = require('../services/canalClient');
const { isPersonasCplan, resolvePersonasCramo, isRamo5DeViajeroLocal } = require('../lib/funerarioPlan');
const { fetchPlanesV2 } = require('../services/planesClient');
const { resolveQuestionsForPlan } = require('../config/funeralHealthQuestions');
const { fetchCatalogoProductos } = require('../services/productosCatalogoClient');
const { productLabelFromMeta } = require('../config/healthQuestionsByRamo');
const { construirProductosScoring } = require('../config/productosScoring');
const { adjustPremiumByAnswers } = require('../lib/healthPremiumAdjust');
const { renovacionDeState, esLaPolizaQueSeRenueva } = require('../lib/renovacion');
const { classifyPersonasError } = require('../lib/personasErrorClass');

const PLAN_NO_DISPONIBLE = {
  success: false,
  code: 'PLAN_NOT_AVAILABLE',
  message: 'Este plan ya no está disponible. Vuelve a elegir tu plan para continuar.',
};

function asRecord(value) {
  return value && typeof value === 'object' ? value : {};
}

/** Refs para persistir la póliza en Nexus (cualquier empresa). */
function resolveFuneralRefs(state) {
  const payload = asRecord(state?.checkoutPayload);
  const canal = asRecord(state?.metadataCanal);
  return {
    submissionId: String(
      state?.funeralSubmissionId
      || payload.funeralSubmissionId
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

/** Fusiona metadata SSO del JWT (nexusAuth) en state.metadataCanal — igual que RCV. */
function withNexusMetadata(state, nexusMetadata) {
  if (!state || typeof state !== 'object') return state;
  if (!nexusMetadata || typeof nexusMetadata !== 'object' || !Object.keys(nexusMetadata).length) {
    return state;
  }
  return {
    ...state,
    metadataCanal: { ...(state.metadataCanal || {}), ...nexusMetadata },
  };
}

const router = express.Router();

const DEFAULT_RAMO = parseInt(process.env.LAMUNDIAL_RAMO_PERSON, 10) || 9;

/** Ramos con prima por días (viajero ramo 5 y viaje local ramo 25). */
const VIAJERO_RAMOS = new Set([5, 25]);

/**
 * Fraccionadas (igual que RCV): se cotiza la prima anual y se emite con la frecuencia real;
 * el SP genera los N recibos, Pagos cobra el 1º y domicilia el resto.
 * C (cuatrimestral) no se ofrece en personas: se emite Anual.
 */
const FRECUENCIAS_FRACCIONADAS = new Set(['M', 'T', 'S']);
const CUOTAS_POR_FRECUENCIA = { M: 12, T: 4, S: 2 };

function personasIfrecuencia(code) {
  const c = String(code || 'A').trim().toUpperCase().charAt(0) || 'A';
  return c === 'C' ? 'A' : c;
}

/** La cotización de personas es anual; solo D/B (viajero corto) cotiza con su frecuencia. */
function personasIfrecuenciaCotiza(ifrecuencia) {
  return FRECUENCIAS_FRACCIONADAS.has(ifrecuencia) ? 'A' : ifrecuencia;
}

/**
 * Viajero: fechas del viaje elegidas en el plan (salida/regreso). Los días que admite cada plan los
 * valida el wizard (configuración del plan) y nest-api al cotizar; aquí solo se descarta más de un año.
 */
function viajeroVigenciaDesdeFechas(funeral) {
  const fdesde = String(funeral?.viajeFdesde ?? '').trim();
  const fhasta = String(funeral?.viajeFhasta ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fdesde) || !/^\d{4}-\d{2}-\d{2}$/.test(fhasta)) return null;
  const ndias = Math.round(
    (new Date(`${fhasta}T00:00:00Z`).getTime() - new Date(`${fdesde}T00:00:00Z`).getTime()) / 86400000,
  ) + 1;
  if (!Number.isFinite(ndias) || ndias < 1 || ndias > 366) return null;
  return { ndias, fdesde, fhasta };
}

/** Viajero: vigencia del viaje; sin fechas, desde hoy por los días del plan (igual que la cotización del wizard). */
function resolveViajeroVigencia(selectedPlan, cramo, funeral) {
  if (!VIAJERO_RAMOS.has(Number(cramo))) return null;
  const delViaje = viajeroVigenciaDesdeFechas(funeral);
  if (delViaje) return delViaje;
  let ndias = Number(selectedPlan?.ndias);
  if (!Number.isFinite(ndias) || ndias <= 0) {
    const m = String(selectedPlan?.name ?? selectedPlan?.tag ?? '').match(/(\d+)\s*d[ií]as?/i);
    ndias = m ? Number(m[1]) : NaN;
  }
  if (!Number.isFinite(ndias) || ndias <= 0) return null;
  const fdesde = personasMapper._internal.todayYmd();
  const hasta = new Date(`${fdesde}T00:00:00Z`);
  hasta.setUTCDate(hasta.getUTCDate() + ndias - 1);
  return { ndias, fdesde, fhasta: hasta.toISOString().slice(0, 10) };
}

/** Fusiona metadata JWT con query (mismo criterio que RCV /catalogo/planes). */
function funeralCanalMeta(req) {
  const meta = { ...(req.nexusMetadata || {}) };
  const q = req.query || {};
  const keys = [
    'centidad', 'citem', 'cgestor', 'cgestor_in', 'cproducto', 'cproductor',
    'cusuario', 'ccanalalt', 'ccanalalt_in', 'cscanalalt', 'cscanalalt_in',
  ];
  for (const key of keys) {
    if (q[key] != null && String(q[key]).trim() !== '') {
      meta[key] = String(q[key]).trim();
    }
  }
  if (q.cramo != null && String(q.cramo).trim() !== '') {
    const cramo = parseInt(String(q.cramo), 10);
    if (Number.isFinite(cramo)) meta.cramo = cramo;
  }
  return meta;
}

/**
 * Normaliza un asegurado del front al formato de la API:
 *   { cparen, xrif_asegurado, nedad_asegurado }
 * Acepta tanto el formato API como el formato amigable del wizard.
 */
function mapAsegurado(a) {
  const cparen = Number(a.cparen ?? a.parentesco ?? 0) || 0;
  const xrif = String(a.xrif_asegurado ?? a.identificacion ?? '').replace(/\D/g, '');
  return { cparen, xrif_asegurado: xrif, nedad_asegurado: resolveNedadAsegurado(a) };
}

// ── GET /productos-scoring ──────────────────────────────────────────────────
// Lista de solo lectura para el selector del panel de scoring (env + productos que traen los planes por ramo).
router.get('/productos-scoring', async (req, res) => {
  const meta = funeralCanalMeta(req);
  const body = await construirProductosScoring(meta, fetchPlanesV2, process.env, fetchCatalogoProductos);
  res.set({ 'Cache-Control': 'no-store' });
  return res.json(body);
});

// ── GET /planes ─────────────────────────────────────────────────────────────
router.get('/planes', async (req, res) => {
  const meta = funeralCanalMeta(req);
  const askedRamo = req.query.cramo != null ? parseInt(String(req.query.cramo), 10) : NaN;
  // Catálogo del ramo: panel de scoring (catalogo=ramo) o llamadas sin producto (Vida 1 / AP 5).
  // Con producto (MarketPlace/SSO, incluido Viajero 25/26) se consulta por producto + canal/productor
  // (mausuplan), igual que SysIP: cada canal o productor ve solo los planes que tiene habilitados.
  const conProducto = String(meta.cproducto ?? req.query.cproducto ?? '').trim() !== '';
  if (req.query.catalogo === 'ramo' || (!conProducto && (askedRamo === 1 || askedRamo === 5))) {
    try {
      const targetRamo = Number.isFinite(askedRamo) ? askedRamo : 1;
      const result = await fetchPlanesV2({ ...meta, cramo: targetRamo });
      const planes = (result.planes || []).filter((p) => Number(p.cramo) === targetRamo);
      res.set({
        'Cache-Control': 'no-store, no-cache, must-revalidate, private',
        Pragma: 'no-cache',
        Expires: '0',
      });
      return res.json({
        success: true,
        planes,
        canal: { cramo: targetRamo, catalogo: 'ramo' },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[personas/planes] catalogo ramo', askedRamo, msg);
      return res.status(502).json({
        success: false,
        code: 'PLANES_RAMO_ERROR',
        message: `No se pudieron obtener los planes del ramo ${askedRamo}: ${msg}`,
      });
    }
  }

  const rawEntity = resolveEntityContext(meta);
  const sisOk = rawEntity
    && (rawEntity.centidad === 'P' || rawEntity.centidad === 'C' || rawEntity.centidad === 'G');
  const entity = sisOk ? rawEntity : null;
  const productorRaw = meta.cproductor != null ? String(meta.cproductor).trim() : '';
  const cproductor = productorRaw && productorRaw !== '80080' ? productorRaw : null;
  const metaCproducto = meta.cproducto != null && String(meta.cproducto).trim() !== '' ? String(meta.cproducto).trim() : null;
  const cproducto = metaCproducto || req.query.cproducto || (process.env.LAMUNDIAL_PRODUCTO_FUNERARIO || '57');
  const cramo = cproducto === '57'
    ? 45
    : (meta.cramo ? parseInt(meta.cramo, 10) : (req.query.cramo ? parseInt(req.query.cramo, 10) : DEFAULT_RAMO));
  try {
    const { planes: raw } = await personasClient.getPlanesPer({
      cramo,
      citem: entity?.citem || meta.citem,
      centidad: entity?.centidad || meta.centidad,
      cproducto,
      cproductor,
      cusuario: meta.cusuario,
      cgestor_in: meta.cgestor_in,
      cgestor: meta.cgestor,
    });
    const planes = Array.isArray(raw) ? raw : [];
    console.log(
      `[personas/planes] valrep/planes/producto cproducto=${cproducto} centidad=${entity?.centidad || meta.centidad || '?'} citem=${entity?.citem || meta.citem || '?'} cproductor=${cproductor || 'null'} cusuario=${meta.cusuario || 'none'} n=${planes.length}`,
    );

    res.set({
      'Cache-Control': 'no-store, no-cache, must-revalidate, private',
      Pragma: 'no-cache',
      Expires: '0',
    });
    return res.json({
      success: true,
      planes,
      canal: {
        centidad: entity?.centidad || meta.centidad || null,
        citem: entity?.citem || meta.citem || null,
        cproductor: cproductor,
        cusuario: meta.cusuario || null,
        cramo,
        cproducto,
        ccanalalt: meta.ccanalalt_in || meta.ccanalalt || null,
        cscanalalt: meta.cscanalalt_in || meta.cscanalalt || null,
        cgestor_in: meta.cgestor_in || null,
        cgestor: meta.cgestor || null,
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[personas/planes]', msg);
    return res.status(err.httpStatus || 502).json({
      success: false,
      code: err.code || 'LAMUNDIAL_PERSON_ERROR',
      message: `No se pudieron obtener los planes de personas: ${msg}`,
    });
  }
});

// ── POST /cotizacion ──────────────────────────────────────────────────────────
router.post('/cotizacion', async (req, res) => {
  const { cplan, ifrecuencia, ndias, fdesde, fhasta } = req.body || {};
  const cramo = resolvePersonasCramo({
    // Manda el ramo del plan (body), como SysIP. Funerario 57 tiene sus planes en el ramo 9
    // (en el 45 solo está FUNESP): forzar 45 dejaba la cotización en prima cero.
    selectedPlan: { cramo: req.body?.cramo },
    bodyCramo: req.body?.cramo,
    metadataCanal: req.nexusMetadata,
    cproducto: req.nexusMetadata?.cproducto,
  });
  const asegurados = Array.isArray(req.body?.asegurados) ? req.body.asegurados.map(mapAsegurado) : [];

  if (!cplan) {
    return res.status(400).json({ success: false, code: 'MISSING_PLAN', message: 'cplan es obligatorio' });
  }
  if (!isPersonasCplan(cplan, req.nexusMetadata?.cproducto)) {
    return res.status(400).json({
      success: false,
      code: 'PLAN_NOT_PERSONAS',
      message: `El plan ${cplan} no es válido para el producto personas.`,
    });
  }
  if (isRamo5DeViajeroLocal(req.nexusMetadata?.cproducto, cramo)) {
    return res.status(409).json(PLAN_NO_DISPONIBLE);
  }
  if (asegurados.length === 0) {
    return res.status(400).json({ success: false, code: 'MISSING_INSURED', message: 'Debe enviar al menos un asegurado' });
  }
  const invalid = asegurados.find((a) => !a.xrif_asegurado || a.nedad_asegurado == null);
  if (invalid) {
    return res.status(400).json({
      success: false,
      code: 'INVALID_INSURED',
      message: 'Cada asegurado requiere identificación y fecha de nacimiento válidas',
    });
  }

  try {
    const quote = await personasClient.getCotizacionPer({
      cramo,
      cplan,
      asegurados,
      ifrecuencia,
      ...(ndias != null && Number(ndias) > 0 ? { ndias: Number(ndias) } : {}),
      ...(fdesde ? { fdesde: String(fdesde).trim() } : {}),
      ...(fhasta ? { fhasta: String(fhasta).trim() } : {}),
    });
    res.json({
      success: true,
      mprima: quote.mprima,
      mprimaext: quote.mprimaext,
      ptasa: quote.ptasa,
      coberturas: quote.coberturas,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const edades = asegurados
      .map((a) => `${a.xrif_asegurado || '?'} (${a.nedad_asegurado} años, parentesco ${a.cparen})`)
      .join('; ');
    console.error('[personas/cotizacion]', msg, edades);
    const known = classifyPersonasError(msg);
    res.status(known ? 422 : 502).json({
      success: false,
      code: known?.code ?? (err.code || 'LAMUNDIAL_PERSON_ERROR'),
      message: known?.message
        ?? `No se pudo cotizar: ${msg}${edades ? ` Edad calculada: ${edades}.` : ''}`,
      ...(known && edades ? { detail: `Edad calculada: ${edades}.` } : {}),
    });
  }
});

// ── POST /poliza-vigente ──────────────────────────────────────────────────────
router.post('/poliza-vigente', async (req, res) => {
  const rif = String(req.body?.rif ?? req.body?.identificacion ?? '').replace(/\D/g, '');
  const cramo = req.body?.cramo != null ? Number(req.body.cramo) : DEFAULT_RAMO;
  if (rif.length < 6) {
    return res.status(400).json({
      success: false,
      code: 'INVALID_CEDULA',
      message: 'La cédula debe tener al menos 6 dígitos.',
    });
  }
  try {
    const result = await personasClient.checkPolizaVigente({ rif, cramo });
    // Renovación: la póliza que se renueva (cnpoliza_rel) no bloquea; cualquier otra sí.
    const renovada = result.hasVigente && esLaPolizaQueSeRenueva(result.cnpoliza, req.body?.cnpoliza_rel);
    if (result.hasVigente && !renovada) {
      return res.json({
        success: true,
        blocked: true,
        code: 'PERSONAS_DUPLICATE',
        cnpoliza: result.cnpoliza,
        message: 'Ya existe una póliza funeraria vigente para esta cédula.',
      });
    }
    return res.json({
      success: true,
      blocked: false,
      message: 'No hay póliza funeraria vigente para esta cédula.',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[personas/poliza-vigente]', msg);
    return res.status(err.httpStatus || 502).json({
      success: false,
      code: err.code || 'PERSONAS_POLIZA_CHECK_ERROR',
      message: msg,
    });
  }
});

// ── POST /validacion ──────────────────────────────────────────────────────────
router.post('/validacion', async (req, res) => {
  const { state, plan: bodyPlan } = req.body || {};
  const mergedState = withNexusMetadata(state, req.nexusMetadata);
  const cplan = bodyPlan || mergedState?.selectedPlan?.cplan;

  const cproducto = mergedState?.metadataCanal?.cproducto ?? req.nexusMetadata?.cproducto;
  const cramoPlan = resolvePersonasCramo({
    selectedPlan: mergedState?.selectedPlan,
    metadataCanal: mergedState?.metadataCanal ?? req.nexusMetadata,
    cproducto,
  });
  // Antes del pago: Pagos y mesa técnica parten de esta validación.
  if (isRamo5DeViajeroLocal(cproducto, cramoPlan)) {
    return res.status(409).json({ ...PLAN_NO_DISPONIBLE, stage: 'validate' });
  }

  try {
    const validation = await assertPersonasCanEmit(mergedState, { plan: cplan });
    res.json({ success: true, validation: validation.result });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const httpStatus = err.httpStatus || 502;
    console.error('[personas/validacion]', msg);
    res.status(httpStatus).json({
      success: false,
      code: err.code || 'PERSONAS_VALIDATION_ERROR',
      message: msg,
      stage: 'validate',
    });
  }
});

// ── POST /emision ─────────────────────────────────────────────────────────────
// Flujo completo: cotiza (spCalculoPer) → valida (speeValidatePersonGeneral) →
// emite la póliza (vista eePoliza_Personas_General) vía nest-api.
// Recibe el estado del wizard: { state: { tomador, funeral, selectedPlan }, frecuencia? }
router.post('/emision', async (req, res) => {
  const { state: rawState, frecuencia } = req.body || {};
  const state = withNexusMetadata(rawState, req.nexusMetadata);
  const funeral = state?.funeral || {};
  const cplan = state?.selectedPlan?.cplan;
  const cramo = resolvePersonasCramo({
    selectedPlan: state?.selectedPlan,
    metadataCanal: state?.metadataCanal,
    cproducto: state?.metadataCanal?.cproducto,
  });

  if (!state || !state.tomador) {
    return res.status(400).json({ success: false, code: 'MISSING_STATE', message: 'state.tomador requerido.' });
  }
  if (!cplan) {
    return res.status(400).json({ success: false, code: 'MISSING_PLAN', message: 'Debe seleccionar un plan funerario (selectedPlan.cplan).' });
  }
  if (!isPersonasCplan(cplan, state?.metadataCanal?.cproducto)) {
    return res.status(400).json({
      success: false,
      code: 'PLAN_NOT_PERSONAS',
      message: `El plan ${cplan} no es válido para el producto personas.`,
    });
  }
  if (isRamo5DeViajeroLocal(state.metadataCanal?.cproducto, cramo)) {
    // Si ya pagó (pantalla abierta antes del cambio), queda el rastro para devolver o emitir a mano.
    const rec = state.paymentVerified
      ? registrarPendiente({
          flujo: 'personas',
          step: 'plan_no_disponible',
          error: 'Viajero Local con plan del ramo 5',
          state,
          extra: { code: PLAN_NO_DISPONIBLE.code, httpStatus: 409, cplan },
        })
      : null;
    return res.status(409).json({
      ...PLAN_NO_DISPONIBLE,
      ...(rec ? { postEmision: { pendiente: true, step: rec.step, paymentReference: rec.paymentReference } } : {}),
      stage: 'emit',
    });
  }
  // Persona jurídica solo como tomador; pasaporte alfanumérico no cabe en cci_rif (NUMERIC).
  const identidadErrors = personasMapper.validatePersonasIdentidades(state);
  if (identidadErrors.length) {
    return res.status(400).json({
      success: false,
      code: 'INVALID_IDENTIDAD',
      message: identidadErrors.join(' '),
      errors: identidadErrors,
      stage: 'validate',
    });
  }

  const ifrecuencia = personasIfrecuencia(frecuencia || funeral.frecuencia);
  const ifrecuenciaCotiza = personasIfrecuenciaCotiza(ifrecuencia);
  const vigencia = resolveViajeroVigencia(state.selectedPlan, cramo, funeral);
  const asegurados = personasMapper.buildAseguradosForQuote(funeral, {
    tomador: state.tomador,
    asegurado: state.asegurado,
    sameInsured: state.sameInsured,
  });

  if (asegurados.length === 0) {
    return res.status(400).json({ success: false, code: 'MISSING_INSURED', message: 'Debe registrar al menos un asegurado.' });
  }
  const invalid = asegurados.find((a) => !a.xrif_asegurado || a.nedad_asegurado == null);
  if (invalid) {
    return res.status(400).json({
      success: false,
      code: 'INVALID_INSURED',
      message: 'Cada asegurado requiere identificación y fecha de nacimiento válidas.',
    });
  }

  // Trazabilidad post-emisión: en qué paso falló y con qué id interno (solo con pago verificado).
  let emitStep = 'cotizar';
  let emitInternalId = null;
  let rifTitularPendiente = null;

  try {
    // 1. Cotiza para obtener la prima autoritativa.
    let cotizacion = await personasClient.getCotizacionPer({ cramo, cplan, asegurados, ifrecuencia: ifrecuenciaCotiza, ...(vigencia ?? {}) });

    // 1b. Recargos/descuentos del cuestionario (mismo cálculo que la solicitud).
    //     La prima ajustada es la que se cobra (ingreso de caja / registro). A Sis2000 va la
    //     prima base y el % de cada asegurado: el SP v3 aplica el % por tarifa en pepoltar_ind.
    const cotizacionBase = cotizacion;
    const meta0 = state.metadataCanal || {};
    const { questions } = await resolveQuestionsForPlan(cplan, {
      empresaId: Number(req.empresa?.id ?? process.env.EMPRESA_ID ?? 1) || 1,
      metadata: meta0,
      cramo,
      cproducto: meta0.cproducto,
      selectedPlan: state.selectedPlan,
    });
    const premiumAdjust = await adjustPremiumByAnswers({
      questions,
      persons: funeral.asegurados,
      asegurados,
      byInsured: funeral.healthAnswersByInsured,
      quoteOne: (aseg) =>
        personasClient.getCotizacionPer({ cramo, cplan, asegurados: [aseg], ifrecuencia: ifrecuenciaCotiza, ...(vigencia ?? {}) }),
    });
    if (premiumAdjust) {
      console.log(
        `[personas/emision] prima ajustada por cuestionario base=${premiumAdjust.base.mprimaext} final=${premiumAdjust.quote.mprimaext}`,
      );
      cotizacion = { ...cotizacion, ...premiumAdjust.quote, ptasa: premiumAdjust.quote.ptasa || cotizacion.ptasa };
    }

    // 2. Valida titular/plan (paso 5 — speeValidatePersonGeneral).
    const validatePayload = personasMapper.buildValidateEmissionPersonRequest(state, {
      plan: cplan,
      frecuencia: ifrecuencia,
    });
    if (!validatePayload.rif_titular || !validatePayload.fnac_titular) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_TITULAR',
        message: 'Titular requiere identificación y fecha de nacimiento válidas.',
        stage: 'validate',
      });
    }
    emitStep = 'validar';
    rifTitularPendiente = validatePayload.rif_titular;
    await personasClient.validateEmissionPerson(validatePayload);

    // 3. Construye el payload de emisión y emite.
    const { payload, metadata } = personasMapper.buildEmissionPersonRequest(
      state,
      cotizacionBase,
      {
        plan: cplan,
        frecuencia: ifrecuencia,
        gestor: personasMapper.resolvePersonasGestor(req.nexusMetadataToken),
      },
    );
    emitInternalId = metadata.internalPolicyId;
    if (vigencia) {
      payload.fdesde = vigencia.fdesde;
      payload.fhasta = vigencia.fhasta;
    }
    // Renovación (póliza nueva enlazada): cnpoliza_rel va en `poliza` (nest-api personas) y la
    // vigencia arranca en el fhasta de la anterior. Sin renovación no cambia nada.
    const renovacion = vigencia ? null : renovacionDeState(state);
    if (renovacion) {
      payload.poliza = renovacion.cnpoliza_rel;
      payload.fdesde = renovacion.fdesde;
      payload.fhasta = renovacion.fhasta;
    }
    // % de recargo/descuento por asegurado (mismo orden que funeral.asegurados; el 0 es el titular).
    if (premiumAdjust && Array.isArray(payload.asegurados)) {
      premiumAdjust.porAsegurado.forEach((row, idx) => {
        const aseg = payload.asegurados[idx];
        if (!aseg) return;
        if (row.recargoPct > 0) aseg.precargo = row.recargoPct;
        if (row.descuentoPct > 0) aseg.pdescuento = row.descuentoPct;
      });
      const titular = premiumAdjust.porAsegurado[0];
      if (titular?.recargoPct > 0) payload.precargo_titular = titular.recargoPct;
      if (titular?.descuentoPct > 0) payload.pdescuento_titular = titular.descuentoPct;
    }

    const meta = state.metadataCanal || {};
    console.log(
      `[personas/emision] metadataCanal cproductor=${meta.cproductor ?? 'default'} cusuario=${meta.cusuario ?? 'default'} canal=${meta.canal ?? 'default'} cgestor=${payload.cgestor ?? 'none'} cscanalalt=${payload.cscanalalt ?? 'none'} jwtKeys=${Object.keys(req.nexusMetadata || {}).join(',') || 'none'}`,
    );

    emitStep = 'emitir';
    const emitted = await personasClient.createEmissionPerson(payload);
    emitStep = 'post_emision';

    await archiveExpedienteAfterEmit({
      state,
      emission: emitted,
      empresaNombre: req.empresa?.nombre,
      authToken: req.nexusToken,
    });

    const emitMetadata = { ...metadata };
    const url_ingreso_caja = await resolveIngresoCajaAfterPayment(state, {
      cnrecibo: emitted.cnrecibo,
      // Sin monto capturado: 1er recibo = prima anual ÷ cuotas (fraccionado).
      mpagoFallback: Math.round((cotizacion.mprima / (CUOTAS_POR_FRECUENCIA[ifrecuencia] || 1)) * 100) / 100,
      metadata: emitMetadata,
    });
    if (url_ingreso_caja) {
      console.log(`[personas/emision] URL ingreso caja: ${url_ingreso_caja}`);
    } else if (state.paymentVerified && (emitMetadata.collectionError || emitMetadata.collectionSkipped === 'sin_referencia_bancaria')) {
      registrarPendiente({
        flujo: 'personas',
        step: emitMetadata.collectionError ? 'cobro_error' : 'cobro_omitido_sin_referencia',
        error: emitMetadata.collectionError || 'pago verificado sin referencia bancaria',
        state,
        internalPolicyId: metadata.internalPolicyId,
        cnpoliza: emitted.cnpoliza,
        cnrecibo: emitted.cnrecibo,
      });
    }

    const emissionRecord = {
      cnpoliza: emitted.cnpoliza,
      cnrecibo: emitted.cnrecibo,
      urlpoliza: emitted.urlpoliza,
      url_ingreso_caja,
      emittedAt: new Date().toISOString(),
      quote: {
        mprima: cotizacion.mprima,
        mprimaext: cotizacion.mprimaext,
        ptasa: cotizacion.ptasa,
      },
      /** Detalle interno: prima base, % por asegurado y preguntas que lo generaron. */
      ...(premiumAdjust ? { premiumAdjust } : {}),
    };
    const funeralRefs = resolveFuneralRefs(state);
    try {
      // Tráfico (admin Nexus): producto real de personas (Vida, AP, Salud, 4 en 1…), no "funerario".
      const trafficMeta = { ...(req.nexusMetadata || {}), ...(state.metadataCanal || {}) };
      await registerIssuedPolicy({
        empresaId: req.empresa?.id,
        producto: productLabelFromMeta(trafficMeta) || 'funerario',
        emission: emissionRecord,
        state,
        planNombre: cplan,
        frecuencia: ifrecuencia,
        extra: {
          flujo: 'personas',
          cproducto: trafficMeta.cproducto ?? null,
          cramo: trafficMeta.cramo ?? null,
        },
      });
    } catch (feedErr) {
      console.warn('[personas/emision] feed Nexus:', feedErr?.message || feedErr);
      if (state.paymentVerified) {
        registrarPendiente({
          flujo: 'personas',
          step: 'record_emission_error',
          error: feedErr?.message || feedErr,
          state,
          internalPolicyId: metadata.internalPolicyId,
          cnpoliza: emitted.cnpoliza,
          cnrecibo: emitted.cnrecibo,
        });
      }
    }
    try {
      const saved = await recordFuneralEmissionFlexible(funeralRefs, emissionRecord);
      if (!saved) {
        console.warn(
          `[personas/emision] póliza ${emissionRecord.cnpoliza} sin historial`
          + ` (id=${funeralRefs.submissionId || '-'} sid=${funeralRefs.paymentSid || '-'}`
          + ` session=${funeralRefs.sessionId || '-'})`,
        );
      } else {
        console.log(
          `[personas/emision] historial funerario id=${saved.id} empresa=${saved.empresaId}`
          + ` cnpoliza=${saved.cnpoliza}`,
        );
      }
    } catch (err) {
      console.warn('[personas/emision] no se pudo guardar URL en historial:', err?.message || err);
    }

    return res.status(201).json({
      success: true,
      message: 'Póliza funeraria emitida exitosamente.',
      policy: {
        number: emitted.cnpoliza,
        cnpoliza: emitted.cnpoliza,
        cnrecibo: emitted.cnrecibo,
        urlpoliza: emitted.urlpoliza,
        url_ingreso_caja,
        ncuota: emitted.ncuota,
        internalPolicyId: metadata.internalPolicyId,
        emittedAt: new Date().toISOString(),
        quote: {
          mprima: cotizacion.mprima,
          mprimaext: cotizacion.mprimaext,
          ptasa: cotizacion.ptasa,
        },
        metadata: emitMetadata,
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const httpStatus = err.httpStatus || 502;
    console.error('[personas/emision]', err.code || '', msg);
    const known = classifyPersonasError(msg);
    // Pago verificado y falló la emisión (timeout: el SP pudo emitir igual) o
    // "póliza vigente" en un reintento: registrar pendiente y, solo lectura,
    // buscar el número de la póliza ya existente para mostrarlo al operador.
    let postEmision;
    let polizaExistente;
    if (state.paymentVerified && (emitStep === 'emitir' || err.code === 'PERSONAS_DUPLICATE')) {
      if (err.code === 'PERSONAS_DUPLICATE' && rifTitularPendiente) {
        try {
          const vig = await personasClient.checkPolizaVigente({ rif: rifTitularPendiente, cramo });
          if (vig?.hasVigente && vig.cnpoliza) {
            polizaExistente = { cnpoliza: vig.cnpoliza, cplan: vig.cplan, fhasta: vig.fhasta };
          }
        } catch (lookupErr) {
          console.warn('[personas/emision] lookup póliza vigente falló:', lookupErr?.message || lookupErr);
        }
      }
      const isTimeout = /timeout|ECONNABORTED|ETIMEDOUT/i.test(`${err.code || ''} ${msg}`);
      const rec = registrarPendiente({
        flujo: 'personas',
        step: err.code === 'PERSONAS_DUPLICATE'
          ? `${emitStep}_vigente_409`
          : (isTimeout ? 'emit_timeout' : 'emit_error'),
        error: msg,
        state,
        internalPolicyId: emitInternalId,
        cnpoliza: polizaExistente?.cnpoliza,
        extra: { code: err.code || null, httpStatus, cplan },
      });
      if (rec) postEmision = { pendiente: true, step: rec.step, paymentReference: rec.paymentReference };
    }
    return res.status(known ? 422 : httpStatus).json({
      success: false,
      code: known?.code ?? (err.code || 'LAMUNDIAL_PERSON_ERROR'),
      message: known?.message ?? msg,
      ...(err.endpoint ? { endpoint: err.endpoint } : {}),
      ...(emitInternalId ? { internalPolicyId: emitInternalId } : {}),
      ...(postEmision ? { postEmision } : {}),
      ...(polizaExistente ? { polizaExistente } : {}),
      stage: 'emit',
    });
  }
});

module.exports = router;
