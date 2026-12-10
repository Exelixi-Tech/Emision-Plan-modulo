/**
 * Pide al OCR URLs firmadas (HMAC con vencimiento) para abrir documentos desde el navegador.
 * Solo el OCR conoce FILES_SIGNING_KEY; aquí solo se usa la clave interna (EXPEDIENTE_INTERNAL_KEY).
 * Nunca lanza: si el OCR no responde devuelve {} y el cliente conserva la URL actual.
 */
const axios = require('axios');

/** '/files/a%20b/c.pdf' | '/ocr/files/...' | 'https://h/ocr/files/...?x' → 'a b/c.pdf' (o null). */
function refFromUrl(url) {
  if (typeof url !== 'string') return null;
  let p = url.trim();
  if (!p) return null;
  try {
    if (/^https?:\/\//i.test(p)) p = new URL(p).pathname;
  } catch {
    return null;
  }
  p = p.split(/[?#]/)[0];
  const at = p.indexOf('/files/');
  if (at < 0) return null;
  try {
    const ref = decodeURIComponent(p.slice(at + '/files/'.length));
    return ref && !ref.includes('\0') ? ref : null;
  } catch {
    return null;
  }
}

/**
 * @param {string[]} urls URLs canónicas (sin firma) tal como vienen del snapshot.
 * @returns {Promise<Record<string, string>>} mapa url original → url firmada (solo las que se firmaron).
 */
async function firmarUrls(urls) {
  const key = process.env.EXPEDIENTE_INTERNAL_KEY || '';
  if (!key) return {};
  const byRef = new Map();
  for (const u of urls) {
    const ref = refFromUrl(u);
    if (!ref) continue;
    if (!byRef.has(ref)) byRef.set(ref, []);
    byRef.get(ref).push(u);
  }
  if (byRef.size === 0) return {};
  const base = String(process.env.OCR_API_URL || 'http://127.0.0.1:4001').replace(/\/$/, '');
  const body = { refs: [...byRef.keys()] };
  const ttl = Number(process.env.OCR_FIRMA_TTL_MIN);
  if (Number.isFinite(ttl) && ttl > 0) body.ttlMin = ttl;
  try {
    const res = await axios.post(`${base}/api/internal/expedientes/firmar`, body, {
      headers: { 'Content-Type': 'application/json', 'x-expediente-key': key },
      timeout: 8000,
      validateStatus: () => true,
    });
    if (res.status !== 200 || !res.data?.ok || !Array.isArray(res.data.items)) {
      console.warn('[ocr-firmas] OCR respondió', res.status, res.data?.code || '');
      return {};
    }
    const out = {};
    for (const it of res.data.items) {
      if (!it || typeof it.url !== 'string' || !it.url) continue;
      for (const orig of byRef.get(it.ref) || []) out[orig] = it.url;
    }
    return out;
  } catch (err) {
    console.warn('[ocr-firmas] no se pudo firmar:', err.message || err);
    return {};
  }
}

module.exports = { refFromUrl, firmarUrls };
