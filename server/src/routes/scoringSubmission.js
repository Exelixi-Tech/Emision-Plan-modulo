/**
 * Scoring del cuestionario en RCV, cotización RCV y patrimoniales (solo productos configurados en el panel).
 *
 * POST /api/scoring/submissions
 *  - producto sin preguntas configuradas → { verdict: 'emit', sinCuestionario: true } (no crea nada: cero cambios)
 *  - rechazo duro (pregunta de bloqueo)  → 422 HEALTH_BLOCKED
 *  - verde                              → 201 verdict 'emit' (sigue al pago normal; no se crea solicitud en mesa)
 *  - amarillo / rojo                    → solicitud en mesa técnica (Nexus) + aviso a revisores; no avanza
 * Personas (/api/funeral/submissions) no se toca. Nunca devuelve ni insinúa la prima.
 */
const express = require('express');
const { resolveQuestionsForPlan: resolveQuestionsDefault } = require('../config/funeralHealthQuestions');
const { computePolicyHealthScore } = require('../lib/funeralHealthScoring');
const { parseScoringRules } = require('../lib/funeralScoringRules');
const { upsertHealthAnswers: upsertDefault } = require('../services/healthDb');
const { createFuneralSubmission: createDefault } = require('../services/nexusFuneralSubmission');
const { productLabelFromMeta } = require('../config/healthQuestionsByRamo');
const { resolveCanalKey } = require('../lib/canalKey');
const {
  flujoValido, cproductoNumerico, insuredsDelCuestionario, armarInsureds,
} = require('../lib/scoringFlujos');

/**
 * Idempotencia por sesión+plan: si el cliente corta por timeout y reintenta mientras el servidor aún trabaja (o
 * ya terminó), se reutiliza la misma solicitud en vez de crear otra y avisar dos veces a los revisores.
 */
function crearUnaVezFactory() {
  const solicitudes = new Map();
  return function crearUnaVez(clave, crear) {
  const previa = solicitudes.get(clave);
  if (previa) return previa.promesa;
  const promesa = Promise.resolve().then(crear);
  solicitudes.set(clave, { promesa });
  promesa.then(
    () => { setTimeout(() => solicitudes.delete(clave), 15 * 60 * 1000).unref?.(); },
    () => solicitudes.delete(clave),
  );
  return promesa;
  };
}

function pickTomadorNombre(t) {
  if (!t || typeof t !== 'object') return '';
  const n = [t.nombre, t.apellido].filter(Boolean).join(' ').trim();
  return n || String(t.razonSocial ?? '').trim();
}

function pickTomadorRif(t) {
  if (!t || typeof t !== 'object') return '';
  const id = String(t.identificacion ?? '').trim();
  return id ? `${String(t.tipoDoc ?? 'V').trim()}-${id}` : '';
}

