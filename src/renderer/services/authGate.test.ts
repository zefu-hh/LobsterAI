import { AuthAccessPolicy, AuthSessionStatus } from '@shared/auth/constants';
import { describe, expect, test } from 'vitest';

import { RendererAuthGateMode, resolveRendererAuthGateState } from './authGate';

const baseInput = {
  authIsLoading: false,
  authIsLoggedIn: false,
  authHasUser: false,
  authSessionStatus: AuthSessionStatus.Unauthenticated,
  enterpriseLoginHidden: false,
  privacyAgreed: true,
  isNewUserOnboardingDismissed: true,
  isUpdateInteractionBlocked: false,
};

describe('resolveRendererAuthGateState', () => {
  test('stays in loading state until accessState is loaded', () => {
    expect(resolveRendererAuthGateState({ ...baseInput, accessState: null })).toEqual({
      isLoginRequired: false,
      mode: RendererAuthGateMode.Loading,
      reason: null,
    });
  });

  test.each([
    ['login_required and blocked', AuthAccessPolicy.LoginRequired, true],
    ['login_required and unblocked', AuthAccessPolicy.LoginRequired, false],
    ['legacy_optional', AuthAccessPolicy.LegacyOptional, false],
  ])('opens the workspace for %s without a login wall', (_label, policy, blocked) => {
    expect(resolveRendererAuthGateState({
      ...baseInput,
      accessState: { policy, loginRequired: policy === AuthAccessPolicy.LoginRequired, blocked, reason: null },
    })).toEqual({
      isLoginRequired: false,
      mode: RendererAuthGateMode.Open,
      reason: null,
    });
  });

  test('opens even while auth hydration is pending', () => {
    expect(resolveRendererAuthGateState({
      ...baseInput,
      authIsLoading: true,
      accessState: {
        policy: AuthAccessPolicy.LoginRequired,
        loginRequired: true,
        blocked: false,
        reason: null,
      },
    })).toEqual({
      isLoginRequired: false,
      mode: RendererAuthGateMode.Open,
      reason: null,
    });
  });

  test('never shows the first-run login intro for a fresh install', () => {
    expect(resolveRendererAuthGateState({
      ...baseInput,
      privacyAgreed: false,
      isNewUserOnboardingDismissed: false,
      accessState: {
        policy: AuthAccessPolicy.LegacyOptional,
        loginRequired: false,
        blocked: false,
        reason: null,
      },
    })).toEqual({
      isLoginRequired: false,
      mode: RendererAuthGateMode.Open,
      reason: null,
    });
  });
});
