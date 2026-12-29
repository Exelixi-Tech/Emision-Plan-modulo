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
const { archiveExpedienteAfterEmit, pickFacturaLink } = require('../services/expedienteArchive');
const { registerIssuedPolicy } = require('../services/nexusEmisionFeed');
const { isRcvTarjetaFlow } = require('../services/tarjetaActivateAfterEmit');
const { rechazoSinFotoFactura, alertarSiFaltaFactura } = require('../services/tarjetaFacturaGuard');
const { resolveIngresoCajaAfterPayment } = require('../services/collectionAfterPayment');
const { normalizePolizaRcv, collectPolizaRcvReceipt } = require('../services/polizaRcv');

const router = express.Router();

/** Actor de la emisión en flujo tarjeta: siempre el de la tarjeta (lote/canal). */
const TARJETA_ACTOR_KEYS = ['centidad', 'citem', 'cproductor', 'ccanalalt', 'cscanalalt'];
/**
 * Producto de la emisión en flujo tarjeta: el de la tarjeta. Un token de sesión de otro
 * producto (ej. funerario cramo 9) no debe cambiar el ramo/plan → "Error en cálculos".
 */
const TARJETA_PRODUCT_KEYS = ['cplan', 'cproducto', 'cmoneda'];

// Auxiliares compartidas con patrimonial.js (misma regla de permiso que el selector del frontend).
const {
  decodeJwtMetadata,
  preferGestorCode,
  puedeElegirProductor,
} = require('../lib/nexusMetadata');

/**
 * Fusiona metadata SSO del JWT (nexusAuth) + tokens del state (RCV).
 * Se mantiene aqui (no en lib/nexusMetadata) porque RCV tiene reglas propias: el flujo
 * tarjeta emite con el canal del lote y nunca con el token ni con el selector de productor.
 * Cualquier cambio debe pasar test/rcvWithNexusMetadata.test.js.
 */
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
  // Quien pudo elegir productor en el selector: se emite con ese productor, no con el del token.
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

  // Flujo tarjeta: la emisión es por el canal de la tarjeta (centidad/citem/cproductor
  // del lote). Un token de usuario o el selector de productor no deben reemplazarlo.
  if (isRcvTarjetaFlow(state)) {
    const card = state.metadataCanal || {};
    for (const key of [...TARJETA_ACTOR_KEYS, ...TARJETA_PRODUCT_KEYS]) {
      const v = card[key];
      if (v != null && String(v).trim() !== '') mergedMeta[key] = v;
      else delete mergedMeta[key];
    }
    // Tarjetas son RCV: el ramo lo resuelve el vehículo (18, o 28 binacional), nunca la sesión.
    for (const key of ['cramo', 'cgestor', 'cgestor_in', 'ccanalalt_in', 'cscanalalt_in', 'productorSeleccionado']) {
      delete mergedMeta[key];
    }
    const { cgestor: _ignored, ...rest } = state;
    return { ...rest, metadataCanal: mergedMeta };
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

    const sinFactura = rechazoSinFotoFactura(mergedState);
    if (sinFactura) return res.status(sinFactura.status).json(sinFactura.body);

    const result = await policyService.quoteAndEmit(mergedState, {
      plan,
      frecuencia: frecuencia || state?.rcv?.frecuencia,
      ndias: ndias ?? state?.rcv?.ndias,
      deferTarjetaActivate: true,
    });
    const expediente = await archiveExpedienteAfterEmit({
      state: mergedState,
      emission: result,
      empresaNombre: req.empresa?.nombre,
      empresaId: req.empresa?.id,
      authToken: req.nexusToken,
    });
    // Tarjeta: activar en La Mundial con xfoto_factura = URL final de la factura del expediente.
    if (typeof result.activateTarjeta === 'function') {
      const facturaLink = pickFacturaLink(expediente);
      alertarSiFaltaFactura(mergedState, result, facturaLink, result.metadata);
      await result.activateTarjeta(facturaLink ? { xfotoFactura: facturaLink } : {}, result.metadata);
      delete result.activateTarjeta;
    }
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
        polizaRcv: result.polizaRcv,
        internalPolicyId: result.internalPolicyId,
        emittedAt: result.emittedAt,
        quote: result.quote,
        metadata: result.metadata,
        expediente,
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
    const { cnpoliza, cnrecibo, paymentCapture, mpagoFallback, polizaRcv: rcvPendiente } = req.body || {};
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

    // Póliza RCV emitida aparte: su recibo se cobra después del principal y un fallo no revierte nada.
    let polizaRcv = normalizePolizaRcv(rcvPendiente);
    if (polizaRcv) {
      const state = { paymentVerified: true, paymentCapture };
      polizaRcv = await collectPolizaRcvReceipt(state, polizaRcv, {
        mpagoFallback: Number(mpagoFallback || 0),
        collect: resolveIngresoCajaAfterPayment,
      });
      if (polizaRcv.cobro.estado === 'pendiente') {
        console.warn(`[activate-receipt] cobro pendiente póliza RCV ${polizaRcv.cnpoliza} cnrecibo=${polizaRcv.cnrecibo}: ${polizaRcv.cobro.motivo}`);
        try {
          const { registrarPendiente: regPend } = require('../services/postEmisionPendiente');
          regPend({
            flujo: 'payment_link',
            step: 'cobro_error',
            error: polizaRcv.cobro.motivo,
            state,
            cnpoliza: polizaRcv.cnpoliza,
            cnrecibo: polizaRcv.cnrecibo,
          });
        } catch {
          /* postEmisionPendiente es opcional según rama */
        }
      }
    }

    return res.status(200).json({
      success: true,
      cnpoliza: cnpoliza || null,
      cnrecibo: cleanRecibo,
      url_ingreso_caja: url_ingreso_caja || null,
      collection: metadata.collection || null,
      ...(polizaRcv ? { polizaRcv } : {}),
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
    ...(detail ? { detail } : {}),
    ...(err.endpoint ? { endpoint: err.endpoint } : {}),
    stage,
  });
}

module.exports = router;
// Expuesto solo para pruebas.
module.exports.withNexusMetadata = withNexusMetadata;
