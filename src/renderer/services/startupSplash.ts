import { onAppBootReady } from './appBootSignal';

export const STARTUP_SPLASH_ELEMENT_ID = 'boot-splash';
export const STARTUP_SPLASH_MIN_VISIBLE_MS = 700;
export const STARTUP_SPLASH_EXIT_MS = 460;
const STARTUP_SPLASH_REDUCED_MOTION_EXIT_MS = 180;

type BootWindow = Window & { __lobsterBootStartedAt?: number };

/** Remaining time the launch screen should stay before its reveal starts. */
export const computeStartupSplashExitDelay = (
  startedAt: number,
  readyAt: number,
  minVisibleMs = STARTUP_SPLASH_MIN_VISIBLE_MS,
): number => {
  const elapsed = readyAt - startedAt;
  if (!Number.isFinite(elapsed) || elapsed <= 0) {
    return minVisibleMs;
  }
  return Math.max(0, minVisibleMs - elapsed);
};

/**
 * Keeps the static launch screen up until the renderer signals readiness,
 * then runs its theme-aware exit transition and removes it from the DOM.
 * Returns a cleanup function for tests and hot reloads.
 */
export const installStartupSplashDismissal = (): (() => void) => {
  const splash = document.getElementById(STARTUP_SPLASH_ELEMENT_ID);
  if (!splash) {
    return () => {};
  }

  let delayTimer: number | undefined;
  let removeTimer: number | undefined;
  let disposed = false;

  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
  const startedAt = (window as BootWindow).__lobsterBootStartedAt ?? performance.now();

  const dismiss = (): void => {
    if (disposed) return;
    const revealDelay = reducedMotion
      ? 0
      : computeStartupSplashExitDelay(startedAt, performance.now());
    delayTimer = window.setTimeout(() => {
      if (disposed) return;
      splash.classList.add('is-leaving');
      splash.setAttribute('aria-hidden', 'true');
      removeTimer = window.setTimeout(() => {
        if (!disposed) splash.remove();
      }, reducedMotion ? STARTUP_SPLASH_REDUCED_MOTION_EXIT_MS : STARTUP_SPLASH_EXIT_MS);
    }, revealDelay);
  };

  const unsubscribe = onAppBootReady(dismiss);

  return () => {
    disposed = true;
    unsubscribe();
    if (delayTimer !== undefined) window.clearTimeout(delayTimer);
    if (removeTimer !== undefined) window.clearTimeout(removeTimer);
  };
};
