/**
 * Rutas del modulo Emision.
 *
 * Cubre el ciclo completo:
 *   - POST /api/policies/quote → cotiza la prima sin emitir.
 *   - POST /api/policies/emit  → cotiza y emite la poliza con La Mundial.
 *
 * Body esperado (NUEVO formato):
 *   { state: { tomador, vehicle, payment? }, plan?: 'RCVBAS', frecuencia?: 'A' }
 *
 * Tambien acepta el formato legacy `{ tomador, plan, payment }` y devuelve
 * un mock para no romper integraciones viejas.
 */
const express = require('express');
const policyService = require('../services/policyService');
const { validateStateForEmit } = require('../services/policyPrevalidate');
const { clasificarDiligencia } = require('../services/diligenciaService');
const { archiveExpedienteAfterEmit } = require('../services/expedienteArchive');
const { registerIssuedPolicy } = require('../services/nexusEmisionFeed');
const { registrarPendiente } = require('../services/postEmisionPendiente');
const { resolveIngresoCajaAfterPayment } = require('../services/collectionAfterPayment');

const { handleEmit: handlePatrimonialEmit, handleQuote: handlePatrimonialQuote } = require('./patrimonial');

const router = express.Router();

/**
 * Patrimoniales (ramo 28, cproducto 89 = Responsabilidad Civil General) llegan por las
 * mismas rutas /policies/*. El ramo 28 TAMBIEN lo usa RCV Binacional (maplanes), asi que
 * NO se decide por cramo: se decide por cproducto (o por product explicito).
 * Prioridad del cproducto: JWT SSO (servidor) > state.metadataCanal > plan > body.
 */
const PATRIMONIAL_CPRODUCTOS = new Set(
  String(process.env.LAMUNDIAL_CPRODUCTO_PATRIMONIAL || '89')
    .split(',').map((c) => c.trim()).filter(Boolean),
);
function isPatrimonialRequest(req) {
  const { state } = req.body || {};
  const product = String(state?.product ?? req.body?.product ?? '').trim().toLowerCase();
  if (product === 'patrimoniales' || product === 'patrimonial') return true;
  const cproducto = String(
    req.nexusMetadata?.cproducto
      ?? state?.metadataCanal?.cproducto
      ?? state?.selectedPlan?.cproducto
      ?? req.body?.cproducto
      ?? '',
  ).trim();
  return PATRIMONIAL_CPRODUCTOS.has(cproducto);
}

function decodeJwtMetadata(token) {
  if (!token || typeof token !== 'string') return {};
  try {
    const part = token.replace(/^Bearer\s+/i, '').split('.')[1];
    if (!part) return {};
    const json = Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const payload = JSON.parse(json);
    return payload.metadata && typeof payload.metadata === 'object' ? payload.metadata : {};
  } catch {
    return {};
  }
}

function preferGestorCode(...vals) {
  const codes = vals
    .map((v) => (v != null ? String(v).trim() : ''))
    .filter(Boolean);
  if (!codes.length) return '';
  return codes.find((c) => c.includes('-')) || codes[0];
}

/** Ids de rol (serol.crol) de productor/corredor, configurables con CROL_PRODUCTOR (lista separada por comas). */
const CROLES_PRODUCTOR = String(process.env.CROL_PRODUCTOR ?? '')
  .split(',')
  .map((v) => v.trim())
  .filter((v) => v !== '')
  .map(Number)
  .filter((n) => Number.isInteger(n));

/**
 * Misma regla que el selector del frontend: backoffice solo si el usuario es interno, no productor y
 * con productor de sesión genérico (80080 o vacío); marketplace solo si el productor de la sesión es 80080.
 * `meta.cproductor` debe ser el del token, no el que el cliente eligió.
 */
function puedeElegirProductor(meta) {
  const origen = String(meta?.origen ?? meta?.source ?? '').trim().toLowerCase();
  if (origen === 'marketplace') return String(meta?.cproductor ?? '').trim() === '80080';

  if (origen === 'backoffice') {
    const productor = String(meta?.cproductor ?? '').trim();
    if (productor !== '' && productor !== '80080') return false;
    const crol = meta?.crol != null && String(meta.crol).trim() !== '' ? Number(meta.crol) : NaN;
    return Number.isFinite(crol) && !CROLES_PRODUCTOR.includes(crol);
  }
  return false;
}

