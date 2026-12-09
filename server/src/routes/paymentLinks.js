/**
 * Rutas para emitir póliza pendiente y generar enlace de pago diferido (SSO Nexus).
 *
 *   POST /api/payment-links/emit       → valida permiso, emite pendiente y genera link SSO
 *   POST /api/payment-links/regenerate → genera un nuevo link SSO sobre póliza ya emitida (sin re-emitir)
 */
const express = require('express');
const emisionRoutes = require('./emision');
const personasRoutes = require('./personas');
const patrimonialRoutes = require('./patrimonial');
const exelixiRoutes = require('./exelixiEmission');
const { fetchCanalVisibility, resolveEntityContext } = require('../services/canalClient');
const {
  getNexusApiKey,
  allowsEmitPendingServer,
  computeFirstInstallmentCheckout,
  resolveCheckoutFlowContext,
  buildCheckoutLinkRequest,
  createNexusPaymentSession,
  resolveAllowedPayersIfRestricted,
  normalizeWhatsappPhone,
  resolveInsuredPhoneFromState,
  sendPaymentLinkWhatsapp,
} = require('../services/paymentLinkService');

const SESSION_CACHE_TTL_MS = 2 * 60 * 60 * 1000;
const _sessionEmissions = new Map(); // sessionId → { createdAt, response }
const _inflightSessions = new Set();

function _pruneSessionCache() {
  if (_sessionEmissions.size <= 200) return;
  const now = Date.now();
  for (const [k, v] of _sessionEmissions) {
    if (now - v.createdAt > SESSION_CACHE_TTL_MS) _sessionEmissions.delete(k);
  }
}

function invokeRouterPost(router, parentReq, targetUrl, body) {
  return new Promise((resolve, reject) => {
    const subReq = Object.create(parentReq);
    subReq.method = 'POST';
    subReq.url = targetUrl;
    subReq.originalUrl = targetUrl;
    subReq.path = targetUrl;
    subReq.baseUrl = '';
    subReq.body = body;

    let statusCode = 200;
    const headers = {};
    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      resolve({ status: statusCode, data: payload, headers });
    };

    const subRes = {
      locals: {},
      headersSent: false,
      status(code) {
        statusCode = code;
        return this;
      },
      setHeader(k, v) {
        headers[String(k).toLowerCase()] = v;
        return this;
      },
      set(k, v) {
        if (k && typeof k === 'object') {
          for (const [hk, hv] of Object.entries(k)) headers[hk.toLowerCase()] = hv;
        } else {
          headers[String(k).toLowerCase()] = v;
        }
        return this;
      },
      header(k, v) {
        return this.set(k, v);
      },
      json(payload) {
        this.headersSent = true;
        finish(payload);
        return this;
      },
      send(payload) {
        this.headersSent = true;
        finish(payload);
        return this;
      },
    };

    router.handle(subReq, subRes, (err) => {
      if (settled) return;
      if (err) {
        settled = true;
        reject(err);
        return;
      }
      settled = true;
      reject(new Error(`Ruta interna no encontrada: POST ${targetUrl}`));
    });
  });
}

function normalizeFlow(rawFlow, state) {
  const f = String(rawFlow || '').trim().toLowerCase();
  if (['rcv', 'personas', 'funerario', 'patrimonial', 'patrimoniales', 'proveedor', 'exelixi'].includes(f)) {
    return f === 'funerario' ? 'personas' : f === 'patrimoniales' ? 'patrimonial' : f;
  }
  if (state?.exelixiCatalogFlow || state?.builderProduct) return 'exelixi';
  const prod = String(state?.product || '').trim().toLowerCase();
  if (prod === 'funerario' || prod === 'vida' || prod === 'ap' || prod === 'ap79') return 'personas';
  if (prod === 'proveedor' || prod === 'combinado_familiar') return 'proveedor';
  if (prod === 'patrimoniales' || prod === 'patrimonial') return 'patrimonial';
  return 'rcv';
}

