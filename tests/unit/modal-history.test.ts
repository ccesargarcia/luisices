// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerModal } from '../../src/app/utils/modalHistory';

describe('histórico de modais com fechamento protegido', () => {
  let unregister: Array<() => void> = [];

  afterEach(() => {
    unregister.forEach((remove) => remove());
    unregister = [];
    window.history.replaceState(null, '', '/');
  });

  it('rearma o sentinel no Back durante operação protegida e fecha depois que ela termina', () => {
    let canClose = false;
    const close = vi.fn();
    unregister.push(registerModal('cart', close, () => canClose));

    const underlyingState = { routeState: 'storefront' };
    window.history.replaceState(underlyingState, '', window.location.href);
    window.dispatchEvent(new PopStateEvent('popstate', { state: underlyingState }));

    expect(close).not.toHaveBeenCalled();
    expect(window.history.state).toMatchObject({ routeState: 'storefront', __modalId: 'cart' });

    canClose = true;
    window.history.replaceState(underlyingState, '', window.location.href);
    window.dispatchEvent(new PopStateEvent('popstate', { state: underlyingState }));

    expect(close).toHaveBeenCalledTimes(1);
  });

  it('fecha somente a camada do topo sem consumir o sentinel da camada inferior', () => {
    const closeCart = vi.fn();
    let unregisterAlert!: () => void;
    const closeAlert = vi.fn(() => unregisterAlert());
    unregister.push(registerModal('cart-stack', closeCart));
    unregisterAlert = registerModal('alert-stack', closeAlert);
    unregister.push(unregisterAlert);

    window.history.replaceState({ __modalId: 'cart-stack' }, '', window.location.href);
    window.dispatchEvent(new PopStateEvent('popstate', { state: { __modalId: 'cart-stack' } }));

    expect(closeAlert).toHaveBeenCalledTimes(1);
    expect(closeCart).not.toHaveBeenCalled();
    expect(window.history.state).toMatchObject({ __modalId: 'cart-stack' });
  });
});
