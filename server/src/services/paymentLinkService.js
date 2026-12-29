/**
 * Servicio para emitir pólizas pendientes y generar enlaces de pago diferido
 * vía Nexus `POST /api/flow/checkout-link`.
 */
const axios = require('axios');
const { fetchProductConfig } = require('./nexusProductConfig');
const { normalizeEmail, resolveInsuredEmailFromState } = require('./sendgridMailService');

const CUOTAS_GENERAL = { A: 1, S: 2, T: 4, C: 3, M: 12, E: 1, D: 1, B: 1 };
const CUOTAS_PERSONAS = { A: 1, S: 2, T: 4, M: 12 };

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

function getNexusApiKey() {
  return String(
    process.env.NEXUS_API_KEY
    || process.env.NEXUS_SERVICE_API_KEY
    || process.env.NEXUS_SSO_API_KEY
    || '',
  ).trim();
}

const getNexusSsoApiKey = getNexusApiKey;

function getNexusBaseUrls() {
  const primary = String(
    process.env.NEXUS_API_URL
    || process.env.NEXUS_SSO_URL
    || 'http://127.0.0.1:3092',
  ).trim().replace(/\/$/, '');
  const bases = [];
  try {
    const parsed = new URL(primary);
    const hasEmptyPath = !parsed.pathname || parsed.pathname === '/';
    if (!parsed.port && hasEmptyPath) {
      bases.push(`${primary}/nexus-api`);
    }
  } catch {
    /* ignore */
  }
  bases.push(primary);
  if (!primary.includes('127.0.0.1') && !primary.includes('localhost')) {
    bases.push('http://127.0.0.1:3092');
  }
  return [...new Set(bases)];
}

/**
 * Paridad con `allowsEmitPending` del frontend:
 * backoffice, admin, productores/canales con permiso o canales cuyo tipoEmision
 * no exige pago verificado previo.
 */
function allowsEmitPendingServer(meta = {}, canalVisibility = null) {
  const m = meta && typeof meta === 'object' ? meta : {};
  if (String(m.allowPaymentLink ?? '').trim().toLowerCase() === 'false') {
    return false;
  }

  const origen = String(m.origen ?? m.source ?? '').trim().toLowerCase();
  const allowPending =
    String(m.allowPendingEmission ?? '').trim().toLowerCase() === 'true'
    || String(m.allowPaymentLink ?? '').trim().toLowerCase() === 'true';
  const crol = String(m.crol ?? '').trim();
  const centidad = String(m.centidad ?? '').trim().toUpperCase();
  const cusuario = String(m.cusuario ?? '').trim();

  const isBackoffice = origen === 'backoffice';
  const isAdmin = crol === '1' || cusuario === '1' || centidad === 'A';
  const isProductor =
    crol === '5'
    || crol === '8'
    || centidad === 'P'
    || (m.cproductor != null
      && String(m.cproductor).trim() !== ''
      && String(m.cproductor).trim() !== '80080');

  if (isBackoffice || allowPending || isAdmin || isProductor) {
    if (origen === 'marketplace' && !allowPending) {
      return false;
    }
    return true;
  }

  if (!canalVisibility || !canalVisibility.ui) {
    return false;
  }
  return (
    canalVisibility.tipoEmision != null
    && canalVisibility.ui.requierePagoVerificado === false
  );
}

/**
 * Calcula el monto exacto a cobrar en el enlace de pago (1ª cuota en fraccionadas,
 * o prima total en anuales / vigencia corta).
 */
