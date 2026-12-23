import {
  AdjustmentsHorizontalIcon,
  BoltIcon,
  ChartBarIcon,
  ClipboardDocumentListIcon,
  CodeBracketIcon,
  MagnifyingGlassIcon,
  PencilSquareIcon,
  SparklesIcon,
} from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import {
  PROMPT_ENHANCE_TEMPLATES,
  type PromptEnhanceConfig,
  PromptEnhanceDepth,
  PromptEnhanceOutputLanguage,
  PromptEnhanceSearchMode,
  PromptEnhanceTemplateId,
} from '../../shared/promptEnhance/config';
import { PROMPT_ENHANCE_LIMITS } from '../../shared/promptEnhance/constants';
import { i18nService } from '../services/i18n';
import {
  loadPromptEnhanceConfig,
  savePromptEnhanceConfig,
} from '../services/promptEnhanceConfig';
import {
  type RegisterSettingsDirtyGuard,
  SETTINGS_FORM_SAVED_RESET_MS,
  SettingsFormFooterMode,
  SettingsFormStatus,
} from './settings/settingsDirtyGuard';
import { SettingsFormFooter, SettingsFormStatusBadge } from './settings/SettingsFormFooter';
import {
  SettingsCard,
  SettingsItem,
  SettingsSection,
  SettingsSwitch,
} from './settings/SettingsLayout';
import SettingsSelect from './settings/SettingsSelect';
import { SETTINGS_META_TEXT } from './settings/settingsTypography';

const FIELD_CLASS =
  'block w-full rounded-xl border border-border bg-surface-inset px-3 py-2 text-xs text-foreground outline-none transition-colors placeholder:text-muted focus:border-primary focus:ring-2 focus:ring-primary/25 disabled:opacity-50';

const TEMPLATE_ICONS: Record<PromptEnhanceTemplateId, React.ComponentType<{ className?: string }>> = {
  [PromptEnhanceTemplateId.Balanced]: AdjustmentsHorizontalIcon,
  [PromptEnhanceTemplateId.Concise]: BoltIcon,
  [PromptEnhanceTemplateId.Detailed]: ClipboardDocumentListIcon,
  [PromptEnhanceTemplateId.Coding]: CodeBracketIcon,
  [PromptEnhanceTemplateId.Writing]: PencilSquareIcon,
  [PromptEnhanceTemplateId.Research]: MagnifyingGlassIcon,
  [PromptEnhanceTemplateId.Data]: ChartBarIcon,
  [PromptEnhanceTemplateId.Custom]: SparklesIcon,
};

const areConfigsEqual = (a: PromptEnhanceConfig, b: PromptEnhanceConfig): boolean => (
  a.enabled === b.enabled
  && a.template === b.template
  && a.depth === b.depth
  && a.searchMode === b.searchMode
  && a.language === b.language
  && a.customInstructions === b.customInstructions
);

interface PromptEnhanceSettingsProps {
  onRegisterDirtyGuard?: RegisterSettingsDirtyGuard;
}