/** Fusiona metadata SSO del JWT (nexusAuth) + tokens del state. */
function withNexusMetadata(state, nexusMetadata) {
  if (!state || typeof state !== 'object') return state;
  const actorKeys = ['cgestor', 'cgestor_in', 'centidad', 'citem', 'cproductor', 'ccanalalt_in', 'cscanalalt_in', 'ccanalalt', 'cscanalalt'];
  const sources = [];
  if (nexusMetadata && typeof nexusMetadata === 'object') sources.push(nexusMetadata);
  if (state.metadataCanal && typeof state.metadataCanal === 'object') sources.push(state.metadataCanal);
  sources.push(state);
  for (const key of ['nexus_token', 'nexusToken']) {
    if (typeof state[key] === 'string') sources.push(decodeJwtMetadata(state[key]));
  }

  const mergedMeta = { ...(state.metadataCanal || {}), ...(nexusMetadata || {}) };
  // Técnico que eligió productor en el selector: se emite con ese productor, no con el del token.
  const usaSeleccion = puedeElegirProductor({ ...mergedMeta, cproductor: nexusMetadata?.cproductor }) && state.metadataCanal?.productorSeleccionado === true;
  const seleccionKeys = new Set(['cproductor', 'centidad', 'citem']);
  for (const key of actorKeys) {
    if (usaSeleccion && seleccionKeys.has(key) && state.metadataCanal?.[key]) {
      mergedMeta[key] = state.metadataCanal[key];
      continue;
    }
    const vals = sources.map((src) => src?.[key]);
    const val = (key === 'cgestor' || key === 'cgestor_in')
      ? preferGestorCode(...vals)
      : (vals.find((v) => v != null && String(v).trim() !== '') ?? '');
    if (val) mergedMeta[key] = val;
  }

  const gestor = mergedMeta.cgestor != null ? String(mergedMeta.cgestor).trim() : '';
  return { ...state, metadataCanal: mergedMeta, ...(gestor ? { cgestor: gestor } : {}) };
}

/**
 * @openapi
 * /api/policies/quote:
 *   post:
 *     tags: [Pólizas]
 *     summary: Cotiza la prima sin emitir
 *     description: |
 *       Consulta la prima vigente con La Mundial de Seguros para el vehículo y plan indicados.
 *       No genera ningún número de póliza. Útil para mostrar el precio al cliente antes de pagar.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [state]
 *             properties:
 *               state:
 *                 $ref: '#/components/schemas/WizardState'
 *               plan:
 *                 type: string
 *                 default: RCVBAS
 *                 description: Código del plan en La Mundial
 *               frecuencia:
 *                 type: string
 *                 enum: [A, S, T, M]
 *                 default: A
 *                 description: A=Anual, S=Semestral, T=Trimestral, M=Mensual
 *     responses:
 *       200:
 *         description: Prima calculada exitosamente
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/QuoteResponse' }
 *       400:
 *         description: Datos insuficientes
 *       502:
 *         description: Error de comunicación con La Mundial
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 *
 * /api/policies/emit:
 *   post:
 *     tags: [Pólizas]
 *     summary: Cotiza y emite la póliza RCV
 *     description: |
 *       Flujo completo en un solo llamado:
 *       1. Valida el payload contra el schema esperado por La Mundial.
 *       2. Realiza la cotización.
 *       3. Emite la póliza y retorna número, recibo y URL del PDF.
 *
 *       **Nota:** Este endpoint es llamado por el Módulo Pagos después de confirmar el pago.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [state]
 *             properties:
 *               state:
 *                 $ref: '#/components/schemas/WizardState'
 *               plan:
 *                 type: string
 *                 default: RCVBAS
 *               frecuencia:
 *                 type: string
 *                 default: A
 *     responses:
 *       201:
 *         description: Póliza emitida exitosamente
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/EmitResponse' }
 *       400:
 *         description: Payload inválido o incompleto
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 *       502:
 *         description: Error con La Mundial (placa asegurada, SP desactualizado, red…)
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 */
router.post('/policies/quote', async (req, res) => {
  try {
    if (isPatrimonialRequest(req)) return handlePatrimonialQuote(req, res);
    const { state, plan } = req.body || {};
    if (!state || !state.vehicle) {
      return res.status(400).json({ success: false, code: 'MISSING_STATE', message: 'state.vehicle requerido.' });
    }
    const result = await policyService.quote(withNexusMetadata(state, req.nexusMetadata), { plan });
    return res.status(200).json({
      success: true,
      mprima: result.mprima,
      mprimaext: result.mprimaext,
      ptasa: result.ptasa,
      coberturas: result.coberturas,
      primaCuotaInicial: result.primaCuotaInicial ?? 0,
      metadata: result.metadata,
    });
  } catch (err) {
    return _send(res, err, 'quote');
  }
});

