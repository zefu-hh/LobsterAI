/**
 * Self-hosted "pure" build switches.
 *
 * This build runs entirely on the local machine: no LobsterAI account, no
 * subscription, no credits, no ads and no server-side model catalogue. Surfaces
 * that only make sense with a hosted account are switched off here rather than
 * deleted, so the surrounding code keeps compiling.
 */
export const LOCAL_PURE_BUILD = true;

/** Account-neutral owner key for local-only media preferences. */
export const LOCAL_MEDIA_OWNER_KEY = 'local';

/** Account surfaces: login buttons, first-run login intro, account menus. */
export const ENABLE_ACCOUNT_UI = !LOCAL_PURE_BUILD;

/** Subscription, plan and credit surfaces: purchase guides, credit campaigns. */
export const ENABLE_BILLING_UI = !LOCAL_PURE_BUILD;

/** Promotional surfaces: launch ads, credit reset floats, check-in rewards. */
export const ENABLE_PROMO_UI = !LOCAL_PURE_BUILD;

/**
 * Hosted plan/credit model catalogue (the "套餐模型" group). The local build
 * only offers models the user configured themselves.
 */
export const ENABLE_PLAN_MODELS = !LOCAL_PURE_BUILD;

/**
 * Upstream LobsterAI release checks and installer downloads. Disabled so this
 * independent build never reads LobsterAI's update feed or claims to be on its
 * latest version.
 */
export const ENABLE_APP_UPDATES = !LOCAL_PURE_BUILD;
