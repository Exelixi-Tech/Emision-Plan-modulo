import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  EMPRESA_POR_DEFECTO, inicialEmpresa, resolverEmpresa, textoEmpresa, tituloPagina, descripcionPagina, urlLogoNexus,
} from '../src/empresa/empresa.ts';

const NEXUS = 'https://nexusqa.exelixitech.com/nexus-api';

test('la empresa 7 queda como siempre', () => {
  const e = resolverEmpresa({ id: 7, nombre: 'Lo que diga Nexus' }, { logoUrl: '/api/access/marca/7/logo?v=1' }, NEXUS);
  assert.deepEqual(e, EMPRESA_POR_DEFECTO);
  assert.equal(e.nombre, 'La Mundial');
  assert.equal(e.nombreLargo, 'La Mundial de Seguros');
  assert.equal(e.logo, null); // usa sus archivos locales
  assert.equal(tituloPagina(e), 'La Mundial de Seguros · Emisión de Pólizas');
  assert.match(descripcionPagina(e), /La Mundial de Seguros/);
});

test('sin verify y modos dev/bypass (id 0) son la empresa principal', () => {
  assert.deepEqual(resolverEmpresa(null, null), EMPRESA_POR_DEFECTO);
  assert.deepEqual(resolverEmpresa(undefined, undefined), EMPRESA_POR_DEFECTO);
  assert.deepEqual(resolverEmpresa({ id: 0, nombre: 'La Mundial de Seguros' }, null), EMPRESA_POR_DEFECTO);
});

test('la empresa 14 «Demo» con logo usa su nombre y su logo de Nexus, sin rastro de La Mundial', () => {
  const e = resolverEmpresa({ id: 14, nombre: 'Demo' }, { logoUrl: '/api/access/marca/14/logo?v=3', colorPrincipal: '#123ABC' }, NEXUS);
  assert.equal(e.nombre, 'Demo');
  assert.equal(e.esPrincipal, false);
  assert.equal(e.logo, `${NEXUS}/api/access/marca/14/logo?v=3`);
  assert.equal(e.colorPrincipal, '#123ABC');
  assert.equal(tituloPagina(e), 'Emisión de Pólizas · Demo');
  assert.doesNotMatch(JSON.stringify(e) + tituloPagina(e) + descripcionPagina(e), /mundial/i);
});

test('la empresa 14 sin logo muestra su nombre (logo null) y sin nombre cae en «La aseguradora»', () => {
  const sinLogo = resolverEmpresa({ id: 14, nombre: 'Demo' }, null, NEXUS);
  assert.equal(sinLogo.logo, null);
  assert.equal(sinLogo.nombre, 'Demo');
  const sinNombre = resolverEmpresa({ id: 14, nombre: '  ' }, null, NEXUS);
  assert.equal(sinNombre.nombre, 'La aseguradora');
  assert.doesNotMatch(JSON.stringify(sinNombre), /mundial/i);
});

test('solo acepta colores hexadecimales', () => {
  assert.equal(resolverEmpresa({ id: 14, nombre: 'X' }, { colorPrincipal: 'red;}</style>' }).colorPrincipal, null);
});

test('textoEmpresa sustituye La Mundial solo para otra empresa', () => {
  const demo = resolverEmpresa({ id: 14, nombre: 'Demo' }, null);
  assert.equal(textoEmpresa('Tarifa La Mundial', demo), 'Tarifa Demo');
  assert.equal(textoEmpresa('Respaldo La Mundial de Seguros', demo), 'Respaldo Demo');
  assert.equal(textoEmpresa('Tarifa La Mundial', EMPRESA_POR_DEFECTO), 'Tarifa La Mundial');
});

test('urlLogoNexus y inicialEmpresa', () => {
  assert.equal(urlLogoNexus(`${NEXUS}/`, '/api/access/marca/14/logo?v=2'), `${NEXUS}/api/access/marca/14/logo?v=2`);
  assert.equal(urlLogoNexus(NEXUS, null), null);
  assert.equal(urlLogoNexus(NEXUS, 'https://x.test/l.png'), 'https://x.test/l.png');
  assert.equal(inicialEmpresa('demo'), 'D');
  assert.equal(inicialEmpresa('  '), '•');
});