function computeFirstInstallmentCheckout({
  flow = 'rcv',
  quote = {},
  frecuencia = 'A',
  planName = '',
  cnpoliza = '',
  cnrecibo = '',
}) {
  const normalizedFlow = String(flow || 'rcv').trim().toLowerCase();
  const isPersonas = normalizedFlow === 'personas' || normalizedFlow === 'proveedor';
  const isExelixi = normalizedFlow === 'exelixi';

  let ifrecuencia = String(frecuencia || 'A').trim().toUpperCase().charAt(0) || 'A';
  if (isExelixi) ifrecuencia = 'A';
  if (isPersonas && ifrecuencia === 'C') ifrecuencia = 'A';

  let cuotas = isPersonas
    ? (CUOTAS_PERSONAS[ifrecuencia] || 1)
    : (CUOTAS_GENERAL[ifrecuencia] || 1);

  const q = quote && typeof quote === 'object' ? quote : {};
  const ptasaRaw = Number(q.ptasa ?? 1);
  const ptasa = Number.isFinite(ptasaRaw) && ptasaRaw > 0 ? ptasaRaw : 1;

  const rawUsd = Number(q.mprimaext ?? 0);
  const rawVes = Number(q.mprima ?? 0);
  const annualUsd = Number.isFinite(rawUsd) && rawUsd > 0
    ? rawUsd
    : (Number.isFinite(rawVes) && rawVes > 0 && ptasa > 0 ? rawVes / ptasa : 0);
  const annualVes = Number.isFinite(rawVes) && rawVes > 0
    ? rawVes
    : (annualUsd > 0 ? annualUsd * ptasa : 0);

  let totalUsd = annualUsd > 0 ? round2(annualUsd) : undefined;
  let totalVes = round2(annualVes);

  const rcvCuotaInicialRaw = normalizedFlow === 'rcv' && cuotas > 1
    ? Math.max(0, Number(q.primaCuotaInicial ?? 0))
    : 0;

  if (rcvCuotaInicialRaw > 0 && annualUsd > 0) {
    if (rcvCuotaInicialRaw >= annualUsd) {
      cuotas = 1;
    }
    if (cuotas > 1) {
      const rcvInitUsd = round2(rcvCuotaInicialRaw);
      const restUsd = (annualUsd - rcvInitUsd) / cuotas;
      const firstUsdExact = rcvInitUsd + restUsd;
      totalUsd = round2(firstUsdExact);
      totalVes = round2(firstUsdExact * ptasa);
    }
  } else if (cuotas > 1) {
    if (annualUsd > 0) {
      const cuotaUsd = round2(annualUsd) / cuotas;
      totalUsd = round2(cuotaUsd);
      totalVes = round2(cuotaUsd * ptasa);
    } else if (annualVes > 0) {
      totalVes = round2(annualVes / cuotas);
    }
  }

  const fraccionado = cuotas > 1;
  const cleanPlan = String(planName || '').trim();
  const title = cleanPlan
    ? `Póliza ${cnpoliza || ''} · ${cleanPlan}`.trim()
    : `Póliza ${cnpoliza || ''}`.trim();
  const subtitle = fraccionado
    ? `1ª de ${cuotas} cuotas${cnrecibo ? ` · Recibo ${cnrecibo}` : ''}`
    : (cnrecibo ? `Pago único · Recibo ${cnrecibo}` : 'Pago único · La Mundial de Seguros');

  return {
    ifrecuencia,
    cuotas,
    fraccionado,
    totalVes,
    totalUsd,
    exchangeRate: ptasa,
    title: title || 'Pago de Póliza',
    subtitle,
    lines: [
      {
        label: cleanPlan ? `${cleanPlan} (${cnpoliza})` : `Póliza ${cnpoliza}`,
        amountVes: totalVes,
        ...(totalUsd != null ? { amountUsd: totalUsd } : {}),
      },
    ],
  };
}

function normalizeDocNumber(raw) {
  return String(raw ?? '').replace(/\D/g, '');
}

function docKey(type, raw) {
  const str = String(raw ?? '').toUpperCase().trim();
  const digits = str.replace(/\D/g, '');
  if (!digits) return null;
  const fromRaw = /^[VEJGP]/.test(str) ? str[0] : '';
  const fromType = String(type ?? '').toUpperCase().trim();
  const letter = fromRaw || (/^[VEJGP]$/.test(fromType) ? fromType : 'V');
  return `${letter}${digits}`;
}

function buildAllowedPayersFromState(state, flow) {
  const s = state && typeof state === 'object' ? state : {};
  const tomador = s.tomador || {};
  const isPersonas = flow === 'personas' || flow === 'proveedor';
  let titular = null;
  if (isPersonas) {
    const asegurados = Array.isArray(s.funeral?.asegurados) ? s.funeral.asegurados : [];
    const found = asegurados.find((p) => String(p?.parentesco) === '1') || asegurados[0];
    titular = found?.identificacion ? found : tomador;
  } else {
    titular = s.sameInsured === false ? s.asegurado : tomador;
  }

  const toEntry = (person, role) => {
    const key = docKey(person?.tipoDoc, person?.identificacion);
    if (!key) return null;
    const name = [person?.nombre, person?.apellido].filter(Boolean).join(' ').trim();
    return {
      role,
      documentType: key[0],
      documentNumber: key.slice(1),
      ...(name ? { name } : {}),
      ...(person?.telefono ? { phone: String(person.telefono).trim() } : {}),
    };
  };

  const tEntry = toEntry(tomador, 'Tomador');
  const aEntry = toEntry(titular, 'Titular');
  if (tEntry && aEntry && `${tEntry.documentType}${tEntry.documentNumber}` === `${aEntry.documentType}${aEntry.documentNumber}`) {
    return [{ ...tEntry, role: 'Tomador y titular' }];
  }
  return [tEntry, aEntry].filter(Boolean);
}

