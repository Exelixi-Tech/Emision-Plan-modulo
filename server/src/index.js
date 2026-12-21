/**
 * Exelixi · Modulo Emision
 *
 * Backend que cotiza y emite polizas RCV contra el endpoint corporativo
 * de La Mundial (puede operar contra QA o produccion segun configuracion).
 *
 * Endpoints:
 *   POST /api/policies/quote
 *   POST /api/policies/emit
 *   GET  /api/health
 */
require('dotenv').config();
const cors = require('cors');
const express = require('express');
const swaggerUi = require('swagger-ui-express');
const swaggerSpec = require('./swagger');

const emisionRoutes  = require('./routes/emision');
const exelixiRoutes  = require('./routes/exelixiEmission');
const valrepRoutes   = require('./routes/valrep');
const catalogoRoutes = require('./routes/catalogo');
const personasRoutes = require('./routes/personas');
const funeralHealthRoutes = require('./routes/funeralHealth');
const funeralSubmissionRoutes = require('./routes/funeralSubmission');
const patrimonialRoutes = require('./routes/patrimonial');
const patrimonialSubmissionRoutes = require('./routes/patrimonialSubmission');
const revisionPanelRoutes = require('./routes/revisionPanel');
const postEmisionRoutes = require('./routes/postEmision');
const paymentLinksRoutes = require('./routes/paymentLinks');
const rcvCotizacionRoutes = require('./routes/rcvCotizacion');
const nexusAuth      = require('./middleware/nexusAuth');
const { reportExpressError } = require('./services/monitorReporter');
const { runReintentoSweep, reintentoHabilitado } = require('./services/postEmisionReintento');

const app = express();

const PORT = parseInt(process.env.PORT, 10) || 4004;
const CORS_ORIGINS = (process.env.CORS_ORIGINS || '*').split(',').map(s => s.trim());

app.use(cors({
  origin: CORS_ORIGINS.includes('*') ? true : CORS_ORIGINS,
  credentials: true,
}));
app.use(express.json({ limit: process.env.JSON_BODY_LIMIT || '5mb' }));

// ── Swagger UI ────────────────────────────────────────────────────────────
app.use('/docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec, {
  customSiteTitle: 'Emisión API · Exelixi',
  swaggerOptions: { persistAuthorization: true },
}));
app.get('/docs.json', (_req, res) => res.json(swaggerSpec));

app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    module: 'emision',
    upstream: process.env.LAMUNDIAL_BASE_URL || 'no configurado',
    productor: process.env.LAMUNDIAL_PRODUCTOR || null,
    ramo: process.env.LAMUNDIAL_RAMO || null,
    nexusAuth: process.env.NEXUS_AUTH_ENABLED === 'true',
  });
});

// Mesa/config: mint JWT revision-panel sin nexus_token (iframe SysIP con token viejo).
app.use('/api/revision', revisionPanelRoutes);
// Operadores: pendientes post-emisión (solo lectura, token POST_EMISION_TOKEN; sin nexus_token).
app.use('/api/internal/post-emision', postEmisionRoutes);

// Multi-tenant: todas las rutas /api requieren nexus_token
// Catálogos (valrep + INMA) consultados directamente desde Sis2000.
app.use('/api/valrep',   nexusAuth, valrepRoutes);
app.use('/api/catalogo', nexusAuth, catalogoRoutes);
// Producto Funerario (personas) — planes y cotización vía API de Personas
app.use('/api/personas', nexusAuth, personasRoutes);
// Cuestionario de salud funerario (preguntas Exélixi + persistencia local)
app.use('/api/funeral', nexusAuth, funeralHealthRoutes);
app.use('/api/funeral', nexusAuth, funeralSubmissionRoutes);
app.use('/api/patrimonial', nexusAuth, patrimonialRoutes);
app.use('/api/patrimonial', nexusAuth, patrimonialSubmissionRoutes);
// Emisión genérica Exélixi (product-builder → nest-api product-emission)
app.use('/api/exelixi', nexusAuth, exelixiRoutes);
// Callback diferido de Pagos: solo con el secreto compartido DEFERRED_NOTIFY_SECRET
app.post('/api/payment-links/notify', paymentLinksRoutes.deferredNotifyAuth, paymentLinksRoutes.handleDeferredNotify);
// Emisión pendiente + generación de enlace de pago diferido
app.use('/api/payment-links', nexusAuth, paymentLinksRoutes);
// Emitir RCV desde cotización de SysIP (cotizacionID en la metadata del token).
app.use('/api/rcv-cotizacion', nexusAuth, rcvCotizacionRoutes);
// Cotizaciones y emisiones La Mundial. emitGuard solo toma POST /policies/emit del flujo de cotización;
// sin cotizacionID en el token ni comprobante en el state hace next() y sigue la emisión RCV de siempre.
app.use('/api', nexusAuth, rcvCotizacionRoutes.emitGuard, emisionRoutes);

app.use((err, req, res, _next) => {
  console.error('[modulo-emision] error:', err);
  reportExpressError(err, req);
  res.status(err.status || 500).json({ success: false, code: err.code || 'INTERNAL', message: err.message });
});

app.listen(PORT, () => {
  console.log(`[modulo-emision] escuchando en http://localhost:${PORT}`);
  console.log(`[modulo-emision] LAMUNDIAL_BASE_URL=${process.env.LAMUNDIAL_BASE_URL || '(no set)'}`);
  console.log(`[modulo-emision] LAMUNDIAL_EMISSION_URL=${process.env.LAMUNDIAL_EMISSION_URL || 'https://qaapisys2000.lamundialdeseguros.com (default)'}`);
  console.log(`[modulo-emision] LAMUNDIAL_EMISSION_APIKEY=${(process.env.LAMUNDIAL_EMISSION_APIKEY || process.env.LAMUNDIAL_APIKEY) ? 'configurada' : 'NO CONFIGURADA'}`);
  console.log(`[modulo-emision] LAMUNDIAL_BASIC_AUTH=${process.env.LAMUNDIAL_BASIC_AUTH ? 'configurada' : 'NO CONFIGURADA'}`);
  console.log(`[modulo-emision] Swagger UI → http://localhost:${PORT}/docs`);
  if (process.env.NODE_ENV === 'production' && !String(process.env.DEFERRED_NOTIFY_SECRET || '').trim()) {
    console.error('[modulo-emision] ADVERTENCIA: DEFERRED_NOTIFY_SECRET no configurado en producción; POST /api/payment-links/notify responderá 503.');
  }

  // Fase 2: reintento automático del cobro de recibos pendientes (step cobro_error).
  // Gate POST_EMISION_REINTENTO; intervalo POST_EMISION_REINTENTO_INTERVAL_MS (def. 5 min).
  if (reintentoHabilitado()) {
    const intervalMs = parseInt(process.env.POST_EMISION_REINTENTO_INTERVAL_MS, 10) || 5 * 60 * 1000;
    console.log(`[modulo-emision] reintento de cobro ACTIVO (cada ${Math.round(intervalMs / 1000)}s)`);
    let corriendo = false;
    const tick = async () => {
      if (corriendo) return; // evita solapar barridos
      corriendo = true;
      try {
        await runReintentoSweep({});
      } catch (err) {
        console.error('[post-emision-reintento] barrido falló:', err && err.message);
      } finally {
        corriendo = false;
      }
    };
    const timer = setInterval(tick, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
    setTimeout(tick, 15 * 1000).unref?.(); // primer barrido a los 15s del arranque
  } else {
    console.log('[modulo-emision] reintento de cobro inactivo (POST_EMISION_REINTENTO no habilitado)');
  }
});
