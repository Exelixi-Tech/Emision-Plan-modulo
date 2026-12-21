/**
 * Bootstrap token mesa técnica / parametrizador (iframe SysIP).
 * No exige nexus_token: el iframe a menudo trae un JWT viejo o de otro scope.
 */
const express = require('express');
const { fetchPanelToken } = require('../services/nexusRevisionToken');
const { evaluatePanelTokenRequest, createRateLimiter } = require('../lib/panelTokenGuard');

const allowRequest = createRateLimiter({ max: Number(process.env.PANEL_TOKEN_RATE_MAX) || 20 });

const router = express.Router();

router.get('/panel-token', async (req, res) => {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  if (!allowRequest(ip)) {
    return res.status(429).json({ success: false, code: 'PANEL_TOKEN_RATE_LIMITED', message: 'Demasiadas solicitudes.' });
  }
  const guard = evaluatePanelTokenRequest({ query: req.query, headers: req.headers });
  if (!guard.ok) {
    console.warn(`[revision/panel-token] denegado ${guard.code} ip=${ip}`);
    return res.status(guard.status).json({ success: false, code: guard.code, message: guard.message });
  }
  try {
    const panelRaw = String(req.query.panel || 'revision').toLowerCase();
    const panel =
      panelRaw === 'config' || panelRaw === 'preguntas' ? panelRaw : 'revision';
    const data = await fetchPanelToken({
      empresaId: guard.empresaId,
      producto: guard.producto,
      modulo: guard.modulo,
      panel,
    });
    res.json({ success: true, ...data });
  } catch (err) {
    const code = err?.code || 'NEXUS_PANEL_TOKEN_FAILED';
    const status = code === 'NEXUS_API_KEY_MISSING' ? 503 : 502;
    res.status(status).json({
      success: false,
      code,
      message: err?.message || 'No se pudo obtener token de panel',
    });
  }
});

module.exports = router;
