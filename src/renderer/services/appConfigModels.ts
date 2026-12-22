import {
  buildModelThinkingConfig,
  DEFAULT_CUSTOM_MODEL_THINKING_LEVELS,
  LobsterAIRequestCapability,
  type ModelThinkingConfig,
  ModelThinkingLevel,
  ProviderAuthType,
  ProviderName,
  ProviderRegistry,
} from '../../shared/providers';
import {
  extractProviderHost,
  getProviderDisplayName,
  isCustomProvider,
  isUnnamedCustomProvider,
} from '../config';
import { store } from '../store';
import { setAvailableModels, setDefaultSelectedModel } from '../store/slices/modelSlice';
import type { ApiConfig } from './api';
import { apiService } from './api';
import { configService } from './config';
import { applyTypographyPreferences } from './typography';

export interface ProviderModelOption {
  id: string;
  name: string;
  provider?: string;
  providerKey?: string;
  providerHost?: string;
  isUnnamedCustomProvider?: boolean;
  openClawProviderId?: string;
  supportsImage?: boolean;
  supportsThinking?: boolean;
  thinkingConfig?: ModelThinkingConfig;
  requestCapabilities?: LobsterAIRequestCapability[];
  contextWindow?: number;
  maxTokens?: number;
}

/**
 * Applies the loaded app config to a renderer: typography, API client config,
 * and the provider models offered by model pickers. Shared by the main window
 * and the desktop companion's composer window.
 */
export function applyAppConfigToStore(log?: (label: string) => void): ProviderModelOption[] {
  const config = configService.getConfig();
  applyTypographyPreferences(config);
  const apiConfig: ApiConfig = {
    apiKey: config.api.key,
    baseUrl: config.api.baseUrl,
  };
  apiService.setConfig(apiConfig);

  const providerModels: ProviderModelOption[] = [];
  if (config.providers) {
    Object.entries(config.providers).forEach(([providerName, providerConfig]) => {
      if (providerConfig.enabled && providerConfig.models) {
        const openClawProviderId = ProviderRegistry.getOpenClawProviderIdForConfig(providerName, providerConfig);
        const customProvider = isCustomProvider(providerName);
        const providerHost = extractProviderHost(providerConfig.oauthBaseUrl || providerConfig.baseUrl);
        const unnamedCustomProvider = isUnnamedCustomProvider(providerName, providerConfig);
        if (providerName === ProviderName.Minimax && providerConfig.authType === ProviderAuthType.OAuth) {
          log?.('MiniMax OAuth provider resolved to OpenClaw minimax-portal');
        }
        providerConfig.models.forEach((model) => {
          const thinkingConfig = model.thinkingConfig
            ?? (customProvider && model.supportsThinking
              ? buildModelThinkingConfig(DEFAULT_CUSTOM_MODEL_THINKING_LEVELS, ModelThinkingLevel.High)
              : undefined);
          providerModels.push({
            id: model.id,
            name: model.name,
            provider: getProviderDisplayName(providerName, providerConfig),
            providerKey: providerName,
            ...(providerHost ? { providerHost } : {}),
            ...(unnamedCustomProvider ? { isUnnamedCustomProvider: true } : {}),
            openClawProviderId,
            supportsImage: model.supportsImage ?? false,
            supportsThinking: model.supportsThinking === true,
            ...(thinkingConfig ? { thinkingConfig } : {}),
            ...(model.requestCapabilities
              ? { requestCapabilities: model.requestCapabilities }
              : thinkingConfig
                ? { requestCapabilities: [LobsterAIRequestCapability.OptionsV1] }
                : {}),
            ...(model.contextWindow !== undefined ? { contextWindow: model.contextWindow } : {}),
            ...(model.maxTokens !== undefined ? { maxTokens: model.maxTokens } : {}),
          });
        });
      }
    });
  }
  store.dispatch(setAvailableModels(providerModels));
  if (providerModels.length > 0) {
    const allModels = store.getState().model.availableModels;
    const preferredModel = allModels.find(
      model => model.id === config.model.defaultModel
        && (!config.model.defaultModelProvider || model.providerKey === config.model.defaultModelProvider)
    ) ?? allModels[0];
    store.dispatch(setDefaultSelectedModel(preferredModel));
  }
  return providerModels;
}
