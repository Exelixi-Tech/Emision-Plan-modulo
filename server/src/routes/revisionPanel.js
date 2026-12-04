/**
 * Bootstrap token mesa técnica / parametrizador (iframe SysIP): cambia un token de panel (config-panel /
 * revision-panel, aunque esté vencido) por uno fresco. Exige ese token firmado (middleware panelSession) y acuña
 * solo para la empresa del token; `?empresaId=` se ignora.
 */
const express = require('express');
const { fetchPanelToken } = require('../services/nexusRevisionToken');
const requirePanelSession = require('../middleware/panelSession');

const router = express.Router();

router.get('/panel-token', requirePanelSession, async (req, res) => {
  try {
    const panelRaw = String(req.query.panel || 'revision').toLowerCase();
    const panel =
      panelRaw === 'config' || panelRaw === 'preguntas' ? panelRaw : 'revision';
    const data = await fetchPanelToken({
      // La empresa sale del token verificado; el query solo vale en el modo legado (REVISION_PANEL_TOKEN_PUBLIC).
      empresaId: req.panelSession
        ? req.panelSession.empresaId
        : Number(req.query.empresaId) || 1,
      producto: String(req.query.producto || 'funerario'),
      modulo: String(req.query.modulo || 'emision'),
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
