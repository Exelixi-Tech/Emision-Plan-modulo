/**
 * Rutas para emitir póliza pendiente y generar enlace de pago diferido (SSO Nexus).
 *
 *   POST /api/payment-links/emit       → valida permiso, emite pendiente y genera link SSO
 *   POST /api/payment-links/regenerate → genera un nuevo link SSO sobre póliza ya emitida (sin re-emitir)
 */
const crypto = require('crypto');
const express = require('express');
const { esEmisionPorCanal, avisoOmitidoPorCanal } = require('../lib/emisionPorCanal');
const jwt = require('jsonwebtoken');
const emisionRoutes = require('./emision');
const personasRoutes = require('./personas');
const patrimonialRoutes = require('./patrimonial');
const exelixiRoutes = require('./exelixiEmission');
const { fetchCanalVisibility, resolveEntityContext } = require('../services/canalClient');
const coreLinkClient = require('../services/coreLinkClient');
const { resolveIngresoCajaAfterPayment } = require('../services/collectionAfterPayment');
const { normalizePolizaRcv, collectPolizaRcvReceipt } = require('../services/polizaRcv');
const { resolvePrimaCuotaInicial, resolveProductorSesion } = require('../services/rcvFraccionadoService');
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
  resolveInsuredNameFromState,
  resolveEmissionDueDate,
  resolveDeferredNotifyUrl,
  sendCuotaPendienteWhatsapp,
  sendPagoRecibidoWhatsapp,
} = require('../services/paymentLinkService');
const {
  normalizeEmail,
  resolveInsuredEmailFromState,
  sendCuotaPendienteEmail,
  sendPagoRecibidoEmail,
} = require('../services/sendgridMailService');

const SESSION_CACHE_TTL_MS = 2 * 60 * 60 * 1000;
const NOTIFY_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const _sessionEmissions = new Map(); // sessionId → { createdAt, policy, checkoutInfo }
const _inflightSessions = new Set();

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

function getDeferredVerifySecrets() {
  return [
    ...new Set(
      [
        process.env.TENANT_TOKEN_SECRET,
        process.env.NEXUS_JWT_SECRET,
        process.env.JWT_SECRET,
      ]
        .map((s) => (typeof s === 'string' ? s.trim() : ''))
        .filter(Boolean),
    ),
  ];
}

