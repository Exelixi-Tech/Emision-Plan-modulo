/**
 * Catálogo de productos del MarketPlace (maproductos) vía nest-api, solo lectura.
 * Es la misma fuente de GET /api/portal/products de Nexus (nest-valrep.client.ts):
 *   POST {nest-api}/api/v1/valrep/productos/marketplace  (maproductos enriquecido)
 *   POST {nest-api}/api/v1/valrep/productos              (respaldo, SP spBuscaProductosEntidad)
 * Usa la misma URL y el mismo bearer que fetchPlanesV2; no necesita variables nuevas.
 */
const axios = require('axios');
const { getValrepBaseUrl, getValrepAuthHeaders, buildPlanesV2Body } = require('./planesClient');

const TIMEOUT = Number(process.env.PRODUCTOS_CATALOGO_TIMEOUT_MS) || 20000;

/** Canal del token (centidad/citem/cproductor/cgestor) en el formato del DTO de productos. */
function buildProductosBody(meta = {}) {
  const base = buildPlanesV2Body(meta);
  const body = { centidad: base.centidad, citem: base.citem, cproductor: base.cproductor };
  const cgestor = meta.cgestor != null ? String(meta.cgestor).trim() : '';
  if (cgestor) body.cgestor = cgestor;
  const cgestorIn = meta.cgestor_in != null ? String(meta.cgestor_in).trim() : '';
  if (cgestorIn) body.cgestor_in = cgestorIn;
  return body;
}

async function post(path, body) {
  const baseUrl = getValrepBaseUrl();
  const headers = await getValrepAuthHeaders(baseUrl);
  const { data, status } = await axios.post(`${baseUrl}/api/v1/valrep/${path}`, body, {
    headers,
    timeout: TIMEOUT,
    validateStatus: () => true,
  });
  if (status >= 400 || data?.status === false) {
    throw new Error(data?.message || data?.mensaje || `valrep/${path} HTTP ${status}`);
  }
  const d = data?.data ?? data;
  const rows = Array.isArray(d) ? d : (Array.isArray(d?.productos) ? d.productos : []);
  return rows;
}

/**
 * @param {Record<string, unknown>} meta metadata del token (canal)
 * @returns {Promise<Record<string, unknown>[]>} filas de maproductos; lanza si ninguna fuente responde
 */
async function fetchCatalogoProductos(meta = {}) {
  const body = buildProductosBody(meta);
  try {
    const rows = await post('productos/marketplace', body);
    if (rows.length > 0) return rows;
  } catch (err) {
    console.error('[productos-scoring] marketplace:', err?.message || err);
  }
  return post('productos', body);
}

module.exports = { fetchCatalogoProductos, buildProductosBody };
