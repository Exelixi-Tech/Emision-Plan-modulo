/**
 * Cliente Nexus — solicitudes funerario (revisión técnica).
 */

function nexusBases() {
  const primary = (process.env.NEXUS_API_URL || 'http://127.0.0.1:3092').replace(/\/$/, '');
  const bases = [primary];
  if (!primary.includes('127.0.0.1') && !primary.includes('localhost')) {
    bases.push('http://127.0.0.1:3092');
  }
  return bases;
}

function getApiKey() {
  return (
    process.env.NEXUS_API_KEY ||
    process.env.NEXUS_SERVICE_API_KEY ||
    ''
  );
}

/**
 * @param {object} payload
 * @returns {Promise<object>}
 */
async function createFuneralSubmission(payload) {
  const apiKey = getApiKey();
  if (!apiKey) {
    const err = new Error('NEXUS_API_KEY no configurada en emision-api');
    err.code = 'NEXUS_API_KEY_MISSING';
    throw err;
  }

  let lastErr = '';
  for (const base of nexusBases()) {
    const url = `${base}/api/funeral-submissions`;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 60000);
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'x-api-key': apiKey,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      clearTimeout(timer);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        lastErr = body?.message || `HTTP ${res.status}`;
        continue;
      }
      return body.data;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }

  const err = new Error(`No se pudo registrar solicitud en Nexus: ${lastErr}`);
  err.code = 'NEXUS_SUBMISSION_ERROR';
  throw err;
}

/**
 * Registra póliza emitida en la solicitud funerario (estado paid + snapshot.emission).
 * @param {string} submissionId
 * @param {object} emission
 * @returns {Promise<object|null>}
 */
async function postEmission(path, payload) {
  const apiKey = getApiKey();
  if (!apiKey) {
    console.warn('[nexusFuneralSubmission] NEXUS_API_KEY ausente: no se guarda URL de póliza');
    return null;
  }

  let lastErr = '';
  for (const base of nexusBases()) {
    const url = `${base}/api/funeral-submissions/${path}`;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 60000);
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'x-api-key': apiKey,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      clearTimeout(timer);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        lastErr = body?.message || `HTTP ${res.status}`;
        continue;
      }
      return body.data ?? null;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }
  console.warn(`[nexusFuneralSubmission] ${path}: ${lastErr}`);
  return null;
}

function emissionPayload(emission) {
  return {
    cnpoliza: emission.cnpoliza,
    cnrecibo: emission.cnrecibo,
    urlpoliza: emission.urlpoliza,
    url_ingreso_caja: emission.url_ingreso_caja,
    url_conductor_habitual: emission.url_conductor_habitual,
    url_club_arys: emission.url_club_arys,
    ...(emission.url_anexos?.length ? { url_anexos: emission.url_anexos } : {}),
    emittedAt: emission.emittedAt,
    quote: emission.quote,
  };
}

async function recordFuneralEmission(submissionId, emission) {
  if (!submissionId) return null;
  return postEmission(`${encodeURIComponent(submissionId)}/emission`, emissionPayload(emission));
}

async function recordFuneralEmissionBySid(paymentSid, emission) {
  if (!paymentSid) return null;
  return postEmission('emission-by-sid', {
    paymentSid,
    ...emissionPayload(emission),
  });
}

/**
 * Registra la póliza en cualquier empresa: busca por UUID, SID de pago o SID OCR.
 * @param {{ submissionId?: string, paymentSid?: string, sessionId?: string }} refs
 * @param {object} emission
 * @returns {Promise<object|null>}
 */
async function recordFuneralEmissionFlexible(refs, emission) {
  const submissionId = String(refs?.submissionId ?? '').trim();
  const paymentSid = String(refs?.paymentSid ?? '').trim();
  const sessionId = String(refs?.sessionId ?? '').trim();
  if (!submissionId && !paymentSid && !sessionId) return null;

  const payload = {
    id: submissionId || undefined,
    paymentSid: paymentSid || undefined,
    sessionId: sessionId || undefined,
    originSessionId: sessionId || undefined,
    ...emissionPayload(emission),
  };

  const unified = await postEmission('record-emission', payload);
  if (unified) return unified;

  if (submissionId) {
    const byId = await recordFuneralEmission(submissionId, emission);
    if (byId) return byId;
  }
  if (paymentSid) {
    const bySid = await recordFuneralEmissionBySid(paymentSid, emission);
    if (bySid) return bySid;
  }
  if (sessionId && sessionId !== paymentSid) {
    const byOrigin = await recordFuneralEmissionBySid(sessionId, emission);
    if (byOrigin) return byOrigin;
  }
  return null;
}

module.exports = {
  createFuneralSubmission,
  recordFuneralEmission,
  recordFuneralEmissionBySid,
  recordFuneralEmissionFlexible,
};
