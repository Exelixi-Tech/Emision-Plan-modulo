/**
 * Guarda de GET /api/revision/panel-token.
 *
 * La ruta entrega un JWT de Nexus (revision-panel / config-panel) minteado con la
 * API key de servicio. Históricamente NO exige nexus_token porque el iframe de
 * SysIP trae a menudo un token viejo; por eso el endurecimiento es en capas y
 * el modo estricto es opt-in (no rompe la mesa técnica al desplegar):
 *
 *  1. producto/modulo limitados a una lista (por defecto funerario/emision).
 *  2. empresaId limitado a PANEL_TOKEN_EMPRESAS (lista); sin definir = sin límite.
 *  3. Límite de peticiones por IP (ventana de 1 min).
 *  4. PANEL_TOKEN_REQUIRE_NEXUS=true: exige un nexus_token con firma válida
 *     (se ignora la expiración, igual que nexusAuth) y el empresaId sale del
 *     token, no del query.
 */
const jwt = require('jsonwebtoken');

function csv(value) {
  return String(value || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function verifySecrets(env) {
  return [
    ...new Set(
      [env.TENANT_TOKEN_SECRET, env.NEXUS_JWT_SECRET, env.JWT_SECRET]
        .map((s) => (typeof s === 'string' ? s.trim() : ''))
        .filter(Boolean),
    ),
  ];
}

function extractToken(headers = {}, query = {}) {
  const auth = headers.authorization || headers['x-nexus-token'];
  if (auth && typeof auth === 'string') return auth.replace(/^Bearer\s+/i, '').trim();
  if (query.nexus_token) return String(query.nexus_token);
  return null;
}

function verifyIgnoringExpiry(token, secrets) {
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

/**
 * @returns {{ ok: true, empresaId: number, producto: string, modulo: string }
 *   | { ok: false, status: number, code: string, message: string }}
 */
function evaluatePanelTokenRequest({ query = {}, headers = {}, env = process.env } = {}) {
  const producto = String(query.producto || 'funerario').toLowerCase();
  const modulo = String(query.modulo || 'emision').toLowerCase();
  const productosOk = csv(env.PANEL_TOKEN_PRODUCTOS || 'funerario');
  const modulosOk = csv(env.PANEL_TOKEN_MODULOS || 'emision');
  if (!productosOk.includes(producto) || !modulosOk.includes(modulo)) {
    return { ok: false, status: 403, code: 'PANEL_TOKEN_SCOPE_DENIED', message: 'Producto o módulo no permitido.' };
  }

  let empresaId = Number(query.empresaId) > 0 ? Number(query.empresaId) : 1;

  if (String(env.PANEL_TOKEN_REQUIRE_NEXUS || '').toLowerCase() === 'true') {
    const token = extractToken(headers, query);
    if (!token) {
      return { ok: false, status: 401, code: 'NEXUS_TOKEN_MISSING', message: 'Token de acceso requerido.' };
    }
    const secrets = verifySecrets(env);
    if (secrets.length === 0) {
      return { ok: false, status: 500, code: 'NEXUS_AUTH_MISCONFIGURED', message: 'Secretos de verificación no configurados.' };
    }
    let payload;
    try {
      payload = verifyIgnoringExpiry(token, secrets);
    } catch {
      return { ok: false, status: 401, code: 'NEXUS_TOKEN_INVALID', message: 'Token inválido.' };
    }
    const fromToken = Number(payload?.empresaId);
    if (!(fromToken > 0)) {
      return { ok: false, status: 401, code: 'NEXUS_TOKEN_INCOMPLETE', message: 'El token no contiene empresaId.' };
    }
    // El query nunca puede pedir otra empresa distinta a la del token.
    if (query.empresaId != null && Number(query.empresaId) > 0 && Number(query.empresaId) !== fromToken) {
      return { ok: false, status: 403, code: 'PANEL_TOKEN_EMPRESA_MISMATCH', message: 'empresaId no coincide con el token.' };
    }
    empresaId = fromToken;
  }

  const empresasOk = csv(env.PANEL_TOKEN_EMPRESAS).map(Number);
  if (empresasOk.length > 0 && !empresasOk.includes(empresaId)) {
    return { ok: false, status: 403, code: 'PANEL_TOKEN_EMPRESA_DENIED', message: 'Empresa no permitida.' };
  }

  return { ok: true, empresaId, producto, modulo };
}

/** Límite simple por clave en memoria (ventana fija). */
function createRateLimiter({ max = 20, windowMs = 60_000, now = () => Date.now() } = {}) {
  const hits = new Map();
  return function allow(key) {
    const t = now();
    const cur = hits.get(key);
    if (!cur || t - cur.start >= windowMs) {
      hits.set(key, { start: t, count: 1 });
      if (hits.size > 5000) {
        for (const [k, v] of hits) if (t - v.start >= windowMs) hits.delete(k);
      }
      return true;
    }
    cur.count += 1;
    return cur.count <= max;
  };
}

module.exports = { evaluatePanelTokenRequest, createRateLimiter, extractToken };