router.post('/policies/clasificar-diligencia', async (req, res) => {
  try {
    const { state, plan, mprima, ptasa, diligenciaConfig } = req.body || {};
    const tomador = state?.tomador || {};
    const planCode = plan || state?.selectedPlan?.cplan || '';
    const prima = mprima ?? state?.quote?.mprima;
    const tasa = ptasa ?? state?.quote?.ptasa;

    const result = clasificarDiligencia({
      tipoDoc: tomador.tipoDoc,
      planCode,
      mprima: prima,
      ptasa: tasa,
      diligenciaConfig,
    });

    return res.status(200).json({ success: true, ...result });
  } catch (err) {
    return _send(res, err, 'clasificar-diligencia');
  }
});

/**
 * Prevalidación RCV antes de cobrar: mismo mapeo y mismo validador que /policies/emit
 * (validateEmissionPayload) pero SIN cotizar ni emitir ni tocar Sis2000.
 * Responde { ok, errors } con el mismo shape de errores que INVALID_PAYLOAD.details.
 */
router.post('/policies/validate', (req, res) => {
  try {
    const { state, plan, frecuencia, ndias } = req.body || {};
    if (!state || !state.vehicle || !state.tomador) {
      return res.status(400).json({ success: false, code: 'MISSING_STATE', message: 'Datos incompletos. Envia { state }.' });
    }
    const mergedState = withNexusMetadata(state, req.nexusMetadata);
    const errors = validateStateForEmit(mergedState, { plan, frecuencia, ndias });
    console.log(`[policies/validate] ${errors.length ? `errores=${errors.join('; ')}` : 'ok'}`);
    return res.status(200).json({ success: true, ok: errors.length === 0, errors });
  } catch (err) {
    return _send(res, err, 'validate');
  }
});

router.post('/policies/emit', async (req, res) => {
  try {
    if (isPatrimonialRequest(req)) return handlePatrimonialEmit(req, res);
    const { state, plan, frecuencia, ndias } = req.body || {};
    if (!state || !state.vehicle || !state.tomador) {
      const { tomador, plan: legacyPlan, payment } = req.body || {};
      if (!tomador || !legacyPlan || !payment) {
        return res.status(400).json({ success: false, code: 'MISSING_STATE', message: 'Datos incompletos. Envia { state }.' });
      }
      const policyNumber = `LM-2026-${String(Math.floor(100000 + Math.random() * 899999))}`;
      return res.status(201).json({
        success: true, message: 'Poliza emitida (modo legacy/mock).',
        policy: {
          number: policyNumber, cnpoliza: policyNumber, cnrecibo: '',
          urlpoliza: '', internalPolicyId: `LEGACY-${Date.now()}`,
          holder: `${tomador.nombre} ${tomador.apellido}`,
          plan: legacyPlan.name, price: legacyPlan.price,
          emittedAt: new Date().toISOString(),
        },
      });
    }

    const mergedState = withNexusMetadata(state, req.nexusMetadata);
    const meta = mergedState.metadataCanal || {};
    console.log(
      `[modulo-emision/emit] metadataCanal centidad=${meta.centidad ?? '?'} citem=${meta.citem ?? '?'} cproductor=${meta.cproductor ?? 'default'} cusuario=${meta.cusuario ?? meta.cusuario_planes ?? 'default'} cgestor=${meta.cgestor ?? 'none'} jwtKeys=${Object.keys(req.nexusMetadata || {}).join(',') || 'none'}`,
    );

    const result = await policyService.quoteAndEmit(mergedState, {
      plan,
      frecuencia: frecuencia || state?.rcv?.frecuencia,
      ndias: ndias ?? state?.rcv?.ndias,
    });
    await archiveExpedienteAfterEmit({
      state: mergedState,
      emission: result,
      empresaNombre: req.empresa?.nombre,
      authToken: req.nexusToken,
      producto: 'rcv',
    });
    try {
      await registerIssuedPolicy({
        empresaId: req.empresa?.id,
        producto: 'rcv',
        emission: result,
        state: mergedState,
        planNombre: plan || mergedState?.selectedPlan?.name,
        frecuencia: frecuencia || mergedState?.rcv?.frecuencia,
        expedienteCtx: { producto: 'rcv', nexusMetadata: req.nexusMetadata, empresaNombre: req.empresa?.nombre },
      });
    } catch (feedErr) {
      console.warn('[modulo-emision/emit] feed Nexus:', feedErr?.message || feedErr);
      if (mergedState?.paymentVerified) {
        registrarPendiente({
          flujo: 'rcv',
          step: 'record_emission_error',
          error: feedErr?.message || feedErr,
          state: mergedState,
          internalPolicyId: result.internalPolicyId,
          cnpoliza: result.cnpoliza,
          cnrecibo: result.cnrecibo,
        });
      }
    }
    return res.status(201).json({
      success: true, message: 'Poliza emitida exitosamente.',
      policy: {
        number: result.cnpoliza,
        cnpoliza: result.cnpoliza,
        cnrecibo: result.cnrecibo,
        urlpoliza: result.urlpoliza,
        url_conductor_habitual: result.url_conductor_habitual,
        url_club_arys: result.url_club_arys,
        url_ingreso_caja: result.url_ingreso_caja,
        ncuota: result.ncuota,
        internalPolicyId: result.internalPolicyId,
        emittedAt: result.emittedAt,
        quote: result.quote,
        metadata: result.metadata,
      },
    });
  } catch (err) {
    return _send(res, err, 'emit');
  }
});