async function defaultEmitPolicy({ req, flow, state, plan, frecuencia, ndias }) {
  const cleanState = {
    ...(state && typeof state === 'object' ? state : {}),
    paymentVerified: false,
    paymentCapture: null,
  };

  if (flow === 'exelixi') {
    return invokeRouterPost(exelixiRoutes, req, '/emit', { state: cleanState });
  }
  if (flow === 'personas' || flow === 'proveedor') {
    return invokeRouterPost(personasRoutes, req, '/emision', {
      state: cleanState,
      frecuencia: frecuencia || cleanState?.funeral?.frecuencia || 'A',
    });
  }
  if (flow === 'patrimonial') {
    return invokeRouterPost(patrimonialRoutes, req, '/emision', {
      state: cleanState,
      plan: plan || cleanState?.selectedPlan?.cplan,
      frecuencia: frecuencia || cleanState?.rcv?.frecuencia || cleanState?.frecuencia || 'A',
    });
  }
  return invokeRouterPost(emisionRoutes, req, '/policies/emit', {
    state: cleanState,
    plan: plan || cleanState?.selectedPlan?.cplan,
    frecuencia: frecuencia || cleanState?.rcv?.frecuencia || 'A',
    ndias: ndias ?? cleanState?.rcv?.ndias,
  });
}