async function resolveAllowedPayersIfRestricted({ empresaId = 1, flow = 'rcv', state }) {
  try {
    const productKey = flow === 'personas' || flow === 'proveedor' ? 'funerario' : 'rcv';
    const cfg = await fetchProductConfig(empresaId, productKey, 'pagos');
    const restricted = cfg?.metodosPagadorRestringido;
    if (!Array.isArray(restricted) || restricted.length === 0) return null;
    const payers = buildAllowedPayersFromState(state, flow);
    return payers.length > 0 ? payers : null;
  } catch {
    return null;
  }
}

function pickPayerFromState(state = {}) {
  const src = state.differentPayer && state.pagador?.identificacion
    ? state.pagador
    : (state.tomador || {});
  const documentType = String(src.tipoDoc || 'V').trim().toUpperCase().charAt(0) || 'V';
  const documentNumber = normalizeDocNumber(src.identificacion);
  const name = [src.nombre, src.apellido].filter(Boolean).join(' ').trim();
  const phone = src.telefono ? String(src.telefono).trim() : undefined;
  const email = src.email ? String(src.email).trim() : undefined;

  return {
    ...(documentType ? { documentType } : {}),
    ...(documentNumber ? { documentNumber } : {}),
    ...(name ? { name } : {}),
    ...(phone ? { phone } : {}),
    ...(email ? { email } : {}),
  };
}

function buildCheckoutPayload({
  flow = 'rcv',
  state,
  meta = {},
  policy,
  checkoutInfo,
  allowedPayers = null,
  notifyUrl,
  whatsappPhone,
  customerEmail,
  insuredName,
}) {
  const m = meta && typeof meta === 'object' ? meta : {};
  const cproductor = String(m.cproductor || process.env.LAMUNDIAL_PRODUCTOR || '80080').trim();
  const canal = String(m.canal || m.ccanalalt_in || m.ccanalalt || m.citem || '1').trim();
  const cnpoliza = String(policy?.cnpoliza || policy?.number || '').trim();
  const cnrecibo = String(policy?.cnrecibo || '').trim();
  const idOperacion = `${cnpoliza}:${cnrecibo || policy?.internalPolicyId || '1'}`;
  const productKey = (flow === 'personas' || flow === 'proveedor')
    ? 'funerario'
    : (flow === 'patrimonial' ? 'patrimoniales' : 'rcv');

  const resolvedNotifyUrl = notifyUrl !== undefined
    ? String(notifyUrl || '').trim()
    : resolveDeferredNotifyUrl();
  const normalizedPhone = normalizeWhatsappPhone(
    whatsappPhone || resolveInsuredPhoneFromState(state, flow),
  );
  const normalizedEmail = normalizeEmail(
    customerEmail || resolveInsuredEmailFromState(state, flow),
  );
  const resolvedInsuredName =
    String(insuredName || resolveInsuredNameFromState(state, flow) || 'Cliente').trim() || 'Cliente';

  const canalContext = {};
  const copyKeys = [
    'centidad', 'citem', 'cproducto', 'cramo', 'cgestor', 'cgestor_in',
    'cusuario', 'ccanalalt', 'ccanalalt_in', 'cscanalalt', 'cscanalalt_in',
    'origen', 'crol',
  ];
  for (const k of copyKeys) {
    if (m[k] != null && String(m[k]).trim() !== '') {
      canalContext[k] = m[k];
    }
  }

  return {
    cproductor,
    canal,
    checkout: {
      referenceId: idOperacion,
      title: checkoutInfo.title,
      subtitle: checkoutInfo.subtitle,
      totalVes: checkoutInfo.totalVes,
      ...(checkoutInfo.totalUsd != null ? { totalUsd: checkoutInfo.totalUsd } : {}),
      exchangeRate: checkoutInfo.exchangeRate,
      lines: checkoutInfo.lines,
    },
    rules: {
      requirePayment: true,
      // Solo mobile y otp en rules.methods; en fraccionado Pagos activa Domiciliación
      // automáticamente en la fase 2 después de cobrar la 1ª cuota.
      methods: ['mobile', 'otp'],
      fraccionado: checkoutInfo.fraccionado,
      autoRedirect: false,
      onSuccess: {
        mode: 'none',
        ...(resolvedNotifyUrl ? { webhookUrl: resolvedNotifyUrl } : {}),
      },
    },
    payer: pickPayerFromState(state),
    payload: {
      idOperacion,
      deferredPolicyCheckout: true,
      product: productKey,
      cproductor,
      canal,
      ...canalContext,
      cnpoliza,
      numeroPoliza: cnpoliza,
      cnrecibo,
      internalPolicyId: policy?.internalPolicyId || '',
      urlpoliza: policy?.urlpoliza || '',
      url_conductor_habitual: policy?.url_conductor_habitual || '',
      url_club_arys: policy?.url_club_arys || '',
      ...(policy?.polizaRcv?.cnrecibo
        ? {
            cnpolizaRcv: policy.polizaRcv.cnpoliza,
            cnreciboRcv: policy.polizaRcv.cnrecibo,
            urlpolizaRcv: policy.polizaRcv.urlpoliza || '',
          }
        : {}),
      frecuencia: checkoutInfo.ifrecuencia,
      ifrecuencia: checkoutInfo.ifrecuencia,
      fraccionado: checkoutInfo.fraccionado,
      ncuota: checkoutInfo.cuotas,
      requireFirstPayment: checkoutInfo.fraccionado,
      requireDomiciliacion: checkoutInfo.fraccionado,
      exelixiCatalog: Boolean(policy?.metadata?.exelixiCatalog),
      ...(resolvedNotifyUrl ? { notifyUrl: resolvedNotifyUrl } : {}),
      ...(normalizedPhone ? { whatsappPhone: normalizedPhone } : {}),
      ...(normalizedEmail ? { customerEmail: normalizedEmail } : {}),
      insuredName: resolvedInsuredName,
      ...(checkoutInfo?.totalUsd != null ? { amountUsd: checkoutInfo.totalUsd } : {}),
      ...(Array.isArray(allowedPayers) && allowedPayers.length > 0 ? { allowedPayers } : {}),
    },
  };
}