export const PromptEnhanceSettings: React.FC<PromptEnhanceSettingsProps> = ({
  onRegisterDirtyGuard,
}) => {
  const [saved, setSaved] = useState<PromptEnhanceConfig | null>(null);
  const [draft, setDraft] = useState<PromptEnhanceConfig | null>(null);
  const [formStatus, setFormStatus] = useState<SettingsFormStatus>(SettingsFormStatus.Idle);
  const [saveError, setSaveError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const savedTimerRef = useRef<number | null>(null);

  const clearSavedTimer = useCallback(() => {
    if (savedTimerRef.current !== null) {
      window.clearTimeout(savedTimerRef.current);
      savedTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void loadPromptEnhanceConfig(true)
      .then((config) => {
        if (!mountedRef.current) return;
        setSaved(config);
        setDraft(config);
      })
      .catch(() => {
        // Bridge unavailable (old main process) — keep the section hidden.
      });
    return () => {
      mountedRef.current = false;
      clearSavedTimer();
    };
  }, [clearSavedTimer]);

  const updateDraft = useCallback((patch: Partial<PromptEnhanceConfig>) => {
    if (!draft) return;
    clearSavedTimer();
    const next = { ...draft, ...patch };
    setDraft(next);
    setSaveError(null);
    setFormStatus(saved && !areConfigsEqual(next, saved)
      ? SettingsFormStatus.Dirty
      : SettingsFormStatus.Idle);
  }, [clearSavedTimer, draft, saved]);

  const persistConfig = useCallback(async (candidate: PromptEnhanceConfig): Promise<boolean> => {
    clearSavedTimer();
    setFormStatus(SettingsFormStatus.Saving);
    setSaveError(null);
    try {
      const next = await savePromptEnhanceConfig(candidate);
      if (!mountedRef.current) return true;
      setSaved(next);
      setDraft(next);
      setFormStatus(SettingsFormStatus.Saved);
      savedTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) setFormStatus(SettingsFormStatus.Idle);
        savedTimerRef.current = null;
      }, SETTINGS_FORM_SAVED_RESET_MS);
      return true;
    } catch (error) {
      if (mountedRef.current) {
        setFormStatus(SettingsFormStatus.Error);
        setSaveError(error instanceof Error ? error.message : i18nService.t('failedToSaveSettings'));
      }
      return false;
    }
  }, [clearSavedTimer]);

  const handleDiscard = useCallback(() => {
    if (!saved) return;
    clearSavedTimer();
    setDraft(saved);
    setSaveError(null);
    setFormStatus(SettingsFormStatus.Idle);
  }, [clearSavedTimer, saved]);

  const handleSave = useCallback(async (): Promise<boolean> => {
    if (!draft) return true;
    return persistConfig(draft);
  }, [draft, persistConfig]);

  const dirty = Boolean(saved && draft && !areConfigsEqual(draft, saved));

  useEffect(() => {
    if (!onRegisterDirtyGuard) return;
    if (dirty) {
      onRegisterDirtyGuard({
        isDirty: true,
        canSave: true,
        save: handleSave,
        discard: handleDiscard,
      });
    } else {
      onRegisterDirtyGuard(null);
    }
    return () => {
      onRegisterDirtyGuard(null);
    };
  }, [dirty, handleDiscard, handleSave, onRegisterDirtyGuard]);

  if (!saved || !draft) return null;

  const isSaving = formStatus === SettingsFormStatus.Saving;
  const resolvedStatus: SettingsFormStatus = isSaving
    ? SettingsFormStatus.Saving
    : formStatus === SettingsFormStatus.Error
      ? SettingsFormStatus.Error
      : dirty
        ? SettingsFormStatus.Dirty
        : formStatus === SettingsFormStatus.Saved
          ? SettingsFormStatus.Saved
          : SettingsFormStatus.Idle;
  const showFooter = dirty || isSaving || formStatus === SettingsFormStatus.Error;
  const instructionLength = Array.from(draft.customInstructions).length;

  return (
    <SettingsSection
      icon={<SparklesIcon className="h-4 w-4 text-foreground" />}
      title={i18nService.t('promptEnhanceSettingsTitle')}
      description={i18nService.t('promptEnhanceSettingsDesc')}
      action={resolvedStatus === SettingsFormStatus.Idle
        ? null
        : <SettingsFormStatusBadge status={resolvedStatus} />}
    >
      <SettingsCard>
        <SettingsItem
          title={i18nService.t('promptEnhanceEnableLabel')}
          description={i18nService.t('promptEnhanceEnableDesc')}
          control={(
            <SettingsSwitch
              checked={draft.enabled}
              label={i18nService.t('promptEnhanceEnableLabel')}
              disabled={isSaving}
              onClick={() => {
                if (!isSaving) updateDraft({ enabled: !draft.enabled });
              }}
            />
          )}
        />

        {!draft.enabled && (
          <p className={`px-4 py-3 ${SETTINGS_META_TEXT} text-secondary`}>
            {i18nService.t('promptEnhanceDisabledHint')}
          </p>
        )}

        {draft.enabled && (
          <>
            <div className="space-y-3 px-4 py-4">
              <div>
                <h5 className="text-xs font-medium text-foreground">
                  {i18nService.t('promptEnhanceTemplateLabel')}
                </h5>
                <p className={`mt-0.5 ${SETTINGS_META_TEXT} text-secondary`}>
                  {i18nService.t('promptEnhanceTemplateHint')}
                </p>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {PROMPT_ENHANCE_TEMPLATES.map((template) => {
                  const selected = draft.template === template.id;
                  const TemplateIcon = TEMPLATE_ICONS[template.id];
                  return (
                    <button
                      key={template.id}
                      type="button"
                      aria-pressed={selected}
                      disabled={isSaving}
                      onClick={() => updateDraft({ template: template.id })}
                      className={`group flex h-full items-start gap-2.5 rounded-xl border p-3 text-left transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-50 ${
                        selected
                          ? 'border-primary bg-primary/[0.07] ring-1 ring-inset ring-primary/15'
                          : 'border-border bg-surface hover:border-foreground/15 hover:bg-surface-raised'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition-colors ${
                          selected
                            ? 'border-primary/25 bg-primary/10 text-primary'
                            : 'border-border/70 bg-surface-raised/70 text-secondary group-hover:text-foreground'
                        }`}
                      >
                        <TemplateIcon className="h-4 w-4" />
                      </span>
                      <span className="min-w-0">
                        <span className={`block text-xs font-medium ${selected ? 'text-primary' : 'text-foreground'}`}>
                          {i18nService.t(template.nameKey)}
                        </span>
                        <span className={`mt-1 block ${SETTINGS_META_TEXT} text-secondary`}>
                          {i18nService.t(template.descriptionKey)}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <SettingsItem
              title={i18nService.t('promptEnhanceDepthLabel')}
              description={i18nService.t('promptEnhanceDepthHint')}
              control={(
                <SettingsSelect
                  ariaLabel={i18nService.t('promptEnhanceDepthLabel')}
                  value={draft.depth}
                  disabled={isSaving}
                  onChange={nextValue => updateDraft({ depth: nextValue as PromptEnhanceDepth })}
                  options={[
                    { value: PromptEnhanceDepth.Concise, label: i18nService.t('promptEnhanceDepthConcise') },
                    { value: PromptEnhanceDepth.Balanced, label: i18nService.t('promptEnhanceDepthBalanced') },
                    { value: PromptEnhanceDepth.Detailed, label: i18nService.t('promptEnhanceDepthDetailed') },
                  ]}
                />
              )}
            />

            <SettingsItem
              title={i18nService.t('promptEnhanceSearchLabel')}
              description={i18nService.t('promptEnhanceSearchHint')}
              control={(
                <SettingsSelect
                  ariaLabel={i18nService.t('promptEnhanceSearchLabel')}
                  value={draft.searchMode}
                  disabled={isSaving}
                  onChange={nextValue => updateDraft({ searchMode: nextValue as PromptEnhanceSearchMode })}
                  options={[
                    { value: PromptEnhanceSearchMode.Auto, label: i18nService.t('promptEnhanceSearchAuto') },
                    { value: PromptEnhanceSearchMode.Always, label: i18nService.t('promptEnhanceSearchAlways') },
                    { value: PromptEnhanceSearchMode.Never, label: i18nService.t('promptEnhanceSearchNever') },
                  ]}
                />
              )}
            />

            <SettingsItem
              title={i18nService.t('promptEnhanceLanguageLabel')}
              description={i18nService.t('promptEnhanceLanguageHint')}
              control={(
                <SettingsSelect
                  ariaLabel={i18nService.t('promptEnhanceLanguageLabel')}
                  value={draft.language}
                  disabled={isSaving}
                  onChange={nextValue => updateDraft({ language: nextValue as PromptEnhanceOutputLanguage })}
                  options={[
                    { value: PromptEnhanceOutputLanguage.Auto, label: i18nService.t('promptEnhanceLanguageAuto') },
                    { value: PromptEnhanceOutputLanguage.Zh, label: i18nService.t('promptEnhanceLanguageZh') },
                    { value: PromptEnhanceOutputLanguage.En, label: i18nService.t('promptEnhanceLanguageEn') },
                  ]}
                />
              )}
            />

            <div className="space-y-1.5 px-4 py-3.5">
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="prompt-enhance-custom-instructions" className="text-xs font-medium text-foreground">
                  {i18nService.t('promptEnhanceCustomInstructionsLabel')}
                </label>
                <span className={`${SETTINGS_META_TEXT} tabular-nums text-secondary`}>
                  {instructionLength}/{PROMPT_ENHANCE_LIMITS.MaxCustomInstructionsChars}
                </span>
              </div>
              <textarea
                id="prompt-enhance-custom-instructions"
                rows={4}
                maxLength={PROMPT_ENHANCE_LIMITS.MaxCustomInstructionsChars}
                disabled={isSaving}
                value={draft.customInstructions}
                placeholder={i18nService.t('promptEnhanceCustomInstructionsPlaceholder')}
                onChange={event => updateDraft({ customInstructions: event.target.value })}
                className={`${FIELD_CLASS} resize-y leading-5`}
              />
              <p className={`${SETTINGS_META_TEXT} text-secondary`}>
                {i18nService.t('promptEnhanceCustomInstructionsHint')}
              </p>
              {draft.template === PromptEnhanceTemplateId.Custom && !draft.customInstructions.trim() && (
                <p className={`${SETTINGS_META_TEXT} text-warning`}>
                  {i18nService.t('promptEnhanceCustomTemplateEmptyHint')}
                </p>
              )}
            </div>
          </>
        )}

        {showFooter && (
          <div className="px-4 py-3">
            <SettingsFormFooter
              status={resolvedStatus}
              mode={SettingsFormFooterMode.DirtyBar}
              canSave={dirty}
              errorMessage={saveError}
              onSave={handleSave}
              onDiscard={handleDiscard}
            />
          </div>
        )}
      </SettingsCard>

      <p className={`px-1 ${SETTINGS_META_TEXT} text-secondary`}>
        {i18nService.t('promptEnhanceSettingsFootnote')}
      </p>
    </SettingsSection>
  );
};

export default PromptEnhanceSettings;