function resolvePublicOriginHint(req) {
  const origin = req.headers.origin;
  if (origin && /^https?:\/\//i.test(origin)) return origin;
  const referer = req.headers.referer;
  if (referer && /^https?:\/\//i.test(referer)) {
    try {
      return new URL(referer).origin;
    } catch {
      /* ignore */
    }
  }
  return undefined;
}

function createPaymentLinksRouter(deps = {}) {
  const router = express.Router();
  const emitPolicyFn = deps.emitPolicyFn || defaultEmitPolicy;
  const createSessionFn = deps.createSessionFn || createNexusPaymentSession;
  const sendWhatsappFn = deps.sendWhatsappFn || sendPaymentLinkWhatsapp;
  const resolveFlowContextFn = deps.resolveFlowContextFn || resolveCheckoutFlowContext;
  const fetchVisibilityFn = deps.fetchVisibilityFn || fetchCanalVisibility;
  const resolveAllowedPayersFn = deps.resolveAllowedPayersFn || resolveAllowedPayersIfRestricted;
  const hasApiKeyFn = deps.hasApiKeyFn || (() => Boolean(getNexusApiKey()));

  function resolveTargetPhone(body, state, flow) {
    const explicit = String(body?.whatsappPhone ?? '').trim();
    if (explicit) return explicit;
    return resolveInsuredPhoneFromState(state, flow);
  }

  async function verifyPermission(req, state) {
    const meta = {
      ...((state && typeof state.metadataCanal === 'object' && state.metadataCanal) || {}),
      ...((req.nexusMetadata && typeof req.nexusMetadata === 'object' && req.nexusMetadata) || {}),
    };
    if (allowsEmitPendingServer(meta, null)) return { allowed: true, meta };

    let visibility = state?.canalVisibility || null;
    if (!visibility && resolveEntityContext(meta)) {
      try {
        visibility = await fetchVisibilityFn(meta, {
          cproducto: meta.cproducto ?? state?.selectedPlan?.cproducto,
          cramo: meta.cramo ?? state?.selectedPlan?.cramo,
        });
      } catch {
        visibility = null;
      }
    }
    return { allowed: allowsEmitPendingServer(meta, visibility), meta };
  }

  function resolveFrecuenciaForFlow(flow, body, state) {
    if (body?.frecuencia) return String(body.frecuencia).trim();
    if (flow === 'personas' || flow === 'proveedor') {
      return String(state?.funeral?.frecuencia || 'A').trim();
    }
    if (flow === 'exelixi') return 'A';
    return String(state?.rcv?.frecuencia || state?.frecuencia || 'A').trim();
  }

  router.post('/emit', async (req, res) => {
    const body = req.body || {};
    const state = body.state;
    if (!state || typeof state !== 'object') {
      return res.status(400).json({
        success: false,
        code: 'MISSING_STATE',
        message: 'Se requiere { state } para emitir y generar el enlace de pago.',
      });
    }

    if (!hasApiKeyFn()) {
      return res.status(503).json({
        success: false,
        code: 'NEXUS_API_KEY_MISSING',
        message: 'NEXUS_API_KEY no configurada para generar enlaces de pago.',
      });
    }

    const { allowed, meta } = await verifyPermission(req, state);
    if (!allowed) {
      return res.status(403).json({
        success: false,
        code: 'EMIT_PENDING_NOT_ALLOWED',
        message: 'Tu rol o canal no tiene permiso para emitir pólizas pendientes con enlace de pago.',
      });
    }

    const sessionId = String(body.sessionId || state.sessionId || '').trim();
    const flow = normalizeFlow(body.flow, state);
    const frecuencia = resolveFrecuenciaForFlow(flow, body, state);
    const targetPhone = resolveTargetPhone(body, state, flow);
    if (body.whatsappPhone !== undefined && !normalizeWhatsappPhone(targetPhone)) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_WHATSAPP_PHONE',
        message: 'El número de teléfono para WhatsApp no es válido (ej. 04241234567 o 584241234567).',
      });
    }

    // Idempotencia por sesión: si ya emitió en esta sesión, solo regenera un link SSO fresco.
    if (sessionId) {
      const cached = _sessionEmissions.get(sessionId);
      if (cached && Date.now() - cached.createdAt <= SESSION_CACHE_TTL_MS && cached.policy?.cnpoliza) {
        try {
          const checkoutInfo = cached.checkoutInfo;
          const { empresaId, moduloGroupId } = await resolveFlowContextFn({ req, state, sessionId });
          const allowedPayers = await resolveAllowedPayersFn({
            empresaId,
            flow,
            state,
          });
          const checkoutBody = buildCheckoutLinkRequest({
            empresaId,
            moduloGroupId,
            flow,
            state,
            meta,
            policy: cached.policy,
            checkoutInfo,
            allowedPayers,
          });
          const session = await createSessionFn(checkoutBody, {
            publicOriginHint: resolvePublicOriginHint(req),
          });
          const whatsapp = await sendWhatsappFn({
            toPhone: targetPhone,
            checkoutUrl: session.redirect_url,
          });
          return res.status(200).json({
            success: true,
            reusedEmission: true,
            policy: cached.policy,
            checkout: checkoutInfo,
            paymentUrl: session.redirect_url,
            expiresInSeconds: 3600,
            whatsapp,
          });
        } catch (linkErr) {
          return res.status(200).json({
            success: true,
            reusedEmission: true,
            policy: cached.policy,
            checkout: cached.checkoutInfo,
            paymentUrl: null,
            paymentLinkError: linkErr.message || 'No se pudo regenerar el enlace de pago.',
          });
        }
      }

      if (_inflightSessions.has(sessionId)) {
        return res.status(409).json({
          success: false,
          code: 'EMISSION_IN_PROGRESS',
          message: 'Ya hay una emisión en curso para esta sesión. Espera unos segundos.',
        });
      }
      _inflightSessions.add(sessionId);
    }

    try {
      const emitRes = await emitPolicyFn({
        req,
        flow,
        state,
        plan: body.plan,
        frecuencia,
        ndias: body.ndias,
      });

      if (!emitRes || emitRes.status >= 400 || !emitRes.data?.success || !emitRes.data?.policy?.cnpoliza) {
        const status = emitRes?.status && emitRes.status >= 400 ? emitRes.status : 502;
        return res.status(status).json(
          emitRes?.data || {
            success: false,
            code: 'EMIT_FAILED',
            message: 'No se pudo emitir la póliza como pendiente.',
          },
        );
      }

      const policy = emitRes.data.policy;
      const mergedQuote = {
        ...(state.quote || {}),
        ...(policy.quote || {}),
        primaCuotaInicial: policy.quote?.primaCuotaInicial ?? state.quote?.primaCuotaInicial ?? 0,
      };
      const checkoutInfo = computeFirstInstallmentCheckout({
        flow,
        quote: mergedQuote,
        frecuencia,
        planName: state.selectedPlan?.name || body.plan || policy.metadata?.planName || '',
        cnpoliza: policy.cnpoliza,
        cnrecibo: policy.cnrecibo || '',
      });

      if (sessionId) {
        _pruneSessionCache();
        _sessionEmissions.set(sessionId, { createdAt: Date.now(), policy, checkoutInfo });
      }

      const flowCtx = await resolveFlowContextFn({ req, state, sessionId });
      const allowedPayers = await resolveAllowedPayersFn({
        empresaId: flowCtx.empresaId,
        flow,
        state,
      });

      try {
        const checkoutBody = buildCheckoutLinkRequest({
          empresaId: flowCtx.empresaId,
          moduloGroupId: flowCtx.moduloGroupId,
          flow,
          state,
          meta,
          policy,
          checkoutInfo,
          allowedPayers,
        });
        const session = await createSessionFn(checkoutBody, {
          publicOriginHint: resolvePublicOriginHint(req),
        });
        const whatsapp = await sendWhatsappFn({
          toPhone: targetPhone,
          checkoutUrl: session.redirect_url,
        });

        return res.status(201).json({
          success: true,
          policy,
          checkout: checkoutInfo,
          paymentUrl: session.redirect_url,
          expiresInSeconds: 3600,
          whatsapp,
        });
      } catch (linkErr) {
        return res.status(201).json({
          success: true,
          policy,
          checkout: checkoutInfo,
          paymentUrl: null,
          paymentLinkError: linkErr.message || 'Póliza emitida, pero falló la generación del enlace en Nexus.',
        });
      }
    } catch (err) {
      const status = err.httpStatus || err.status || 500;
      return res.status(status).json({
        success: false,
        code: err.code || 'PAYMENT_LINK_EMIT_ERROR',
        message: err.message || 'Error al emitir póliza pendiente y generar enlace.',
      });
    } finally {
      if (sessionId) _inflightSessions.delete(sessionId);
    }
  });

  router.post('/regenerate', async (req, res) => {
    const body = req.body || {};
    const state = body.state || {};
    const policy = body.policy;

    if (!policy || !policy.cnpoliza) {
      return res.status(400).json({
        success: false,
        code: 'MISSING_POLICY',
        message: 'Se requiere { policy: { cnpoliza } } para regenerar el enlace.',
      });
    }

    const { allowed, meta } = await verifyPermission(req, state);
    if (!allowed) {
      return res.status(403).json({
        success: false,
        code: 'EMIT_PENDING_NOT_ALLOWED',
        message: 'Tu rol o canal no tiene permiso para generar enlaces de pago.',
      });
    }

    try {
      const flow = normalizeFlow(body.flow, state);
      const targetPhone = resolveTargetPhone(body, state, flow);
      if (body.whatsappPhone !== undefined && !normalizeWhatsappPhone(targetPhone)) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_WHATSAPP_PHONE',
          message: 'El número de teléfono para WhatsApp no es válido (ej. 04241234567 o 584241234567).',
        });
      }
      const frecuencia = resolveFrecuenciaForFlow(flow, body, state);
      const mergedQuote = {
        ...(state.quote || {}),
        ...(policy.quote || {}),
        primaCuotaInicial: policy.quote?.primaCuotaInicial ?? state.quote?.primaCuotaInicial ?? 0,
      };
      const checkoutInfo = computeFirstInstallmentCheckout({
        flow,
        quote: mergedQuote,
        frecuencia,
        planName: state.selectedPlan?.name || body.plan || policy.metadata?.planName || '',
        cnpoliza: policy.cnpoliza,
        cnrecibo: policy.cnrecibo || '',
      });
      const sessionId = String(body.sessionId || state?.sessionId || '').trim();
      const { empresaId, moduloGroupId } = await resolveFlowContextFn({ req, state, sessionId });
      const allowedPayers = await resolveAllowedPayersFn({
        empresaId,
        flow,
        state,
      });
      const checkoutBody = buildCheckoutLinkRequest({
        empresaId,
        moduloGroupId,
        flow,
        state,
        meta,
        policy,
        checkoutInfo,
        allowedPayers,
      });
      const session = await createSessionFn(checkoutBody, {
        publicOriginHint: resolvePublicOriginHint(req),
      });
      const whatsapp = await sendWhatsappFn({
        toPhone: targetPhone,
        checkoutUrl: session.redirect_url,
      });

      return res.status(200).json({
        success: true,
        policy,
        checkout: checkoutInfo,
        paymentUrl: session.redirect_url,
        expiresInSeconds: 3600,
        whatsapp,
      });
    } catch (err) {
      const status = err.httpStatus || err.status || 502;
      return res.status(status).json({
        success: false,
        code: err.code || 'NEXUS_SSO_DELEGATE_ERROR',
        message: err.message || 'No se pudo regenerar el enlace de pago.',
      });
    }
  });

  return router;
}

const defaultRouter = createPaymentLinksRouter();
defaultRouter.createPaymentLinksRouter = createPaymentLinksRouter;
defaultRouter._internal = { _sessionEmissions, normalizeFlow };

module.exports = defaultRouter;
