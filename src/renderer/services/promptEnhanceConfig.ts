import {
  DEFAULT_PROMPT_ENHANCE_CONFIG,
  normalizePromptEnhanceConfig,
  type PromptEnhanceConfig,
  type PromptEnhanceConfigUpdate,
} from '../../shared/promptEnhance/config';

type PromptEnhanceConfigListener = (config: PromptEnhanceConfig) => void;

let cachedConfig: PromptEnhanceConfig = { ...DEFAULT_PROMPT_ENHANCE_CONFIG };
let loadPromise: Promise<PromptEnhanceConfig> | null = null;
const listeners = new Set<PromptEnhanceConfigListener>();

export function getCachedPromptEnhanceConfig(): PromptEnhanceConfig {
  return cachedConfig;
}

function publishPromptEnhanceConfig(config: PromptEnhanceConfig): PromptEnhanceConfig {
  cachedConfig = config;
  for (const listener of listeners) {
    try {
      listener(config);
    } catch {
      // A broken listener must not break config propagation.
    }
  }
  return config;
}

/** Loads the saved settings once (or forces a refresh) for the composer. */
export function loadPromptEnhanceConfig(force = false): Promise<PromptEnhanceConfig> {
  if (loadPromise && !force) return loadPromise;
  const api = window.electron?.promptEnhance;
  if (!api?.getConfig) return Promise.resolve(cachedConfig);
  const request = api.getConfig()
    .then(raw => publishPromptEnhanceConfig(normalizePromptEnhanceConfig(raw)))
    .catch(() => cachedConfig)
    .finally(() => {
      if (loadPromise === request) loadPromise = null;
    });
  loadPromise = request;
  return request;
}

export async function savePromptEnhanceConfig(
  update: PromptEnhanceConfigUpdate,
): Promise<PromptEnhanceConfig> {
  const api = window.electron?.promptEnhance;
  if (!api?.saveConfig) throw new Error('Prompt enhancement settings are unavailable.');
  const saved = normalizePromptEnhanceConfig(await api.saveConfig(update));
  return publishPromptEnhanceConfig(saved);
}

export function subscribePromptEnhanceConfig(listener: PromptEnhanceConfigListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
