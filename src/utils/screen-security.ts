/**
 * Screenshots are allowed everywhere except while a screen or modal that shows
 * or takes a secret (prikey, password) is open.
 *
 * Android: FLAG_SECURE blocks screenshots and screen recording.
 * iOS: there is no way to block screenshots, so the app is covered while the
 * screen is recorded and in the app switcher, and a screenshot raises a warning.
 *
 * Callers are reference-counted, so a secure modal opened over a secure screen
 * doesn't lift the protection when it closes.
 */
import {useCallback, useEffect, useState} from 'react';
import {Alert, NativeEventEmitter, NativeModules, Platform} from 'react-native';
import {useFocusEffect} from '@react-navigation/native';
import {getT} from '../i18n';

interface ScreenSecurityModule {
  setSecure(secure: boolean): Promise<void>;
}

const Native: ScreenSecurityModule | undefined = NativeModules.ScreenSecurity;

interface Options {
  /** iOS: warn after a screenshot, for screens where a prikey can be visible. */
  warnOnScreenshot?: boolean;
}

let holders = 0;
let warnHolders = 0;
// The latest native call; later callers wait on it so they never act before
// the protection is actually in place.
let pending: Promise<void> = Promise.resolve();

function setNative(secure: boolean): Promise<void> {
  if (!Native) {
    return Promise.resolve();
  }
  pending = Native.setSecure(secure).catch(() => {});
  return pending;
}

/** Turn protection on; resolves once it is in effect. Returns a release fn. */
function acquire(options: Options): {ready: Promise<void>; release: () => void} {
  holders += 1;
  if (options.warnOnScreenshot) {
    warnHolders += 1;
  }
  const ready = holders === 1 ? setNative(true) : pending;
  let released = false;
  const release = () => {
    if (released) {
      return;
    }
    released = true;
    holders -= 1;
    if (options.warnOnScreenshot) {
      warnHolders -= 1;
    }
    if (holders === 0) {
      setNative(false);
    }
  };
  return {ready, release};
}

if (Native && Platform.OS === 'ios') {
  new NativeEventEmitter(NativeModules.ScreenSecurity).addListener(
    'screenshotTaken',
    () => {
      if (warnHolders > 0) {
        const t = getT();
        Alert.alert(t('common.screenshotWarnTitle'), t('common.screenshotWarnMsg'));
      }
    },
  );
}

/** Protect a navigation screen while it is focused. */
export function useSecureScreen(options: Options = {}): void {
  const {warnOnScreenshot} = options;
  useFocusEffect(
    useCallback(() => acquire({warnOnScreenshot}).release, [warnOnScreenshot]),
  );
}

/**
 * Protect while `active` is true. Returns true once protection is in effect —
 * pass it to a Modal's `visible`, because Android copies FLAG_SECURE into a
 * modal's window only when the modal opens.
 */
export function useSecureWhile(active: boolean, options: Options = {}): boolean {
  const {warnOnScreenshot} = options;
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!active) {
      return;
    }
    let cancelled = false;
    const handle = acquire({warnOnScreenshot});
    handle.ready.then(() => {
      if (!cancelled) {
        setReady(true);
      }
    });
    return () => {
      cancelled = true;
      handle.release();
      setReady(false);
    };
  }, [active, warnOnScreenshot]);
  return active && ready;
}