/**
 * Resuelve `{ empresaId, moduloGroupId }` requeridos por `POST /api/flow/checkout-link`.
 * Orden: estado hidratado (`_flowMeta`) -> `GET /api/flow/session/:sid` ->
 * `POST /api/flow/start-from-token` -> `NEXUS_DEFAULT_MODULO_GROUP_ID`.
 */
async function resolveCheckoutFlowContext({ req, state, sessionId, httpClient = axios } = {}) {
  let empresaId = Number(req?.empresa?.id || state?._flowMeta?.empresaId || 1) || 1;
  const fromState = Number(state?._flowMeta?.moduloGroupId ?? state?.moduloGroupId ?? 0);
  if (Number.isInteger(fromState) && fromState > 0) {
    return { empresaId, moduloGroupId: fromState };
  }

  async function fetchGroupFromSid(sid) {
    if (!sid) return null;
    for (const base of getNexusBaseUrls()) {
      try {
        const res = await httpClient.get(
          `${base}/api/flow/session/${encodeURIComponent(sid)}`,
          { timeout: 8_000, validateStatus: () => true },
        );
        if (res.status === 200 && res.data?.success && res.data?.data) {
          const emp = Number(res.data.data.empresaId || 0);
          if (emp > 0) empresaId = emp;
          const grp = Number(
            res.data.data.data?._flowMeta?.moduloGroupId
            ?? res.data.data.moduloGroupId
            ?? 0,
          );
          if (Number.isInteger(grp) && grp > 0) {
            return { empresaId, moduloGroupId: grp };
          }
        }
      } catch {
        /* intentar siguiente base */
      }
    }
    return null;
  }

  const cleanSid = String(sessionId || state?.sessionId || '').trim();
  if (cleanSid) {
    const found = await fetchGroupFromSid(cleanSid);
    if (found) return found;
  }

  const nexusToken = req?.nexusToken;
  if (nexusToken) {
    for (const base of getNexusBaseUrls()) {
      try {
        const res = await httpClient.post(
          `${base}/api/flow/start-from-token`,
          { nexus_token: nexusToken },
          { timeout: 8_000, validateStatus: () => true },
        );
        if (res.status >= 200 && res.status < 300 && res.data?.data?.sid) {
          const found = await fetchGroupFromSid(String(res.data.data.sid));
          if (found) return found;
        }
      } catch {
        /* intentar siguiente base */
      }
    }
  }

  const envGrp = Number(process.env.NEXUS_DEFAULT_MODULO_GROUP_ID || 0);
  if (Number.isInteger(envGrp) && envGrp > 0) {
    return { empresaId, moduloGroupId: envGrp };
  }

  const err = new Error('No se pudo determinar moduloGroupId del flujo en Nexus para generar el enlace de pago.');
  err.code = 'MISSING_MODULO_GROUP_ID';
  err.httpStatus = 400;
  throw err;
}

/**
 * Construye el request para `POST /api/flow/checkout-link` de Nexus.
 */
function buildCheckoutLinkRequest({
  empresaId = 1,
  moduloGroupId,
  flow = 'rcv',
  state,
  meta = {},
  policy,
  checkoutInfo,
  allowedPayers = null,
  notifyUrl,
  whatsappPhone,
  customerEmail,
  insuredName,
}) {
  const built = buildCheckoutPayload({
    flow,
    state,
    meta,
    policy,
    checkoutInfo,
    allowedPayers,
    notifyUrl,
    whatsappPhone,
    customerEmail,
    insuredName,
  });
  return {
    empresaId: Number(empresaId) || 1,
    moduloGroupId: Number(moduloGroupId),
    checkout: built.checkout,
    rules: built.rules,
    payer: built.payer,
    payload: built.payload,
  };
}