function verifyAnyTenantJwt(token) {
  const secrets = getDeferredVerifySecrets();
  let lastErr;
  for (const secret of secrets) {
    try {
      return jwt.verify(token, secret, { ignoreExpiration: true });
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('NEXUS_TOKEN_INVALID');
}

function timingSafeSecretMatch(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(String(provided));
  const b = Buffer.from(String(expected));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Auth dedicada para `POST /api/payment-links/notify`:
 * acepta secreto compartido `x-deferred-notify-secret`, JWT `tenant_access` de cualquier
 * submódulo (p.ej. Pagos) o proxy interno local 127.0.0.1.
 */
function deferredNotifyAuth(req, res, next) {
  const expectedSecret = String(process.env.DEFERRED_NOTIFY_SECRET || '').trim();
  const providedSecret = req.headers['x-deferred-notify-secret'];
  if (expectedSecret && timingSafeSecretMatch(providedSecret, expectedSecret)) {
    return next();
  }

  const rawAuth = req.headers.authorization || req.headers['x-nexus-token'];
  const token = rawAuth && typeof rawAuth === 'string'
    ? rawAuth.replace(/^Bearer\s+/i, '').trim()
    : null;

  if (process.env.NEXUS_AUTH_ENABLED !== 'true') {
    if (token) {
      try {
        const decoded = jwt.decode(token);
        if (decoded && typeof decoded === 'object') {
          req.empresa = { id: decoded.empresaId || 1 };
          req.submoduloId = decoded.submoduloId;
          req.nexusMetadata = decoded.metadata || {};
          req.nexusToken = token;
        }
      } catch { /* ignore */ }
    }
    return next();
  }

  if (token) {
    try {
      const payload = verifyAnyTenantJwt(token);
      if (payload?.type !== 'tenant_access' || !payload.empresaId || !payload.submoduloId) {
        return res.status(401).json({
          success: false,
          code: 'DEFERRED_NOTIFY_INVALID_TOKEN',
          message: 'Token inválido para notificar pago diferido.',
        });
      }
      req.empresa = {
        id: payload.empresaId,
        nombre: typeof payload.empresaNombre === 'string' ? payload.empresaNombre : undefined,
      };
      req.submoduloId = payload.submoduloId;
      req.nexusToken = token;
      req.nexusMetadata = payload.metadata || {};
      return next();
    } catch {
      return res.status(401).json({
        success: false,
        code: 'DEFERRED_NOTIFY_INVALID_TOKEN',
        message: 'Token inválido o expirado para notificar pago diferido.',
      });
    }
  }

  const remoteAddr = req.socket?.remoteAddress ?? req.connection?.remoteAddress ?? '';
  if (remoteAddr === '127.0.0.1' || remoteAddr === '::ffff:127.0.0.1') {
    return next();
  }

  return res.status(401).json({
    success: false,
    code: 'DEFERRED_NOTIFY_UNAUTHORIZED',
    message: 'No autorizado para notificar pago diferido.',
  });
}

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

/**
 * R-100229: primaCuotaInicial del estado guardado, en 0 si Sis2000 marca el plan con RCV
 * fraccionado para el productor (así el enlace de pago cobra la misma 1ª cuota que muestra la pantalla y el recibo).
 */
async function resolveRcvCuotaInicial(valor, flow, state) {
  if (String(flow || 'rcv').trim().toLowerCase() !== 'rcv') return valor;
  return resolvePrimaCuotaInicial(valor, {
    cplan: state?.selectedPlan?.cplan,
    cproductor: resolveProductorSesion(state),
    ctipo: state?.vehicle?.ctipo,
    meta: state?.metadataCanal,
  });
}

async function defaultEmitPolicy({ req, flow, state, plan, frecuencia, ndias }) {
  const cleanState = {
    ...(state && typeof state === 'object' ? state : {}),
    paymentVerified: false,
    paymentCapture: null,
    skipPolicyEmissionEmail: true,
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
  const sendWhatsappFn = deps.sendWhatsappFn || sendCuotaPendienteWhatsapp;
  const sendPagoRecibidoWhatsappFn = deps.sendPagoRecibidoWhatsappFn || sendPagoRecibidoWhatsapp;
  const sendCuotaPendienteEmailFn = deps.sendCuotaPendienteEmailFn || sendCuotaPendienteEmail;
  const sendPagoRecibidoEmailFn = deps.sendPagoRecibidoEmailFn || sendPagoRecibidoEmail;
  const activateReceiptFn = deps.activateReceiptFn || resolveIngresoCajaAfterPayment;
  const resolveFlowContextFn = deps.resolveFlowContextFn || resolveCheckoutFlowContext;
  const fetchVisibilityFn = deps.fetchVisibilityFn || fetchCanalVisibility;
  const resolveAllowedPayersFn = deps.resolveAllowedPayersFn || resolveAllowedPayersIfRestricted;
  const resolveNotifyUrlFn = deps.resolveNotifyUrlFn || resolveDeferredNotifyUrl;
  // Con CORE_PAYMENT_LINKS=on el enlace y los avisos los hace el Core (solo pólizas Sis2000 con recibo).
  const usarCoreFn = deps.usarCoreFn || coreLinkClient.usarCore;
  const coreLinkFn = deps.coreLinkFn || coreLinkClient.crearEnlaceCore;
  const hasApiKeyFn = deps.hasApiKeyFn || (() => (usarCoreFn === coreLinkClient.usarCore && coreLinkClient.configuracion().habilitado) || Boolean(getNexusApiKey()));

  const _notifiedReceipts = new Map(); // cnrecibo -> { createdAt, body }
  const _inflightNotifications = new Map();

  function _pruneNotifyCache() {
    if (_notifiedReceipts.size <= 500) return;
    const now = Date.now();
    for (const [k, v] of _notifiedReceipts) {
      if (now - v.createdAt > NOTIFY_CACHE_TTL_MS) _notifiedReceipts.delete(k);
    }
  }

  function resolveTargetPhone(body, state, flow) {
    const explicit = String(body?.whatsappPhone ?? '').trim();
    if (explicit) return explicit;
    return resolveInsuredPhoneFromState(state, flow);
  }

  function resolveTargetEmail(body, state, flow) {
    if (body?.customerEmail !== undefined) {
      return String(body.customerEmail ?? '').trim();
    }
    return resolveInsuredEmailFromState(state, flow);
  }

  async function dispatchPendingLinkNotifications({
    centidad,
    toPhone,
    toEmail,
    insuredName,
    policy,
    planName,
    checkoutInfo,
    dueDate,
    checkoutUrl,
  }) {
    if (esEmisionPorCanal(centidad)) return { whatsapp: avisoOmitidoPorCanal(), email: avisoOmitidoPorCanal() };
    const safeWhatsapp = Promise.resolve()
      .then(() => sendWhatsappFn({
        toPhone,
        insuredName,
        cnpoliza: policy.cnpoliza,
        amountUsd: checkoutInfo.totalUsd,
        dueDate,
        checkoutUrl,
      }))
      .catch((err) => ({
        sent: false,
        to: normalizeWhatsappPhone(toPhone) || null,
        error: err?.message || 'Error enviando WhatsApp de cuota pendiente.',
      }));

    const safeEmail = Promise.resolve()
      .then(() => sendCuotaPendienteEmailFn({
        toEmail,
        insuredName,
        cnpoliza: policy.cnpoliza,
        cnrecibo: policy.cnrecibo || '',
        planName,
        subtitle: checkoutInfo.subtitle,
        fraccionado: checkoutInfo.fraccionado,
        amountUsd: checkoutInfo.totalUsd,
        amountVes: checkoutInfo.totalVes,
        dueDate,
        checkoutUrl,
      }))
      .catch((err) => ({
        sent: false,
        to: normalizeEmail(toEmail) || null,
        error: err?.message || 'Error enviando correo de cuota pendiente.',
      }));

    const [whatsapp, email] = await Promise.all([safeWhatsapp, safeEmail]);
    return { whatsapp, email };
  }

  /**
   * Crea el enlace de pago y avisa al asegurado. Por el Core (CORE_PAYMENT_LINKS=on) o, si no, por Nexus + avisos
   * propios (camino de siempre). Devuelve { paymentUrl, whatsapp, email }; lanza si no hay enlace.
   */
  async function crearEnlaceYAvisar({
    req, flow, state, meta, policy, checkoutInfo, allowedPayers, empresaId, moduloGroupId,
    sessionId, planName, insuredName, dueDate, targetPhone, targetEmail,
  }) {
    const checkoutBody = buildCheckoutLinkRequest({
      empresaId,
      moduloGroupId,
      flow,
      state,
      meta,
      policy,
      checkoutInfo,
      allowedPayers,
      notifyUrl: resolveNotifyUrlFn(),
      whatsappPhone: targetPhone,
      customerEmail: targetEmail,
      insuredName,
    });
    const publicOriginHint = resolvePublicOriginHint(req);
    if (usarCoreFn(flow, policy)) {
      const r = await coreLinkFn({ checkoutBody, flow, policy, sessionId, planName, insuredName, publicOriginHint });
      return { paymentUrl: r.paymentUrl, whatsapp: r.whatsapp, email: r.email };
    }
    const session = await createSessionFn(checkoutBody, { publicOriginHint });
    const { whatsapp, email } = await dispatchPendingLinkNotifications({
      centidad: meta?.centidad,
      toPhone: targetPhone,
      toEmail: targetEmail,
      insuredName,
      policy,
      planName,
      checkoutInfo,
      dueDate,
      checkoutUrl: session.redirect_url,
    });
    return { paymentUrl: session.redirect_url, whatsapp, email };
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
    const targetEmail = resolveTargetEmail(body, state, flow);
    if (body.customerEmail !== undefined && String(body.customerEmail).trim() !== '' && !normalizeEmail(targetEmail)) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_EMAIL',
        message: 'El correo electrónico ingresado no es válido.',
      });
    }

    // Idempotencia por sesión: si ya emitió en esta sesión, solo regenera un link SSO fresco.
    if (sessionId) {
      const cached = _sessionEmissions.get(sessionId);
      if (cached && Date.now() - cached.createdAt <= SESSION_CACHE_TTL_MS && cached.policy?.cnpoliza) {
        try {
          const checkoutInfo = cached.checkoutInfo;
          const insuredName = resolveInsuredNameFromState(state, flow);
          const dueDate = resolveEmissionDueDate(cached.policy, state);
          const planName = state.selectedPlan?.name || body.plan || cached.policy.metadata?.planName || '';
          const { empresaId, moduloGroupId } = await resolveFlowContextFn({ req, state, sessionId });
          const allowedPayers = await resolveAllowedPayersFn({
            empresaId,
            flow,
            state,
          });
          const link = await crearEnlaceYAvisar({
            req, flow, state, meta, policy: cached.policy, checkoutInfo, allowedPayers, empresaId, moduloGroupId,
            sessionId, planName, insuredName, dueDate, targetPhone, targetEmail,
          });
          const { whatsapp, email } = link;
          return res.status(200).json({
            success: true,
            reusedEmission: true,
            policy: cached.policy,
            checkout: checkoutInfo,
            paymentUrl: link.paymentUrl,
            expiresInSeconds: 3600,
            whatsapp,
            email,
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
        primaCuotaInicial: await resolveRcvCuotaInicial(
          policy.quote?.primaCuotaInicial ?? state.quote?.primaCuotaInicial ?? 0,
          flow,
          state,
        ),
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
        const insuredName = resolveInsuredNameFromState(state, flow);
        const dueDate = resolveEmissionDueDate(policy, state);
        const planName = state.selectedPlan?.name || body.plan || policy.metadata?.planName || '';
        const link = await crearEnlaceYAvisar({
          req, flow, state, meta, policy, checkoutInfo, allowedPayers,
          empresaId: flowCtx.empresaId, moduloGroupId: flowCtx.moduloGroupId,
          sessionId, planName, insuredName, dueDate, targetPhone, targetEmail,
        });
        const { whatsapp, email } = link;

        return res.status(201).json({
          success: true,
          policy,
          checkout: checkoutInfo,
          paymentUrl: link.paymentUrl,
          expiresInSeconds: 3600,
          whatsapp,
          email,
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
      const targetEmail = resolveTargetEmail(body, state, flow);
      if (body.customerEmail !== undefined && String(body.customerEmail).trim() !== '' && !normalizeEmail(targetEmail)) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_EMAIL',
          message: 'El correo electrónico ingresado no es válido.',
        });
      }
      const frecuencia = resolveFrecuenciaForFlow(flow, body, state);
      const mergedQuote = {
        ...(state.quote || {}),
        ...(policy.quote || {}),
        primaCuotaInicial: await resolveRcvCuotaInicial(
          policy.quote?.primaCuotaInicial ?? state.quote?.primaCuotaInicial ?? 0,
          flow,
          state,
        ),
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
      const insuredName = resolveInsuredNameFromState(state, flow);
      const dueDate = resolveEmissionDueDate(policy, state);
      const planName = state.selectedPlan?.name || body.plan || policy.metadata?.planName || '';
      const { empresaId, moduloGroupId } = await resolveFlowContextFn({ req, state, sessionId });
      const allowedPayers = await resolveAllowedPayersFn({
        empresaId,
        flow,
        state,
      });
      const link = await crearEnlaceYAvisar({
        req, flow, state, meta, policy, checkoutInfo, allowedPayers, empresaId, moduloGroupId,
        sessionId, planName, insuredName, dueDate, targetPhone, targetEmail,
      });
      const { whatsapp, email } = link;

      return res.status(200).json({
        success: true,
        policy,
        checkout: checkoutInfo,
        paymentUrl: link.paymentUrl,
        expiresInSeconds: 3600,
        whatsapp,
        email,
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

  async function handleDeferredNotify(req, res) {
    const body = req.body || {};
    const statusNorm = body.status != null ? String(body.status).trim().toLowerCase() : 'ok';
    if (body.paymentVerified !== true || (statusNorm && statusNorm !== 'ok')) {
      return res.status(200).json({
        success: true,
        activated: false,
        ignored: true,
        reason: 'payment_not_verified',
      });
    }

    const p = body.payload && typeof body.payload === 'object' ? body.payload : {};
    const pay = (body.payment && typeof body.payment === 'object' ? body.payment : null)
      || (body.paymentCapture && typeof body.paymentCapture === 'object' ? body.paymentCapture : null);
    const chk = body.checkout && typeof body.checkout === 'object' ? body.checkout : {};

    const cleanPoliza = String(p.cnpoliza || p.numeroPoliza || body.cnpoliza || '').trim();
    const cleanRecibo = String(p.cnrecibo || body.cnrecibo || '').trim();

    if (!cleanRecibo) {
      return res.status(400).json({
        success: false,
        code: 'MISSING_RECIBO',
        message: 'cnrecibo es obligatorio para activar el recibo.',
      });
    }
    if (!pay) {
      return res.status(400).json({
        success: false,
        code: 'MISSING_PAYMENT',
        message: 'payment es obligatorio para activar el recibo.',
      });
    }

    const cached = _notifiedReceipts.get(cleanRecibo);
    if (cached && Date.now() - cached.createdAt <= NOTIFY_CACHE_TTL_MS) {
      return res.status(200).json({
        ...cached.body,
        idempotent: true,
      });
    }

    if (_inflightNotifications.has(cleanRecibo)) {
      const inflight = await _inflightNotifications.get(cleanRecibo);
      return res.status(inflight.status).json(inflight.body);
    }

    const workPromise = (async () => {
      const metadata = {};
      const mpagoFallback = Number(
        p.mpagoFallback ?? body.mpagoFallback ?? chk?.totalVes ?? pay.amount ?? 0,
      );

      let resolvedUrl;
      try {
        resolvedUrl = await activateReceiptFn(
          { paymentVerified: true, paymentCapture: pay },
          { cnrecibo: cleanRecibo, mpagoFallback, metadata },
        );
      } catch (err) {
        return {
          status: err.httpStatus || err.status || 502,
          body: {
            success: false,
            code: err.code || 'COLLECTION_ACTIVATE_ERROR',
            message: err.message || 'No se pudo activar el recibo en Sis2000.',
          },
        };
      }

      if (metadata.collectionError) {
        try {
          const { registrarPendiente: regPend } = require('../services/postEmisionPendiente');
          regPend({
            flujo: 'payment_link_notify',
            step: 'cobro_error',
            error: metadata.collectionError,
            state: { paymentVerified: true, paymentCapture: pay },
            cnpoliza: cleanPoliza || undefined,
            cnrecibo: cleanRecibo,
          });
        } catch {
          /* postEmisionPendiente es opcional según rama */
        }
        return {
          status: 502,
          body: {
            success: false,
            code: 'COLLECTION_ACTIVATE_ERROR',
            message: metadata.collectionError,
          },
        };
      }

      if (metadata.collectionSkipped) {
        return {
          status: 400,
          body: {
            success: false,
            code: 'COLLECTION_SKIPPED',
            message: `No se pudo activar el recibo (${metadata.collectionSkipped}).`,
          },
        };
      }

      const url_ingreso_caja = resolvedUrl
        || metadata.collection?.ingresoCaja
        || metadata.collection?.url_ingreso_caja
        || null;
      // Póliza RCV emitida aparte: su recibo se cobra después del principal y un fallo no revierte nada.
      let polizaRcv = normalizePolizaRcv({
        cnpoliza: p.cnpolizaRcv,
        cnrecibo: p.cnreciboRcv,
        urlpoliza: p.urlpolizaRcv,
      });
      if (polizaRcv) {
        const state = { paymentVerified: true, paymentCapture: pay };
        polizaRcv = await collectPolizaRcvReceipt(state, polizaRcv, { mpagoFallback, collect: activateReceiptFn });
        if (polizaRcv.cobro.estado === 'pendiente') {
          console.warn(`[payment-links/notify] cobro pendiente póliza RCV ${polizaRcv.cnpoliza} cnrecibo=${polizaRcv.cnrecibo}: ${polizaRcv.cobro.motivo}`);
          try {
            const { registrarPendiente: regPend } = require('../services/postEmisionPendiente');
            regPend({
              flujo: 'payment_link_notify',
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

      const urlpoliza = String(p.urlpoliza || body.urlpoliza || '').trim();
      const toPhone = String(p.whatsappPhone || body.whatsappPhone || pay.sourcePhone || '').trim();
      const toEmail = String(p.customerEmail || body.customerEmail || chk?.payer?.email || '').trim();
      const insuredName = String(
        p.insuredName || body.insuredName || chk?.payer?.name || 'Cliente',
      ).trim() || 'Cliente';
      const amountUsd = p.amountUsd != null
        ? Number(p.amountUsd)
        : (chk?.totalUsd != null
          ? Number(chk.totalUsd)
          : (pay.amount && Number(chk?.exchangeRate) > 0
            ? round2(Number(pay.amount) / Number(chk.exchangeRate))
            : 0));
      const amountVes = Number(pay.amount ?? chk?.totalVes ?? 0);
      const reference = String(pay.reference || pay.transactionId || pay.xreferencia || '').trim();
      const paidDate = pay.paidOn || pay.fpago || pay.verifiedOn || new Date();

      // Pólizas de canal o punto de comercialización (centidad C): sin WhatsApp ni correo de pago recibido.
      const centidadCanal = p.centidad ?? body.centidad ?? chk?.centidad;
      const [whatsapp, email] = esEmisionPorCanal(centidadCanal)
        ? [avisoOmitidoPorCanal(), avisoOmitidoPorCanal()]
        : await Promise.all([
        Promise.resolve()
          .then(() => sendPagoRecibidoWhatsappFn({
            toPhone,
            insuredName,
            cnrecibo: cleanRecibo,
            cnpoliza: cleanPoliza,
            amountUsd,
            paidDate,
            urlpoliza,
            urlIngresoCaja: url_ingreso_caja || '',
          }))
          .catch((waErr) => ({
            sent: false,
            to: normalizeWhatsappPhone(toPhone) || null,
            error: waErr?.message || 'Error enviando WhatsApp de pago recibido.',
          })),
        Promise.resolve()
          .then(() => sendPagoRecibidoEmailFn({
            toEmail,
            insuredName,
            cnrecibo: cleanRecibo,
            cnpoliza: cleanPoliza,
            amountUsd,
            amountVes,
            paidDate,
            reference,
            urlpoliza,
            urlIngresoCaja: url_ingreso_caja || '',
            // Anexos del plan (iTop R-095690): vienen en el payload diferido (paymentLinkService).
            urlAnexos: Array.isArray(p.url_anexos) ? p.url_anexos : [],
          }))
          .catch((mailErr) => ({
            sent: false,
            to: normalizeEmail(toEmail) || null,
            error: mailErr?.message || 'Error enviando correo de pago recibido.',
          })),
      ]);

      const okBody = {
        success: true,
        activated: true,
        cnpoliza: cleanPoliza || null,
        cnrecibo: cleanRecibo,
        urlpoliza: urlpoliza || null,
        url_ingreso_caja,
        collection: metadata.collection || null,
        ...(polizaRcv ? { polizaRcv } : {}),
        whatsapp,
        email,
      };
      _pruneNotifyCache();
      _notifiedReceipts.set(cleanRecibo, { createdAt: Date.now(), body: okBody });
      return { status: 200, body: okBody };
    })();

    _inflightNotifications.set(cleanRecibo, workPromise);
    try {
      const result = await workPromise;
      return res.status(result.status).json(result.body);
    } finally {
      _inflightNotifications.delete(cleanRecibo);
    }
  }

  router.post('/notify', handleDeferredNotify);
  router.handleDeferredNotify = handleDeferredNotify;
  router.deferredNotifyAuth = deferredNotifyAuth;

  return router;
}

const defaultRouter = createPaymentLinksRouter();
defaultRouter.createPaymentLinksRouter = createPaymentLinksRouter;
defaultRouter.deferredNotifyAuth = deferredNotifyAuth;
defaultRouter._internal = { _sessionEmissions, normalizeFlow };

module.exports = defaultRouter;
