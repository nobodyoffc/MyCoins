import {useEffect} from 'react';
import {AppState} from 'react-native';
import {useAccountStore} from '../store/account-store';
import {isOpen, useSwapStore} from '../store/swap-store';

const POLL_MS = 45 * 1000;

/** Loads saved swaps and polls the chain for open ones while logged in. */
export function SwapTracker() {
  const activeKeyId = useAccountStore(s => s.activeKeyId);
  const loaded = useSwapStore(s => s.loaded);
  const loadOrders = useSwapStore(s => s.loadOrders);
  const checkOrders = useSwapStore(s => s.checkOrders);
  const hasOpen = useSwapStore(s =>
    s.orders.some(o => o.keyId === activeKeyId && isOpen(o)),
  );

  useEffect(() => {
    loadOrders();
  }, [loadOrders]);

  useEffect(() => {
    if (!loaded || !activeKeyId || !hasOpen) return;
    checkOrders(activeKeyId);
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') checkOrders(activeKeyId);
    }, POLL_MS);
    // Check straight away when the app comes back to the foreground.
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') checkOrders(activeKeyId);
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [loaded, activeKeyId, hasOpen, checkOrders]);

  return null;
}