function positive(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

const resumen = (scoring) => scoring.perInsured?.map((p) => ({
  key: p.key, label: p.label, total: p.scoring.total, verdict: p.scoring.verdict,
}));

/** @param {{ resolveQuestionsForPlan?: Function, createFuneralSubmission?: Function, upsertHealthAnswers?: Function }} [deps] */
function createScoringSubmissionRouter(deps = {}) {
  const crearUnaVez = crearUnaVezFactory();
  const resolveQuestionsForPlan = deps.resolveQuestionsForPlan || resolveQuestionsDefault;
  const createFuneralSubmission = deps.createFuneralSubmission || createDefault;
  const upsertHealthAnswers = deps.upsertHealthAnswers || upsertDefault;
  const router = express.Router();

  router.post('/submissions', async (req, res) => {
    const body = req.body ?? {};
    const flujo = flujoValido(body.flujo);
    const sessionId = String(body.sessionId ?? '').trim();
    const cplan = String(body.cplan ?? body.selectedPlan?.cplan ?? '').trim();
    const cproducto = String(body.cproducto ?? '').trim();
    if (!flujo) {
      return res.status(400).json({ success: false, code: 'FLUJO_INVALIDO', message: 'flujo debe ser rcv, rcv-cotizacion o patrimoniales.' });
    }
    if (!sessionId || !cplan) {
      return res.status(400).json({ success: false, code: 'MISSING_FIELDS', message: 'sessionId y cplan son obligatorios.' });
    }
    // Producto sin cproducto numérico: nunca hay cuestionario (mismo criterio que la consulta de preguntas).
    if (!cproductoNumerico(cproducto)) {
      return res.json({ success: true, verdict: 'emit', sinCuestionario: true });
    }
    const answers = body.answers && typeof body.answers === 'object' ? body.answers : null;
    const byInsuredIn = answers?.byInsured && typeof answers.byInsured === 'object' ? answers.byInsured : null;
    if (!byInsuredIn) {
      return res.status(400).json({ success: false, code: 'MISSING_ANSWERS', message: 'Debe enviar answers.byInsured con las respuestas del cuestionario.' });
    }

    const prior = body.priorSubmission;
    if (prior && typeof prior === 'object' && String(prior.id ?? '').trim()
      && String(prior.sessionId ?? '') === sessionId && String(prior.verdict ?? '') !== 'emit') {
      return res.status(409).json({
        success: false,
        code: 'FUNERAL_SUBMISSION_EXISTS',
        message: 'Esta solicitud ya fue enviada a mesa técnica. Un técnico te contactará.',
        submissionId: String(prior.id),
      });
    }

    const empresaId = Number(req.empresa?.id ?? body.empresaId ?? process.env.EMPRESA_ID ?? 1) || 1;
    const metadata = {
      ...(req.nexusMetadata && typeof req.nexusMetadata === 'object' ? req.nexusMetadata : {}),
      ...(body.metadataCanal && typeof body.metadataCanal === 'object' ? body.metadataCanal : {}),
    };
    const selectedPlan = body.selectedPlan && typeof body.selectedPlan === 'object' ? body.selectedPlan : {};
    const cramoPreguntas = positive(body.cramo) ?? positive(selectedPlan.cramo) ?? undefined;
    const cramo = cramoPreguntas ?? flujo.cramo;

    try {
      const { questions, scoringRules } = await resolveQuestionsForPlan(cplan, {
        empresaId, metadata, cramo: cramoPreguntas, selectedPlan, cproducto, soloProducto: true,
      });
      if (!Array.isArray(questions) || questions.length === 0) {
        return res.json({ success: true, verdict: 'emit', sinCuestionario: true });
      }
      const rules = parseScoringRules(scoringRules);
      const insureds = armarInsureds(insuredsDelCuestionario(body), byInsuredIn);
      const scoring = computePolicyHealthScore(questions, insureds, rules);

      if (scoring.forcedReject) {
        return res.status(422).json({
          success: false,
          code: 'HEALTH_BLOCKED',
          message: scoring.verdictMessage || scoring.blockReason
            || 'La solicitud no cumple los criterios del cuestionario.',
          scoring: { total: scoring.total, blocked: true, verdict: 'reject', verdictMessage: scoring.verdictMessage, perInsured: resumen(scoring) },
        });
      }

      const tomador = body.tomador && typeof body.tomador === 'object' ? body.tomador : {};
      const tomadorRif = pickTomadorRif(tomador) || body.tomadorRif;
      try {
        upsertHealthAnswers({
          sessionId, cplan, cramo, tomadorRif: tomadorRif || undefined,
          planName: String(selectedPlan.name ?? '').trim() || undefined, answers,
        });
      } catch (e) {
        console.warn('[scoring/submissions] no se guardaron las respuestas locales:', e instanceof Error ? e.message : e);
      }

      const verdict = scoring.verdict;
      if (verdict === 'emit') {
        // Verde: no hay nada que revisar. Se sigue al pago normal sin crear solicitud (ni link ni correo).
        return res.status(201).json({
          success: true,
          verdict: 'emit',
          scoring: { total: scoring.total, verdict: 'emit', perInsured: resumen(scoring) },
        });
      }

      const canal = resolveCanalKey(metadata);
      const planName = String(selectedPlan.name ?? body.planName ?? '').trim() || null;
      const healthByInsured = (scoring.perInsured || []).map((p) => ({
        key: p.key, label: p.label, total: p.scoring.total, verdict: p.scoring.verdict,
      }));
      const submission = await crearUnaVez(`${empresaId}:${sessionId}:${cplan}`, () => createFuneralSubmission({
        empresaId,
        sessionId,
        canal,
        tomadorRif: tomadorRif || undefined,
        tomadorNombre: pickTomadorNombre(tomador) || body.tomadorNombre || undefined,
        tomadorEmail: String(tomador.email ?? body.tomadorEmail ?? '').trim() || undefined,
        cplan,
        planName: planName || undefined,
        cramo,
        scoreTotal: scoring.total,
        scoreBreakdown: scoring.breakdown,
        healthAnswers: {
          byInsured: Object.fromEntries((scoring.perInsured || []).map((p) => [
            p.key, { label: p.label, answers: p.answers, total: p.scoring.total, verdict: p.scoring.verdict },
          ])),
        },
        snapshot: {
          tomador: body.tomador ?? null,
          asegurado: body.asegurado ?? null,
          sameInsured: body.sameInsured,
          selectedPlan: body.selectedPlan ?? null,
          quote: body.quote ?? null,
          vehicle: body.vehicle ?? null,
          rcv: body.rcv ?? null,
          patrimoniales: body.patrimoniales ?? null,
          metadataCanal: body.metadataCanal ?? metadata,
          product: flujo.product,
          flujo: body.flujo,
          cproducto,
          productLabel: productLabelFromMeta(body.metadataCanal ?? metadata) || flujo.label,
          healthVerdict: verdict,
          healthByInsured,
        },
        verdict,
        reviewerEmails: rules.reviewerEmails,
        notifyReviewers: true,
      }));

      return res.status(201).json({
        success: true,
        verdict,
        submission,
        scoring: {
          total: scoring.total, verdict, verdictMessage: scoring.verdictMessage, perInsured: resumen(scoring),
        },
        message: scoring.verdictMessage || 'Un técnico revisará tu solicitud antes de continuar.',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const code = err && typeof err === 'object' && 'code' in err ? err.code : 'SUBMISSION_ERROR';
      const httpStatus = (err && typeof err === 'object' && Number(err.httpStatus))
        || (code === 'NEXUS_API_KEY_MISSING' ? 503 : 500);
      console.error('[scoring/submissions]', code || '', msg);
      return res.status(httpStatus).json({ success: false, code, message: msg, stage: 'submission' });
    }
  });

  return router;
}

module.exports = createScoringSubmissionRouter();
module.exports.createScoringSubmissionRouter = createScoringSubmissionRouter;
