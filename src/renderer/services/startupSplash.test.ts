import { describe, expect, test } from 'vitest';

import { computeStartupSplashExitDelay, STARTUP_SPLASH_MIN_VISIBLE_MS } from './startupSplash';

describe('computeStartupSplashExitDelay', () => {
  test('waits out the minimum visible time when boot is fast', () => {
    expect(computeStartupSplashExitDelay(1000, 1120)).toBe(STARTUP_SPLASH_MIN_VISIBLE_MS - 120);
  });

  test('starts exiting immediately once the minimum time has elapsed', () => {
    expect(computeStartupSplashExitDelay(1000, 1700)).toBe(0);
    expect(computeStartupSplashExitDelay(1000, 3200)).toBe(0);
  });

  test('never shortens the launch screen for an invalid elapsed time', () => {
    expect(computeStartupSplashExitDelay(1000, Number.NaN)).toBe(STARTUP_SPLASH_MIN_VISIBLE_MS);
    expect(computeStartupSplashExitDelay(1000, 900)).toBe(STARTUP_SPLASH_MIN_VISIBLE_MS);
  });
});
