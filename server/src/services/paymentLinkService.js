/**
 * Servicio para emitir pólizas pendientes y generar enlaces de pago diferido
 * vía Nexus `POST /api/auth/sso-delegate` (target: "pagos").
 */
const axios = require('axios');
const { fetchProductConfig } = require('./nexusProductConfig');

const CUOTAS_GENERAL = { A: 1, S: 2, T: 4, C: 3, M: 12, E: 1, D: 1, B: 1 };
const CUOTAS_PERSONAS = { A: 1, S: 2, T: 4, M: 12 };

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

function getNexusSsoApiKey() {
  return String(
    process.env.NEXUS_SSO_API_KEY
    || process.env.NEXUS_API_KEY
    || process.env.NEXUS_SERVICE_API_KEY
    || '',
  ).trim();
}

function getNexusSsoBaseUrls() {
  const primary = String(
    process.env.NEXUS_SSO_URL
    || process.env.NEXUS_API_URL
    || 'http://127.0.0.1:3092',
  ).trim().replace(/\/$/, '');
  const bases = [primary];
  if (!primary.includes('127.0.0.1') && !primary.includes('localhost')) {
    bases.push('http://127.0.0.1:3092');
  }
  return bases;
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

/**
 * Construye el request para `POST /api/auth/sso-delegate` de Nexus.
 * Nota: Nexus valida `rules.methods` estrictamente (solo 'mobile' | 'otp' | 'domiciliacion')
 * y rechaza 'domiciliacion' cuando `rules.fraccionado === true`.
 */
function buildSsoDelegateRequest({ state, meta = {}, policy, checkoutInfo, allowedPayers = null }) {
  const m = meta && typeof meta === 'object' ? meta : {};
  const cproductor = String(m.cproductor || process.env.LAMUNDIAL_PRODUCTOR || '80080').trim();
  const canal = String(m.canal || m.ccanalalt_in || m.ccanalalt || m.citem || '1').trim();
  const cnpoliza = String(policy?.cnpoliza || policy?.number || '').trim();
  const cnrecibo = String(policy?.cnrecibo || '').trim();
  const idOperacion = `${cnpoliza}:${cnrecibo || policy?.internalPolicyId || '1'}`;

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
    target: 'pagos',
    cproductor,
    canal,
    metadata: {
      cproductor,
      canal,
      ...canalContext,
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
        },
      },
      payer: pickPayerFromState(state),
      payload: {
        idOperacion,
        deferredPolicyCheckout: true,
        cnpoliza,
        numeroPoliza: cnpoliza,
        cnrecibo,
        internalPolicyId: policy?.internalPolicyId || '',
        urlpoliza: policy?.urlpoliza || '',
        url_conductor_habitual: policy?.url_conductor_habitual || '',
        url_club_arys: policy?.url_club_arys || '',
        frecuencia: checkoutInfo.ifrecuencia,
        ifrecuencia: checkoutInfo.ifrecuencia,
        fraccionado: checkoutInfo.fraccionado,
        ncuota: checkoutInfo.cuotas,
        requireFirstPayment: checkoutInfo.fraccionado,
        requireDomiciliacion: checkoutInfo.fraccionado,
        exelixiCatalog: Boolean(policy?.metadata?.exelixiCatalog),
        ...(Array.isArray(allowedPayers) && allowedPayers.length > 0 ? { allowedPayers } : {}),
      },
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
    parsed.protocol = baseParsed.protocol;
    parsed.host = baseParsed.host;
    return parsed.toString();
  } catch {
    return redirectUrl;
  }
}

async function createNexusPaymentSession(ssoBody, { publicOriginHint } = {}) {
  const apiKey = getNexusSsoApiKey();
  if (!apiKey) {
    const err = new Error('NEXUS_API_KEY no configurada en emision-api para generar enlaces de pago.');
    err.code = 'NEXUS_API_KEY_MISSING';
    err.httpStatus = 503;
    throw err;
  }

  let lastErr = null;
  for (const base of getNexusSsoBaseUrls()) {
    const url = `${base}/api/auth/sso-delegate`;
    try {
      const res = await axios.post(url, ssoBody, {
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
        },
        timeout: 20_000,
        validateStatus: () => true,
      });

      if (res.status >= 200 && res.status < 300 && res.data?.redirect_url) {
        return {
          redirect_url: rewriteRedirectUrlIfLocal(res.data.redirect_url, publicOriginHint),
          empresa: res.data.empresa,
          modulo: res.data.modulo,
        };
      }

      const msg = res.data?.message || `Nexus HTTP ${res.status}`;
      lastErr = new Error(msg);
      lastErr.httpStatus = res.status >= 400 && res.status < 500 ? res.status : 502;
      lastErr.code = res.data?.code || 'NEXUS_SSO_DELEGATE_ERROR';
      // 4xx es error de validación/permiso, no reintentar en fallback local
      if (res.status >= 400 && res.status < 500) break;
    } catch (err) {
      lastErr = err;
    }
  }

  const out = lastErr instanceof Error ? lastErr : new Error('No se pudo conectar con Nexus sso-delegate.');
  if (!out.httpStatus) out.httpStatus = 502;
  if (!out.code) out.code = 'NEXUS_SSO_DELEGATE_ERROR';
  throw out;
}

module.exports = {
  getNexusSsoApiKey,
  allowsEmitPendingServer,
  computeFirstInstallmentCheckout,
  buildSsoDelegateRequest,
  createNexusPaymentSession,
  resolveAllowedPayersIfRestricted,
  buildAllowedPayersFromState,
  rewriteRedirectUrlIfLocal,
};
