/**
 * Sesión de panel (mesa técnica / parametrizador) para GET /api/revision/panel-token.
 *
 * Esa ruta acuña un JWT config-panel / revision-panel con la API key de servicio: no puede ser pública.
 * Exige un token de panel firmado por Nexus (el `?token=` que trae el iframe de SysIP), aunque esté vencido
 * — el caso de uso es justamente renovarlo —, y la empresa sale de ese token.
 *
 * Sin los bypass de nexusAuth (WHITELISTED_ORIGINS, localhost, NEXUS_AUTH_ENABLED=false): aquí siempre se verifica.
 * Un tenant_access (token del asegurado en el flujo de emisión) NO sirve: no puede convertirse en token de mesa.
 *
 * Token: Authorization: Bearer | x-config-token | x-nexus-token | ?token=
 * Secretos: TENANT_TOKEN_SECRET, NEXUS_JWT_SECRET, JWT_SECRET y, para iframes con un token firmado con un
 *           JWT_SECRET anterior, PANEL_TOKEN_LEGACY_SECRETS (lista separada por comas).
 * REVISION_PANEL_TOKEN_PUBLIC=true reabre el comportamiento anterior (INSEGURO; solo como salida temporal).
 */
const jwt = require('jsonwebtoken');

const PANEL_SCOPES = new Set(['config-panel', 'revision-panel']);

function verifySecrets() {
  return [
    ...new Set(
      [
        process.env.TENANT_TOKEN_SECRET,
        process.env.NEXUS_JWT_SECRET,
        process.env.JWT_SECRET,
        ...String(process.env.PANEL_TOKEN_LEGACY_SECRETS || '').split(','),
      ]
        .map((s) => (typeof s === 'string' ? s.trim() : ''))
        .filter(Boolean),
    ),
  ];
}

function extractToken(req) {
  const raw =
    req.headers.authorization ||
    req.headers['x-config-token'] ||
    req.headers['x-nexus-token'] ||
    (req.query && req.query.token);
  if (!raw || typeof raw !== 'string') return null;
  return raw.replace(/^Bearer\s+/i, '').trim() || null;
}

function requirePanelSession(req, res, next) {
  if (process.env.REVISION_PANEL_TOKEN_PUBLIC === 'true') {
    console.warn('[revision] panel-token en modo público (REVISION_PANEL_TOKEN_PUBLIC=true): INSEGURO');
    return next();
  }
  const secrets = verifySecrets();
  if (secrets.length === 0) {
    return res.status(500).json({
      success: false,
      code: 'NEXUS_AUTH_MISCONFIGURED',
      message: 'TENANT_TOKEN_SECRET / JWT_SECRET no están configurados en el backend.',
    });
  }
  const token = extractToken(req);
  if (!token) {
    return res.status(401).json({
      success: false,
      code: 'PANEL_SESSION_REQUIRED',
      message: 'Se requiere el token del panel (Authorization: Bearer <token>).',
    });
  }
  let payload = null;
  for (const secret of secrets) {
    try {
      payload = jwt.verify(token, secret, { algorithms: ['HS256'], ignoreExpiration: true });
      break;
    } catch { /* probar el siguiente secreto */ }
  }
  if (!payload || typeof payload !== 'object') {
    return res.status(401).json({
      success: false,
      code: 'PANEL_SESSION_INVALID',
      message: 'Token del panel inválido.',
    });
  }
  if (!PANEL_SCOPES.has(payload.scope)) {
    return res.status(403).json({
      success: false,
      code: 'PANEL_SESSION_FORBIDDEN',
      message: 'Solo un token de mesa técnica / parametrizador puede renovarse.',
    });
  }
  req.panelSession = {
    // Misma convención que nexusAuth para los tokens de panel.
    empresaId: Number(payload.empresaId) > 0 ? Number(payload.empresaId) : 1,
    scope: payload.scope,
  };
  return next();
}

module.exports = requirePanelSession;