/** Compatibilidad retroactiva: construye request legacy para `/api/auth/sso-delegate`. */
function buildSsoDelegateRequest({
  flow = 'rcv',
  state,
  meta = {},
  policy,
  checkoutInfo,
  allowedPayers = null,
  notifyUrl,
  whatsappPhone,
  customerEmail,
  insuredName,
}) {
  const built = buildCheckoutPayload({
    flow,
    state,
    meta,
    policy,
    checkoutInfo,
    allowedPayers,
    notifyUrl,
    whatsappPhone,
    customerEmail,
    insuredName,
  });
  return {
    target: 'pagos',
    cproductor: built.cproductor,
    canal: built.canal,
    metadata: {
      cproductor: built.cproductor,
      canal: built.canal,
      checkout: built.checkout,
      rules: built.rules,
      payer: built.payer,
      payload: built.payload,
    },
  };
}

function rewriteRedirectUrlIfLocal(redirectUrl, publicOriginHint) {
  if (!redirectUrl || typeof redirectUrl !== 'string') return redirectUrl;
  const configuredPublic = String(process.env.PAGOS_PUBLIC_URL || '').trim().replace(/\/$/, '');
  try {
    const parsed = new URL(redirectUrl);
    const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (!isLocal) return redirectUrl;

    const targetBase = configuredPublic || (publicOriginHint && !/localhost|127\.0\.0\.1/i.test(publicOriginHint) ? publicOriginHint.replace(/\/$/, '') : '');
    if (!targetBase) return redirectUrl;

    const baseParsed = new URL(targetBase);
    const origPort = parsed.port;
    parsed.protocol = baseParsed.protocol;
    parsed.host = baseParsed.host;
    if (baseParsed.pathname && baseParsed.pathname !== '/' && (!parsed.pathname || parsed.pathname === '/')) {
      parsed.pathname = baseParsed.pathname;
    } else if (!configuredPublic && origPort === '5184' && (!parsed.pathname || parsed.pathname === '/')) {
      parsed.pathname = '/pagos/';
    }
    return parsed.toString();
  } catch {
    return redirectUrl;
  }
}

async function createNexusPaymentSession(checkoutLinkBody, { publicOriginHint, httpClient = axios } = {}) {
  const apiKey = getNexusApiKey();
  if (!apiKey) {
    const err = new Error('NEXUS_API_KEY no configurada en emision-api para generar enlaces de pago.');
    err.code = 'NEXUS_API_KEY_MISSING';
    err.httpStatus = 503;
    throw err;
  }

  let lastErr = null;
  for (const base of getNexusBaseUrls()) {
    const url = `${base}/api/flow/checkout-link`;
    try {
      const res = await httpClient.post(url, checkoutLinkBody, {
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
        },
        timeout: 20_000,
        validateStatus: () => true,
      });

      const bodyData = res.data && typeof res.data === 'object' ? res.data : null;
      const checkoutUrl = bodyData?.data?.checkoutUrl || bodyData?.checkoutUrl || bodyData?.redirect_url;
      if (res.status >= 200 && res.status < 300 && typeof checkoutUrl === 'string' && checkoutUrl.trim()) {
        return {
          redirect_url: rewriteRedirectUrlIfLocal(checkoutUrl.trim(), publicOriginHint),
          sid: bodyData?.data?.sid || null,
          pagosModule: bodyData?.data?.pagosModule || null,
        };
      }

      const msg = res.status >= 200 && res.status < 300
        ? 'Respuesta inválida de Nexus checkout-link (sin checkoutUrl).'
        : (bodyData?.message || `Nexus HTTP ${res.status}`);
      lastErr = new Error(msg);
      lastErr.httpStatus = res.status >= 400 && res.status < 500 ? res.status : 502;
      lastErr.code = bodyData?.code || 'NEXUS_CHECKOUT_LINK_ERROR';
      // 4xx es error de validación/permiso, no reintentar en fallback local
      if (res.status >= 400 && res.status < 500) break;
    } catch (err) {
      lastErr = err;
    }
  }

const out = lastErr instanceof Error ? lastErr : new Error('No se pudo conectar con Nexus checkout-link.');
  if (!out.httpStatus) out.httpStatus = 502;
  if (!out.code) out.code = 'NEXUS_CHECKOUT_LINK_ERROR';
  throw out;
}

/**
 * Normaliza un número de teléfono venezolano/internacional al formato WhatsApp (ej. 584241234567).
 * Devuelve '' si no cumple formato móvil/fijo válido.
 */