/**
 * Activa un recibo pendiente en Sis2000 tras pago diferido (enlace SSO de Pagos).
 */
router.post('/policies/activate-receipt', async (req, res) => {
  try {
    const { cnpoliza, cnrecibo, paymentCapture, mpagoFallback } = req.body || {};
    const cleanRecibo = String(cnrecibo || '').trim();
    if (!cleanRecibo) {
      return res.status(400).json({
        success: false,
        code: 'MISSING_RECIBO',
        message: 'cnrecibo es obligatorio para activar el recibo.',
      });
    }
    if (!paymentCapture || typeof paymentCapture !== 'object') {
      return res.status(400).json({
        success: false,
        code: 'MISSING_PAYMENT_CAPTURE',
        message: 'paymentCapture es obligatorio para activar el recibo.',
      });
    }

    const metadata = {};
    const url_ingreso_caja = await resolveIngresoCajaAfterPayment(
      { paymentVerified: true, paymentCapture },
      { cnrecibo: cleanRecibo, mpagoFallback: Number(mpagoFallback || 0), metadata },
    );

    if (metadata.collectionError) {
      try {
        const { registrarPendiente: regPend } = require('../services/postEmisionPendiente');
        regPend({
          flujo: 'payment_link',
          step: 'cobro_error',
          error: metadata.collectionError,
          state: { paymentVerified: true, paymentCapture },
          cnpoliza: cnpoliza || undefined,
          cnrecibo: cleanRecibo,
        });
      } catch {
        /* postEmisionPendiente es opcional según rama */
      }
      return res.status(502).json({
        success: false,
        code: 'COLLECTION_ACTIVATE_ERROR',
        message: metadata.collectionError,
      });
    }

    if (metadata.collectionSkipped) {
      return res.status(400).json({
        success: false,
        code: 'COLLECTION_SKIPPED',
        message: `No se pudo activar el recibo (${metadata.collectionSkipped}).`,
      });
    }

    return res.status(200).json({
      success: true,
      cnpoliza: cnpoliza || null,
      cnrecibo: cleanRecibo,
      url_ingreso_caja: url_ingreso_caja || null,
      collection: metadata.collection || null,
    });
  } catch (err) {
    return res.status(err.httpStatus || 500).json({
      success: false,
      code: err.code || 'ACTIVATE_RECEIPT_ERROR',
      message: err.message || 'Error al activar el recibo.',
    });
  }
});

function _send(res, err, stage) {
  const code = err.code || 'POLICY_ERROR';
  const httpStatus = err.httpStatus || 502;
  const isOurError = err.name === 'PolicyError' || code.startsWith('LAMUNDIAL_') || code === 'INVALID_PAYLOAD';

  if (!isOurError) {
    console.error(`[modulo-emision/${stage}] uncaught:`, err);
    return res.status(500).json({ success: false, code: 'INTERNAL', message: 'Error interno emitiendo poliza.' });
  }

  console.warn(`[modulo-emision/${stage}] ${code} ${httpStatus} ${err.message}`);
  const detail =
    err.raw != null
      ? (typeof err.raw === 'string' ? err.raw.slice(0, 500) : err.raw)
      : undefined;
  return res.status(httpStatus).json({
    success: false, code, message: err.message,
    ...(err.details ? { details: err.details } : {}),
    ...(err.internalPolicyId ? { internalPolicyId: err.internalPolicyId } : {}),
    ...(err.postEmision ? { postEmision: err.postEmision } : {}),
    ...(detail ? { detail } : {}),
    ...(err.endpoint ? { endpoint: err.endpoint } : {}),
    stage,
  });
}

module.exports = router;
