import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, beforeEach, test } from 'node:test';
import {
  mergeMarketplaceActorMetadata,
  mergeMetadataPreservingSelectedProductor as merge,
  readMarketplaceActorSnapshot,
} from '../src/lib/sso-metadata.ts';

// Ejecuta ambos caminos del hook con efectos síncronos y store aislado (Node 24).
const fixture = { state: null, metadata: null, product: null };
const fixtureKey = Symbol.for('sso-metadata-productor-test');
globalThis[fixtureKey] = fixture;
fixture.store = (selector) => selector(fixture.state);
fixture.store.getState = () => fixture.state;
const hookUrl = new URL('../src/hooks/useSessionTokenDelegation.ts', import.meta.url).href;
const dependencies = {
  react: 'export const useEffect = (effect) => effect();',
  '../store/wizardStore': 'export const useWizardStore = fixture.store;',
  '../lib/nexus-token-client': `export const applyMetadataFromNexusToken = (_key, apply) => {
    if (fixture.metadata) apply(fixture.metadata);
  };`,
  '../lib/product': 'export const persistProductFromHints = (hints) => { fixture.product = hints.product; };',
  '../lib/rcv-tarjeta-flow': `
    export const shouldUseTarjetaPublicApi = () => false;
    export const readTarjetaMetadataCanal = () => null;
  `,
};
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === hookUrl) {
      if (specifier === '../lib/sso-metadata') {
        return { url: new URL('../src/lib/sso-metadata.ts', import.meta.url).href, shortCircuit: true };
      }
      if (Object.hasOwn(dependencies, specifier)) {
        const source = `const fixture = globalThis[Symbol.for('sso-metadata-productor-test')];\n${dependencies[specifier]}`;
        return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});
const { useSessionTokenDelegation } = await import(hookUrl);
hooks.deregister();
delete globalThis[fixtureKey];

const originalWindow = globalThis.window;
const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
after(() => {
  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;
  if (storageDescriptor) Object.defineProperty(globalThis, 'sessionStorage', storageDescriptor);
  else delete globalThis.sessionStorage;
});
beforeEach(() => {
  const storage = new Map();
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
  });
  globalThis.window = {
    location: { search: '', pathname: '/emision' },
    history: { replaceState() {} },
  };
  fixture.metadata = null;
  fixture.product = null;
  fixture.state = {
    metadataCanal: null,
    setMetadataCanal: (metadata) => { fixture.state.metadataCanal = metadata; },
  };
});

const selected = Object.freeze({
  productorSeleccionado: true, cproductor: '207', centidad: 'P', citem: '207',
  xproductor: '207 - NAMIAS MEZA, PEDRO',
});
const token = Object.freeze({
  cproductor: '80080', centidad: 'A', citem: '80080',
  xproductor: '80080 - LA MUNDIAL DE SEGUROS', productorSeleccionado: false,
  origen: 'backoffice', crol: '1', cusuario: 'root', product: 'embarcaciones',
});
function jwt(metadata) {
  return `header.${Buffer.from(JSON.stringify({ metadata })).toString('base64url')}.signature`;
}

for (const flag of [true, 'true']) {
  test(`preserva productor seleccionado ${JSON.stringify(flag)} y mantiene metadata del token`, () => {
    assert.deepEqual(merge({ ...selected, productorSeleccionado: flag }, token), { ...token, ...selected });
  });
}

test('sin selección explícita el merge sigue teniendo la precedencia anterior', () => {
  for (const productorSeleccionado of [undefined, false, 'false', 1]) {
    const base = { cproductor: '207', productorSeleccionado, retained: true };
    assert.deepEqual(merge(base, token), { ...base, ...token });
  }
  assert.deepEqual(merge(null, token), token);
});

test('sin cproductor válido la bandera no bloquea el token', () => {
  for (const cproductor of [undefined, null, '', '   ']) {
    assert.deepEqual(merge({ productorSeleccionado: true, cproductor }, token), token);
  }
});

test('completa centidad y citem de la selección sin tomarlos del JWT', () => {
  for (const empty of [undefined, null, '', ' ']) {
    const result = merge({ productorSeleccionado: true, cproductor: '207', centidad: empty, citem: empty }, token);
    assert.equal(result.centidad, 'P');
    assert.equal(result.citem, '207');
    assert.equal(result.productorSeleccionado, true);
  }
});

test('sin xproductor en la selección elimina el xproductor del token', () => {
  for (const extra of [{}, { xproductor: undefined }, { xproductor: null }, { xproductor: '' }, { xproductor: '  ' }]) {
    const result = merge({ productorSeleccionado: true, cproductor: '207', ...extra }, token);
    assert.equal('xproductor' in result, false);
    assert.equal(result.cproductor, '207');
    assert.equal(result.centidad, 'P');
    assert.equal(result.citem, '207');
    assert.equal(result.productorSeleccionado, true);
  }
});

test('mergeMarketplaceActorMetadata protege la selección frente a tokens y snapshot previo', () => {
  sessionStorage.setItem('exelixi_marketplace_actor', JSON.stringify({ ...token, cgestor: '348-342' }));
  const result = mergeMarketplaceActorMetadata({ ...selected, centidad: undefined, citem: undefined }, [jwt(token)]);
  assert.deepEqual(result, { ...token, ...selected, cgestor: '348-342' });
  const snapshot = readMarketplaceActorSnapshot();
  assert.equal(snapshot.cproductor, '207');
  assert.equal(snapshot.centidad, 'P');
  assert.equal(snapshot.citem, '207');
});

test('mergeMarketplaceActorMetadata sin selección conserva su prioridad de actores existente', () => {
  const base = { cproductor: '348', centidad: 'C', citem: '348', custom: true };
  const result = mergeMarketplaceActorMetadata(base, [jwt(token)]);
  assert.deepEqual(result, { ...token, ...base });
});

for (const kind of ['nexus_token', 'session_token']) {
  for (const flag of [true, 'true', undefined]) {
    test(`hook ${kind}: ${flag === undefined ? 'sin selección aplica JWT' : `preserva selección ${JSON.stringify(flag)}`}`, () => {
      fixture.state.metadataCanal = { ...selected, productorSeleccionado: flag };
      sessionStorage.setItem('exelixi_marketplace_actor', JSON.stringify(token));
      if (kind === 'nexus_token') fixture.metadata = token;
      else window.location.search = `?session_token=${jwt(token)}`;

      useSessionTokenDelegation();

      assert.deepEqual(fixture.state.metadataCanal, flag === undefined ? token : { ...token, ...selected });
      if (kind === 'nexus_token') assert.equal(fixture.product, 'embarcaciones');
    });
  }
}