function normalizeWhatsappPhone(raw) {
  let digits = String(raw ?? '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('00') && digits.length >= 13) {
    digits = digits.slice(2);
  }
  if (digits.startsWith('580') && digits.length === 13) {
    digits = '58' + digits.slice(3);
  } else if (digits.startsWith('0') && digits.length === 11) {
    digits = '58' + digits.slice(1);
  } else if (digits.length === 10 && /^[24]\d{9}$/.test(digits)) {
    digits = '58' + digits;
  }

  if (digits.startsWith('58')) {
    return /^58[24]\d{9}$/.test(digits) ? digits : '';
  }
  return /^\d{11,15}$/.test(digits) ? digits : '';
}

/** Obtiene el teléfono del asegurado principal (titular) con fallback al tomador. */
function resolveInsuredPhoneFromState(state = {}, flow = 'rcv') {
  const s = state && typeof state === 'object' ? state : {};
  const f = String(flow || 'rcv').trim().toLowerCase();
  if (f === 'personas' || f === 'proveedor' || f === 'funerario') {
    const asegurados = Array.isArray(s.funeral?.asegurados) ? s.funeral.asegurados : [];
    const titular = asegurados.find((p) => String(p?.parentesco) === '1') || asegurados[0];
    const candidate =
      titular?.telefono
      || (s.sameInsured === false ? s.asegurado?.telefono : '')
      || s.tomador?.telefono
      || '';
    return String(candidate || '').trim();
  }
  const person = s.sameInsured === false && s.asegurado ? s.asegurado : s.tomador;
  const candidate = person?.telefono || s.tomador?.telefono || '';
  return String(candidate || '').trim();
}

/** Formatea un monto USD para plantillas Meta con coma decimal (ej. 25.5 -> "25,50"). */
function formatUsdForWhatsapp(amountUsd) {
  const n = Number(amountUsd);
  if (!Number.isFinite(n) || n < 0) return '0,00';
  return n.toFixed(2).replace('.', ',');
}

