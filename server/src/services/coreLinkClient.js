/**
 * Enlace de pago diferido a través del Core (server-api-sys, POST /api/v1/payment-links).
 *
 * Con CORE_PAYMENT_LINKS=on, Emisión sigue emitiendo la póliza pendiente (no cambia nada de ahí) pero ya no genera
 * el enlace ni avisa por WhatsApp/correo: lo hace el Core, que lee el monto del recibo en Sis2000, pide el enlace a
 * Nexus/Pagos, avisa al asegurado y recibe el callback de pago (una sola vez, con cerrojo).
 *
 * Apagado por omisión. Variables:
 *   CORE_PAYMENT_LINKS=on
 *   CORE_PAYMENT_LINKS_API_KEY   key del Core con scope `payment-links:write` (NEST_API_KEY normalmente no lo tiene)
 *   CORE_PAYMENT_LINKS_URL       base con /api/v1 (por omisión `${NEST_API_URL}/api/v1`)
 *
 * Solo aplica a pólizas de Sis2000 con recibo (cnrecibo); el flujo `exelixi` (catálogo propio) sigue por Nexus.
 */

const TIMEOUT_MS = 25_000;

/** Campos de canal que el Core reenvía tal cual a Pagos (misma lista que CAMPOS_CANAL del Core). */
const CAMPOS_CANAL = [
  'centidad', 'citem', 'cproducto', 'cramo', 'cgestor', 'cgestor_in', 'cusuario',
  'ccanalalt', 'ccanalalt_in', 'cscanalalt', 'cscanalalt_in', 'origen', 'crol', 'cproductor', 'canal',
];
const CAMPOS_POLIZA = ['internalPolicyId', 'url_conductor_habitual', 'url_club_arys', 'url_anexos'];

function configuracion(env = process.env) {
  const activo = String(env.CORE_PAYMENT_LINKS ?? '').trim().toLowerCase() === 'on';
  const apiKey = String(env.CORE_PAYMENT_LINKS_API_KEY || '').trim();
  const explicita = String(env.CORE_PAYMENT_LINKS_URL || '').trim().replace(/\/+$/, '');
  const nest = String(env.NEST_API_URL || '').trim().replace(/\/+$/, '');
  const baseUrl = explicita || (nest ? `${nest}/api/v1` : '');
  return { habilitado: activo && !!apiKey && !!baseUrl, baseUrl, apiKey };
}

/** ¿Este enlace lo debe pedir el Core? Solo pólizas de Sis2000 con recibo, y con el interruptor encendido. */
function usarCore(flow, policy, env = process.env) {
  if (!configuracion(env).habilitado) return false;
  if (String(flow || '').toLowerCase() === 'exelixi') return false;
  if (policy?.metadata?.exelixiCatalog) return false;
  return Boolean(String(policy?.cnpoliza || '').trim() && String(policy?.cnrecibo || '').trim());
}

function pick(obj, keys) {
  const out = {};
  for (const k of keys) {
    const v = obj?.[k];
    if (v == null) continue;
    if (typeof v === 'string' && v.trim() === '') continue;
    if (Array.isArray(v) && v.length === 0) continue;
    out[k] = v;
  }
  return out;
}

/**
 * Convierte el request que Emisión armaba para Nexus (`buildCheckoutLinkRequest`) en el cuerpo del Core, para no
 * duplicar la lógica de payer, canal y pagadores permitidos.
 */
function cuerpoParaCore({ checkoutBody, flow, policy, sessionId, planName, insuredName, publicOriginHint }) {
  const p = checkoutBody?.payload || {};
  const frecuencia = String(p.ifrecuencia || p.frecuencia || '').trim().toUpperCase().charAt(0);
  return {
    empresaId: checkoutBody.empresaId,
    ramo: String(flow || 'rcv'),
    originModule: 'emision-plan',
    cnpoliza: String(policy.cnpoliza).trim(),
    cnrecibo: String(policy.cnrecibo).trim(),
    ...(sessionId ? { sessionId: String(sessionId) } : {}),
    ...(frecuencia ? { frecuencia } : {}),
    ...(Number(checkoutBody.moduloGroupId) > 0 ? { moduloGroupId: Number(checkoutBody.moduloGroupId) } : {}),
    ...(planName ? { planName: String(planName) } : {}),
    ...(policy.urlpoliza ? { urlpoliza: String(policy.urlpoliza) } : {}),
    contact: {
      ...(insuredName ? { insuredName: String(insuredName) } : {}),
      ...(p.whatsappPhone ? { whatsappPhone: String(p.whatsappPhone) } : {}),
      ...(p.customerEmail ? { email: String(p.customerEmail) } : {}),
    },
    ...(checkoutBody.payer && Object.keys(checkoutBody.payer).length ? { payer: checkoutBody.payer } : {}),
    ...(Array.isArray(p.allowedPayers) && p.allowedPayers.length ? { allowedPayers: p.allowedPayers } : {}),
    meta: { ...pick(p, CAMPOS_CANAL), ...pick(p, CAMPOS_POLIZA) },
    ...(publicOriginHint ? { publicOriginHint } : {}),
  };
}

/**
 * Pide el enlace al Core. Lanza Error (con `.code` y `.httpStatus`) si no hay enlace utilizable.
 * @returns {Promise<{deferredLinkId:string, paymentUrl:string, whatsapp:object|null, email:object|null}>}
 */
async function crearEnlaceCore(args, { env = process.env, fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
  const cfg = configuracion(env);
  if (!cfg.habilitado) {
    const e = new Error('Enlace de pago del Core apagado.');
    e.code = 'CORE_PAYMENT_LINKS_OFF';
    throw e;
  }
  const res = await fetchImpl(`${cfg.baseUrl}/payment-links`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', apikey: cfg.apiKey },
    body: JSON.stringify(cuerpoParaCore(args)),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const texto = await res.text();
  let json = null;
  try {
    json = JSON.parse(texto);
  } catch {
    json = null;
  }
  const c = json && typeof json === 'object' && json.data && typeof json.data === 'object' ? json.data : json || {};
  if (!res.ok) {
    const e = new Error(String(c.message?.message || c.message || c.code || texto.slice(0, 200) || `HTTP ${res.status}`).slice(0, 300));
    e.code = typeof c.code === 'string' ? c.code : 'CORE_PAYMENT_LINK_ERROR';
    e.httpStatus = res.status === 409 ? 409 : 502;
    throw e;
  }
  if (!c.paymentUrl) {
    const e = new Error(String(c.paymentLinkError || 'El Core no devolvió el enlace de pago.').slice(0, 300));
    e.code = 'CORE_PAYMENT_LINK_NO_URL';
    throw e;
  }
  return {
    deferredLinkId: c.deferredLinkId || '',
    paymentUrl: c.paymentUrl,
    whatsapp: c.whatsapp || null,
    email: c.email || null,
  };
}

module.exports = { configuracion, usarCore, cuerpoParaCore, crearEnlaceCore };
