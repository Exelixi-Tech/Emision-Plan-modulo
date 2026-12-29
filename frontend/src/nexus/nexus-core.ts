/**
 * nexus-core.ts — NexusGuard core para modulo-emision (Paso 4: Plan / Cotización)
 */

import { getNexusToken, persistNexusToken } from '../lib/nexus-token-client';

const STORAGE_KEY = 'nexus_access_token_emision';

const INTERNAL_HTTP_RE = /^http:\/\/(192\.168\.|10\.|127\.0\.0\.1|localhost)(:\d+)?/i;

const MODULE_NEXUS_API: [string, string][] = [
  ['/ocr', '/ocr/nexus-api'],
  ['/formulario', '/formulario/nexus-api'],
  ['/emision', '/emision/nexus-api'],
  ['/pagos', '/pagos/nexus-api'],
];

/** Producción GCIA — subdominios (paridad con nexusqa en QA). */
const PRODUCTION_GCIA_NEXUS_API = 'https://nexus-api.exelixitech.com';
const PRODUCTION_GCIA_FRONT_HOSTS = new Set([
  'ocr.exelixitech.com',
  'formulario.exelixitech.com',
  'emision.exelixitech.com',
  'pagos.exelixitech.com',
]);

function resolveProductionGciaNexusApi(): string | null {
  if (typeof window === 'undefined') return null;
  if (PRODUCTION_GCIA_FRONT_HOSTS.has(window.location.hostname)) {
    return PRODUCTION_GCIA_NEXUS_API;
  }
  return null;
}

/** QA: un solo host. Apache sirve /nexus-api; /emision/nexus-api no existe. */
function resolveQaNexusApi(): string | null {
  if (typeof window === 'undefined') return null;
  if (window.location.hostname === 'nexusqa.exelixitech.com') {
    return `${window.location.origin}/nexus-api`;
  }
  return null;
}

function resolveModuleNexusApiOnHttps(): string | null {
  if (typeof window === 'undefined' || window.location.protocol !== 'https:') {
    return null;
  }
  const path = window.location.pathname.replace(/\/$/, '') || '/';
  for (const [prefix, apiPath] of MODULE_NEXUS_API) {
    if (path === prefix || path.startsWith(`${prefix}/`)) {
      return `${window.location.origin}${apiPath}`;
    }
  }
  return null;
}

function useModuleProxyBuild(): boolean {
  const flag = import.meta.env.VITE_NEXUS_USE_MODULE_PROXY;
  return flag === '1' || flag === 'true';
}

function resolveSameOriginNexusApi(
  trimmed: string,
  moduleOnHttps: string | null,
): string | null {
  if (typeof window === 'undefined' || window.location.protocol !== 'https:') {
    return null;
  }
  let configuredHost = '';
  try {
    if (trimmed && !INTERNAL_HTTP_RE.test(trimmed)) {
      configuredHost = new URL(trimmed).hostname;
    }
  } catch {
    /* ignore */
  }
  const pageHost = window.location.hostname;
  if (!configuredHost || configuredHost !== pageHost) {
    return moduleOnHttps ?? `${window.location.origin}/nexus-api`;
  }
  return null;
}

export function resolveNexusApiUrl(configured?: string): string {
  const productionGcia = resolveProductionGciaNexusApi();
  if (productionGcia) return productionGcia;

  const qaNexus = resolveQaNexusApi();
  if (qaNexus) return qaNexus;

  const moduleOnHttps = resolveModuleNexusApiOnHttps();
  if (moduleOnHttps && useModuleProxyBuild()) {
    return moduleOnHttps;
  }

  const trimmed = configured?.trim().replace(/\/$/, '') ?? '';
  const sameOrigin = resolveSameOriginNexusApi(trimmed, moduleOnHttps);
  if (sameOrigin) return sameOrigin;

  if (trimmed && !INTERNAL_HTTP_RE.test(trimmed)) {
    return trimmed;
  }
  if (typeof window !== 'undefined' && window.location.protocol === 'https:') {
    return moduleOnHttps ?? `${window.location.origin}/nexus-api`;
  }
  if (trimmed) return trimmed;
  return 'http://localhost:3092';
}

export interface NexusVerifyResult {
  active: boolean;
  product?: 'rcv' | 'funerario';
  empresa?: { id: number; nombre: string; rif: string };
  /** Marca de la empresa (logo relativo a nexus-api, color): para mostrar su identidad en vez de la de La Mundial. */
  marca?: { logoUrl?: string | null; colorPrincipal?: string | null; version?: number } | null;
  submodulo?: {
    id: number;
    nombre: string;
    url: string | null;
    moduloNombre?: string | null;
    accessUrl: string | null;
  };
  reason?: string;
  /** Falla de red o del servidor (no es una negación del acceso): no debe cerrar la sesión. */
  transient?: boolean;
}

/** Corta la verificación si el servidor no responde (evita "Verificando…" infinito). */
function verifyTimeoutSignal(ms = 10000): AbortSignal | undefined {
  try {
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), ms);
    return ctrl.signal;
  } catch {
    return undefined;
  }
}

export async function verifyNexusAccess(nexusApiUrl: string): Promise<NexusVerifyResult> {
  const token = getNexusToken(STORAGE_KEY);

  if (!token) {
    return {
      active: false,
      reason: 'No se proporcionó token de acceso. Contacte a su administrador.',
    };
  }

  try {
    const res = await fetch(`${nexusApiUrl.replace(/\/$/, '')}/api/access/verify`, {
      method: 'GET',
      signal: verifyTimeoutSignal(),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    });

    if (!res.ok && res.status !== 401 && res.status !== 403) {
      return { active: false, transient: true, reason: `El servidor de autorización respondió ${res.status}.` };
    }

    const data = await res.json();

    if (data.active) {
      // Token deslizante: el backend reemite un nexus_token fresco en cada
      // verify. Se guarda para que la sesión no caduque (el token del navegador
      // expira en 1 h; así se renueva en cada verify sin recargar la página).
      if (data.access_token) {
        persistNexusToken(STORAGE_KEY, data.access_token);
      }
      return {
        active: true,
        product: data.product,
        empresa: data.empresa,
        marca: data.marca ?? null,
        submodulo: data.submodulo,
      };
    }

    return { active: false, reason: data.reason ?? 'Servicio no disponible para esta empresa.' };
  } catch {
    return { active: false, transient: true, reason: 'No se pudo conectar con el servidor de autorización.' };
  }
}
