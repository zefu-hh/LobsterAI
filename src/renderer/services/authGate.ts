import { type AuthAccessState, AuthGateReason, AuthSessionStatus } from '@shared/auth/constants';

export const RendererAuthGateMode = {
  Loading: 'loading',
  ForcedLogin: 'forced_login',
  LegacyFirstRun: 'legacy_first_run',
  Open: 'open',
} as const;

export type RendererAuthGateMode =
  typeof RendererAuthGateMode[keyof typeof RendererAuthGateMode];

export interface ResolveRendererAuthGateInput {
  accessState: AuthAccessState | null;
  authIsLoading: boolean;
  authIsLoggedIn: boolean;
  authHasUser: boolean;
  authSessionStatus: AuthSessionStatus;
  enterpriseLoginHidden: boolean;
  privacyAgreed: boolean | null;
  isNewUserOnboardingDismissed: boolean;
  isUpdateInteractionBlocked: boolean;
}

export interface RendererAuthGateResolution {
  isLoginRequired: boolean;
  mode: RendererAuthGateMode;
  reason: AuthGateReason | null;
}

/**
 * Derive the top-level authentication gate mode for the main renderer window.
 *
 * This self-hosted build has no account system: the gate always opens, so the
 * workspace is reachable without signing in.
 */
export function resolveRendererAuthGateState(
  input: ResolveRendererAuthGateInput,
): RendererAuthGateResolution {
  if (!input.accessState) {
    return {
      isLoginRequired: false,
      mode: RendererAuthGateMode.Loading,
      reason: null,
    };
  }

  return {
    isLoginRequired: false,
    mode: RendererAuthGateMode.Open,
    reason: null,
  };
}