/** Formatea una fecha a DD/MM/YYYY en zona America/Caracas evitando desfase UTC. */
function formatDateDMY(input) {
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(trimmed)) return trimmed;
    const iso = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
  }
  const candidate = input ? new Date(input) : new Date();
  const date = Number.isNaN(candidate.getTime()) ? new Date() : candidate;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Caracas',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(date);
  const byType = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${byType.day}/${byType.month}/${byType.year}`;
}

/** Obtiene el nombre completo del asegurado titular con fallback al tomador. */
function resolveInsuredNameFromState(state = {}, flow = 'rcv') {
  const s = state && typeof state === 'object' ? state : {};
  const f = String(flow || 'rcv').trim().toLowerCase();
  const fullName = (person) => (
    person && typeof person === 'object'
      ? [person.nombre, person.apellido].filter(Boolean).join(' ').trim()
      : ''
  );

  if (f === 'personas' || f === 'proveedor' || f === 'funerario') {
    const asegurados = Array.isArray(s.funeral?.asegurados) ? s.funeral.asegurados : [];
    const titular = asegurados.find((p) => String(p?.parentesco) === '1') || asegurados[0];
    const alt = s.sameInsured === false ? s.asegurado : s.tomador;
    return fullName(titular) || fullName(alt) || fullName(s.tomador) || 'Cliente';
  }

  const person = s.sameInsured === false && s.asegurado ? s.asegurado : s.tomador;
  return fullName(person) || fullName(s.tomador) || 'Cliente';
}

/** Resuelve la fecha de emisión/vigencia para vencimiento (DD/MM/YYYY). */
function resolveEmissionDueDate(policy = {}, state = {}) {
  const raw =
    policy?.fdesde
    || policy?.metadata?.fdesde
    || policy?.emittedAt
    || state?.fdesde
    || new Date();
  return formatDateDMY(raw);
}

/** Extrae el sufijo después de `/pagos/` (sin `/` inicial) para la plantilla Meta. */
function extractCheckoutUrlSuffix(checkoutUrl) {
  if (!checkoutUrl || typeof checkoutUrl !== 'string') return '';
  const trimmed = checkoutUrl.trim();
  if (!trimmed) return '';
  let target = trimmed;
  try {
    const parsed = new URL(trimmed);
    target = `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    /* usar string relativo tal cual */
  }
  const match = target.match(/\/pagos(?:\/(.*)|(\?.*|#.*))$/i);
  if (match) {
    const rest = match[1] ?? match[2] ?? '';
    return rest.replace(/^\/+/, '').trim();
  }
  return '';
}

function extractUrlSuffixAfterPattern(rawUrl, regex) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  let target = trimmed;
  try {
    const parsed = new URL(trimmed);
    target = `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    /* aceptar ruta relativa */
  }
  const match = target.match(regex);
  if (!match || match.index == null) return '';
  return target.slice(match.index + match[0].length).replace(/^\/+/, '').trim();
}

/** Extrae el sufijo después de `/poliza/` para botón 0 de `pago_recibido_poliza_qa`. */
function extractPolizaPdfSuffix(urlpoliza) {
  return extractUrlSuffixAfterPattern(urlpoliza, /\/poliza\//i);
}

/** Extrae el sufijo después de `/ingreso_caja/` (o `/ingreso-caja/`) para botón 1. */
function extractIngresoCajaSuffix(urlIngresoCaja) {
  return extractUrlSuffixAfterPattern(urlIngresoCaja, /\/ingreso[_-]caja\//i);
}

/** URL de callback que Emisión pasa a Nexus checkout-link (`payload.notifyUrl`). */
function resolveDeferredNotifyUrl() {
  const explicit = String(process.env.EMISION_NOTIFY_URL || '').trim();
  if (explicit) return explicit;

  const base = String(
    process.env.EMISION_NOTIFY_BASE_URL || process.env.EMISION_PUBLIC_URL || '',
  ).trim().replace(/\/+$/, '');
  if (base) {
    if (base.endsWith('/api/payment-links/notify')) return base;
    if (base.endsWith('/api')) return `${base}/payment-links/notify`;
    return `${base}/api/payment-links/notify`;
  }

  const port = parseInt(process.env.PORT, 10) || 4004;
  return `http://127.0.0.1:${port}/api/payment-links/notify`;
}

/** Extrae únicamente el JWT de `nexus_token` desde `checkoutUrl` (compatibilidad). */
function extractNexusTokenFromCheckoutUrl(checkoutUrl) {
  if (!checkoutUrl || typeof checkoutUrl !== 'string') return '';
  try {
    const parsed = new URL(checkoutUrl);
    return String(parsed.searchParams.get('nexus_token') || '').trim();
  } catch {
    const match = checkoutUrl.match(/[?&]nexus_token=([^&#]+)/);
    return match ? decodeURIComponent(match[1]).trim() : '';
  }
}

function resolveRaymundoWhatsappUrl() {
  return String(process.env.URL_RAYMUNDO || '').trim().replace(/\/+$/, '');
}

const resolveRaymundoWebhookUrl = resolveRaymundoWhatsappUrl;

async function postMetaWhatsappTemplate({
  to,
  templateName,
  languageCode = 'es',
  components,
  httpClient = axios,
}) {
  const url = resolveRaymundoWhatsappUrl();
  const token = String(process.env.TOKEN_RAYMUNDO || '').trim();
  if (!url || !token) {
    return {
      sent: false,
      to,
      error: 'Variables URL_RAYMUNDO / TOKEN_RAYMUNDO no configuradas en el servidor.',
    };
  }

  try {
    const res = await httpClient.post(
      url,
      {
        messaging_product: 'whatsapp',
        to,
        type: 'template',
        template: {
          name: templateName,
          language: { code: languageCode },
          components,
        },
      },
      {
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        timeout: 15_000,
        validateStatus: () => true,
      },
    );
    if (res.status >= 200 && res.status < 300) {
      const messageId = res.data?.messages?.[0]?.id;
      return {
        sent: true,
        to,
        ...(messageId ? { messageId } : {}),
      };
    }
    const detail = (res.data && typeof res.data === 'object'
      && (res.data.error?.message || res.data.message || (typeof res.data.error === 'string' ? res.data.error : '')))
      ? String(res.data.error?.message || res.data.message || res.data.error)
      : `Meta WhatsApp HTTP ${res.status}`;
    return { sent: false, to, error: detail };
  } catch (err) {
    return {
      sent: false,
      to,
      error: err.message || 'No se pudo conectar con la API de WhatsApp (Meta).',
    };
  }
}

/** Envía plantilla Meta `poliza_cuota_pendiente_qa` con enlace de pago diferido. */
async function sendCuotaPendienteWhatsapp({
  toPhone,
  insuredName,
  cnpoliza,
  amountUsd,
  dueDate,
  checkoutUrl,
  httpClient = axios,
} = {}) {
  const to = normalizeWhatsappPhone(toPhone);
  if (!to) {
    return {
      sent: false,
      to: null,
      error: 'Número de teléfono del asegurado inválido o vacío para WhatsApp.',
    };
  }

  const urlSuffix = extractCheckoutUrlSuffix(checkoutUrl);
  if (!urlSuffix) {
    return {
      sent: false,
      to,
      error: 'El enlace generado no contiene sufijo válido para enviar por WhatsApp.',
    };
  }

  const configuredTemplate = String(process.env.WHATSAPP_TEMPLATE_CUOTA_PENDIENTE || '').trim();
  if (!configuredTemplate && process.env.NODE_ENV === 'production') {
    return {
      sent: false,
      to,
      error: 'Variable WHATSAPP_TEMPLATE_CUOTA_PENDIENTE no configurada para producción.',
    };
  }
  const templateName = configuredTemplate || 'poliza_cuota_pendiente_qa';

  return postMetaWhatsappTemplate({
    to,
    templateName,
    languageCode: 'es',
    httpClient,
    components: [
      {
        type: 'body',
        parameters: [
          { type: 'text', text: String(insuredName || 'Cliente').trim() || 'Cliente' },
          { type: 'text', text: String(cnpoliza || 'N/A').trim() || 'N/A' },
          { type: 'text', text: formatUsdForWhatsapp(amountUsd) },
          { type: 'text', text: formatDateDMY(dueDate) },
        ],
      },
      {
        type: 'button',
        sub_type: 'url',
        index: '0',
        parameters: [{ type: 'text', text: urlSuffix }],
      },
    ],
  });
}

/** Envía plantilla Meta `pago_recibido_poliza_qa` con cuadro de póliza e ingreso a caja. */
async function sendPagoRecibidoWhatsapp({
  toPhone,
  insuredName,
  cnrecibo,
  cnpoliza,
  amountUsd,
  paidDate,
  urlpoliza,
  urlIngresoCaja,
  httpClient = axios,
} = {}) {
  const to = normalizeWhatsappPhone(toPhone);
  if (!to) {
    return {
      sent: false,
      to: null,
      error: 'Número de teléfono del asegurado inválido o vacío para WhatsApp.',
    };
  }

  const polizaSuffix = extractPolizaPdfSuffix(urlpoliza);
  const ingresoSuffix = extractIngresoCajaSuffix(urlIngresoCaja);
  if (!polizaSuffix || !ingresoSuffix) {
    return {
      sent: false,
      to,
      error: 'Faltan los sufijos de cuadro de póliza o ingreso de caja para enviar por WhatsApp.',
    };
  }

  const configuredTemplate = String(process.env.WHATSAPP_TEMPLATE_PAGO_RECIBIDO || '').trim();
  if (!configuredTemplate && process.env.NODE_ENV === 'production') {
    return {
      sent: false,
      to,
      error: 'Variable WHATSAPP_TEMPLATE_PAGO_RECIBIDO no configurada para producción.',
    };
  }
  const templateName = configuredTemplate || 'pago_recibido_poliza_qa';

  return postMetaWhatsappTemplate({
    to,
    templateName,
    languageCode: 'es',
    httpClient,
    components: [
      {
        type: 'body',
        parameters: [
          { type: 'text', text: String(insuredName || 'Cliente').trim() || 'Cliente' },
          { type: 'text', text: String(cnrecibo || 'N/A').trim() || 'N/A' },
          { type: 'text', text: String(cnpoliza || 'N/A').trim() || 'N/A' },
          { type: 'text', text: formatUsdForWhatsapp(amountUsd) },
          { type: 'text', text: formatDateDMY(paidDate) },
        ],
      },
      {
        type: 'button',
        sub_type: 'url',
        index: '0',
        parameters: [{ type: 'text', text: polizaSuffix }],
      },
      {
        type: 'button',
        sub_type: 'url',
        index: '1',
        parameters: [{ type: 'text', text: ingresoSuffix }],
      },
    ],
  });
}

const sendPaymentLinkWhatsapp = sendCuotaPendienteWhatsapp;

module.exports = {
  getNexusApiKey,
  getNexusSsoApiKey,
  getNexusBaseUrls,
  allowsEmitPendingServer,
  computeFirstInstallmentCheckout,
  resolveCheckoutFlowContext,
  buildCheckoutLinkRequest,
  buildSsoDelegateRequest,
  createNexusPaymentSession,
  resolveAllowedPayersIfRestricted,
  buildAllowedPayersFromState,
  rewriteRedirectUrlIfLocal,
  normalizeWhatsappPhone,
  resolveInsuredPhoneFromState,
  resolveInsuredNameFromState,
  resolveEmissionDueDate,
  formatUsdForWhatsapp,
  formatDateDMY,
  extractCheckoutUrlSuffix,
  extractPolizaPdfSuffix,
  extractIngresoCajaSuffix,
  resolveDeferredNotifyUrl,
  extractNexusTokenFromCheckoutUrl,
  resolveRaymundoWhatsappUrl,
  resolveRaymundoWebhookUrl,
  sendCuotaPendienteWhatsapp,
  sendPagoRecibidoWhatsapp,
  sendPaymentLinkWhatsapp,
};
