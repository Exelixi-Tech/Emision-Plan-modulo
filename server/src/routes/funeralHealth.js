/**
 * Cuestionario de salud funerario — preguntas por plan y persistencia en BD local.
 *
 *   GET  /api/funeral/health-questions?cplan=XXX  → preguntas según plan
 *   POST /api/funeral/health-answers              → guardar respuestas
 *   GET  /api/funeral/health-answers?sessionId=&cplan=  → recuperar (opcional)
 */
const express = require('express');
const { resolveQuestionsForPlan } = require('../config/funeralHealthQuestions');
const { upsertHealthAnswers, getHealthAnswers } = require('../services/healthDb');
const { isPersonasCplan } = require('../lib/funerarioPlan');

const router = express.Router();

function toClientQuestion(q) {
  if (!q || typeof q !== 'object') return q;
  return {
    id: q.id,
    type: q.type,
    label: q.label,
    description: q.description,
    required: q.required,
    showIf: q.showIf,
    options: q.options,
    blockIfFalse: q.blockIfFalse === true,
    blockReason: q.blockReason,
  };
}

function empresaIdFromRequest(req) {
  const header = req.headers.authorization || req.headers['x-nexus-token'] || '';
  const token = String(header).replace(/^Bearer\s+/i, '').trim();
  if (token && token.split('.').length >= 2) {
    try {
      const seg = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      const json = Buffer.from(seg, 'base64').toString('utf8');
      const payload = JSON.parse(json);
      const n = Number(payload?.empresaId);
      if (Number.isInteger(n) && n > 0) return n;
    } catch { /* ignore */ }
  }
  return (
    Number(req.empresa?.id) ||
    Number(req.query?.empresaId) ||
    Number(process.env.EMPRESA_ID) ||
    1
  );
}

function rejectNonFunerarioPlan(res, cplan) {
  return res.status(400).json({
    success: false,
    code: 'NOT_PERSONAS_PLAN',
    message: `El cplan "${cplan}" no corresponde a un plan de personas.`,
  });
}

router.get('/health-questions', async (req, res) => {
  const cplan = String(req.query.cplan || '').trim();
  if (!cplan) {
    return res.status(400).json({
      success: false,
      code: 'MISSING_PLAN',
      message: 'El parámetro cplan es obligatorio.',
    });
  }
  if (!isPersonasCplan(cplan, req.query.cproducto)) {
    return rejectNonFunerarioPlan(res, cplan);
  }
  // Flujos que no son de personas (RCV, patrimoniales, cotización RCV): el cuestionario sale solo si
  // el cproducto numérico está configurado en el panel. Sin cproducto no hay preguntas; "*" no aplica.
  const soloProducto = String(req.query.soloProducto || '') === '1';
  if (soloProducto && !/^\d+$/.test(String(req.query.cproducto || '').trim())) {
    return res.json({ success: true, cplan, questions: [], source: 'sin-cuestionario', count: 0 });
  }
  try {
    const empresaId = empresaIdFromRequest(req) || 1;
    const cramoRaw = Number(req.query.cramo);
    const cramo = Number.isFinite(cramoRaw) && cramoRaw > 0 ? cramoRaw : undefined;
    const metadata = {
      ...(req.nexusMetadata && typeof req.nexusMetadata === 'object' ? req.nexusMetadata : {}),
      ...(req.query.canal ? { canal: String(req.query.canal) } : {}),
      ...(req.query.cproductor ? { cproductor: req.query.cproductor } : {}),
    };
    const {
      questions,
      source,
      catalogCount,
      skippedIds,
      strippedShowIf,
      empresaId: resolvedEmpresaId,
      triedEmpresas,
      canal,
      resolvedCanal,
    } = await resolveQuestionsForPlan(cplan, {
      empresaId,
      metadata,
      cramo,
      cproducto: req.query.cproducto,
      soloProducto,
    });
    res.json({
      success: true,
      cplan,
      questions: questions.filter((q) => q && q.enabled !== false).map(toClientQuestion),
      source,
      count: questions.length,
      catalogCount,
      skippedIds,
      strippedShowIf,
      empresaId: resolvedEmpresaId,
      triedEmpresas,
      canal,
      resolvedCanal,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[funeral/health-questions]', msg);
    res.status(500).json({
      success: false,
      code: 'QUESTIONS_ERROR',
      message: `No se pudieron obtener las preguntas: ${msg}`,
    });
  }
});

router.post('/health-answers', (req, res) => {
  const {
    sessionId,
    cplan,
    cramo,
    tomadorRif,
    planName,
    answers,
  } = req.body || {};

  if (!sessionId || !cplan) {
    return res.status(400).json({
      success: false,
      code: 'MISSING_FIELDS',
      message: 'sessionId y cplan son obligatorios.',
    });
  }
  if (!isPersonasCplan(cplan, req.body?.cproducto)) {
    return rejectNonFunerarioPlan(res, cplan);
  }
  if (!answers || typeof answers !== 'object') {
    return res.status(400).json({
      success: false,
      code: 'MISSING_ANSWERS',
      message: 'Debe enviar el objeto answers con las respuestas.',
    });
  }

  try {
    const result = upsertHealthAnswers({
      sessionId: String(sessionId),
      cplan: String(cplan),
      cramo: cramo != null ? Number(cramo) : undefined,
      tomadorRif: tomadorRif ? String(tomadorRif) : undefined,
      planName: planName ? String(planName) : undefined,
      answers,
    });
    res.status(result.updated ? 200 : 201).json({
      success: true,
      message: result.updated ? 'Respuestas actualizadas.' : 'Respuestas guardadas.',
      id: result.id,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[funeral/health-answers]', msg);
    res.status(500).json({
      success: false,
      code: 'DB_ERROR',
      message: `No se pudieron guardar las respuestas: ${msg}`,
    });
  }
});

router.get('/health-answers', (req, res) => {
  const sessionId = String(req.query.sessionId || '').trim();
  const cplan = String(req.query.cplan || '').trim();
  if (!sessionId || !cplan) {
    return res.status(400).json({
      success: false,
      code: 'MISSING_FIELDS',
      message: 'sessionId y cplan son obligatorios.',
    });
  }
  if (!isPersonasCplan(cplan, req.query.cproducto)) {
    return rejectNonFunerarioPlan(res, cplan);
  }
  const record = getHealthAnswers(sessionId, cplan);
  if (!record) {
    return res.status(404).json({
      success: false,
      code: 'NOT_FOUND',
      message: 'No hay respuestas guardadas para esta sesión y plan.',
    });
  }
  res.json({ success: true, record });
});

module.exports = router;
