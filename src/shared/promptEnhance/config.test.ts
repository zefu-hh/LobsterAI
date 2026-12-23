import { describe, expect, test } from 'vitest';

import {
  applyPromptEnhanceConfigUpdate,
  DEFAULT_PROMPT_ENHANCE_CONFIG,
  getPromptEnhanceTemplate,
  normalizePromptEnhanceConfig,
  PROMPT_ENHANCE_TEMPLATES,
  PromptEnhanceDepth,
  PromptEnhanceOutputLanguage,
  PromptEnhanceSearchMode,
  PromptEnhanceTemplateId,
} from './config';
import { PROMPT_ENHANCE_LIMITS } from './constants';

describe('prompt enhance config', () => {
  test('normalizes missing or invalid values to defaults', () => {
    expect(normalizePromptEnhanceConfig(undefined)).toEqual(DEFAULT_PROMPT_ENHANCE_CONFIG);
    expect(normalizePromptEnhanceConfig('not-an-object')).toEqual(DEFAULT_PROMPT_ENHANCE_CONFIG);
    expect(normalizePromptEnhanceConfig({
      enabled: 'yes',
      template: 'unknown',
      depth: 'huge',
      searchMode: 'sometimes',
      language: 'fr',
      customInstructions: 42,
    })).toEqual(DEFAULT_PROMPT_ENHANCE_CONFIG);
  });

  test('keeps valid values and clamps extra instructions', () => {
    const long = '指令'.repeat(PROMPT_ENHANCE_LIMITS.MaxCustomInstructionsChars);
    const normalized = normalizePromptEnhanceConfig({
      enabled: false,
      template: PromptEnhanceTemplateId.Coding,
      depth: PromptEnhanceDepth.Detailed,
      searchMode: PromptEnhanceSearchMode.Always,
      language: PromptEnhanceOutputLanguage.En,
      customInstructions: `  ${long}  `,
    });
    expect(normalized.enabled).toBe(false);
    expect(normalized.template).toBe(PromptEnhanceTemplateId.Coding);
    expect(normalized.depth).toBe(PromptEnhanceDepth.Detailed);
    expect(normalized.searchMode).toBe(PromptEnhanceSearchMode.Always);
    expect(normalized.language).toBe(PromptEnhanceOutputLanguage.En);
    expect(Array.from(normalized.customInstructions)).toHaveLength(
      PROMPT_ENHANCE_LIMITS.MaxCustomInstructionsChars,
    );
  });

  test('applies only valid fields from an update', () => {
    const base = normalizePromptEnhanceConfig({
      template: PromptEnhanceTemplateId.Writing,
      depth: PromptEnhanceDepth.Detailed,
    });
    const next = applyPromptEnhanceConfigUpdate(base, {
      enabled: false,
      template: 'bogus',
      searchMode: PromptEnhanceSearchMode.Never,
      language: 'xx',
      customInstructions: 'keep numbers',
    });
    expect(next).toEqual({
      ...base,
      enabled: false,
      searchMode: PromptEnhanceSearchMode.Never,
      customInstructions: 'keep numbers',
    });
    expect(applyPromptEnhanceConfigUpdate(next, null)).toEqual(next);
  });

  test('exposes templates with unique ids and a fallback lookup', () => {
    const ids = PROMPT_ENHANCE_TEMPLATES.map(template => template.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(getPromptEnhanceTemplate(PromptEnhanceTemplateId.Research).instruction)
      .toContain('research');
    expect(getPromptEnhanceTemplate(undefined).id).toBe(PromptEnhanceTemplateId.Balanced);
    expect(getPromptEnhanceTemplate('missing' as PromptEnhanceTemplateId).id)
      .toBe(PromptEnhanceTemplateId.Balanced);
  });
});
