/**
 * Bootstrap token mesa técnica / parametrizador (iframe SysIP).
 * No exige nexus_token: el iframe a menudo trae un JWT viejo o de otro scope.
 */
const express = require('express');
const { fetchPanelToken } = require('../services/nexusRevisionToken');

const { verifyNexusJwtStrict } = require('../middleware/nexusAuth');
const { firmarUrls } = require('../services/ocrFirmas');

const router = express.Router();

/**
 * Mesa técnica: URLs firmadas del OCR para los documentos del expediente.
 * Exige un JWT de Nexus vigente (sin bypass de loopback: el proxy hace que todo llegue como 127.0.0.1).
 * Body: { urls: string[] } -> { success, urls: { [urlOriginal]: urlFirmada } }. Sin firma -> {} (el front usa la actual).
 */
router.post('/firmar-archivos', async (req, res) => {
  const auth = String(req.headers.authorization || req.headers['x-nexus-token'] || '');
  const token = auth.replace(/^Bearer /i, '').trim() || String(req.headers['x-revision-token'] || '').trim();
  const payload = token ? verifyNexusJwtStrict(token) : null;
  if (!payload) {
    return res.status(401).json({ success: false, code: 'NEXUS_TOKEN_INVALID' });
  }
  // Solo tokens de mesa/parametrizador: un tenant_access de cliente final no puede pedir firmas.
  if (payload.scope !== 'revision-panel' && payload.scope !== 'config-panel') {
    return res.status(403).json({ success: false, code: 'NEXUS_SCOPE_INVALIDO' });
  }
  const urls = Array.isArray(req.body?.urls)
    ? req.body.urls.filter((u) => typeof u === 'string').slice(0, 100)
    : [];
  if (urls.length === 0) return res.status(400).json({ success: false, code: 'URLS_INVALIDAS' });
  res.set('Cache-Control', 'no-store');
  return res.json({ success: true, urls: await firmarUrls(urls) });
});

router.get('/panel-token', async (req, res) => {
  try {
    const panelRaw = String(req.query.panel || 'revision').toLowerCase();
    const panel =
      panelRaw === 'config' || panelRaw === 'preguntas' ? panelRaw : 'revision';
    const data = await fetchPanelToken({
      empresaId: Number(req.query.empresaId) || 1,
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
