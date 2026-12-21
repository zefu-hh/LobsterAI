import {
  CheckCircleIcon,
  ExclamationCircleIcon,
  PencilSquareIcon,
  PlusIcon,
  TrashIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import { MediaType } from '../../../shared/media/defaultPolicy';
import {
  ARK_AGENT_PLAN_BASE_URL,
  ARK_DEFAULT_BASE_URL,
  createDefaultLocalMediaModels,
  type LocalMediaModelEntry,
  type LocalMediaModelsConfig,
  LocalMediaProvider,
} from '../../../shared/media/localModels';
import { i18nService } from '../../services/i18n';
import Modal from '../common/Modal';
import {
  SETTINGS_DESCRIPTION_TEXT,
  SETTINGS_META_TEXT,
  SETTINGS_SECTION_TITLE_TEXT,
} from './settingsTypography';

const INPUT_CLASS = 'block w-full rounded-xl border border-border bg-surface-inset px-3 py-2 text-xs text-foreground placeholder:text-muted focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary/30';
const LABEL_CLASS = 'mb-1 block text-xs font-medium text-foreground';

type StatusState = {
  kind: 'ok' | 'error';
  key?: string;
  detail?: string;
};

let entrySequence = 0;
const nextEntryId = (): string => {
  entrySequence += 1;
  return `local-${Date.now().toString(36)}-${entrySequence}`;
};

const newEntry = (mediaType: MediaType): LocalMediaModelEntry => ({
  id: nextEntryId(),
  label: '',
  provider: LocalMediaProvider.VolcengineArk,
  mediaType,
  modelId: '',
  baseUrl: ARK_DEFAULT_BASE_URL,
  apiKey: '',
  enabled: true,
  ...(mediaType === MediaType.Image
    ? { defaultSize: '2K' }
    : { defaultResolution: '1080p', defaultDurationSeconds: 5 }),
  watermark: false,
});

const getEntryDisplayName = (entry: LocalMediaModelEntry): string => (
  entry.label.trim() || entry.modelId.trim() || i18nService.t('localMediaUntitledModel')
);

interface LocalMediaModelsSectionProps {
  onConfigChange?: (config: LocalMediaModelsConfig) => void;
}

const LocalMediaModelsSection: React.FC<LocalMediaModelsSectionProps> = ({ onConfigChange }) => {
  const [config, setConfig] = useState<LocalMediaModelsConfig>(createDefaultLocalMediaModels);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<StatusState | null>(null);
  const [editor, setEditor] = useState<{
    draft: LocalMediaModelEntry;
    isNew: boolean;
    makeDefault: boolean;
  } | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const sectionRef = useRef<HTMLDivElement>(null);
  const [modalPortalContainer, setModalPortalContainer] = useState<HTMLElement | null>(null);

  useEffect(() => {
    if (loading) return;
    setModalPortalContainer(sectionRef.current?.closest<HTMLElement>('[data-skin-settings="true"]') ?? null);
  }, [loading]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const result = await window.electron?.media?.getLocalModels?.();
        if (cancelled) return;
        if (result?.success && result.config) {
          setConfig(result.config);
          onConfigChange?.(result.config);
        } else if (result?.error) {
          setStatus({ kind: 'error', detail: result.error });
        }
      } catch (error) {
        if (!cancelled) {
          setStatus({
            kind: 'error',
            key: 'localMediaLoadFailed',
            detail: error instanceof Error ? error.message : undefined,
          });
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [onConfigChange]);

  const persist = useCallback(async (next: LocalMediaModelsConfig): Promise<boolean> => {
    setConfig(next);
    setSaving(true);
    try {
      const result = await window.electron?.media?.saveLocalModels?.(next);
      if (result?.success && result.config) {
        setConfig(result.config);
        onConfigChange?.(result.config);
        setStatus({ kind: 'ok', key: 'localMediaSaved' });
        return true;
      }
      setStatus({ kind: 'error', key: 'localMediaSaveFailed', detail: result?.error });
      return false;
    } catch (error) {
      setStatus({
        kind: 'error',
        key: 'localMediaSaveFailed',
        detail: error instanceof Error ? error.message : undefined,
      });
      return false;
    } finally {
      setSaving(false);
    }
  }, [onConfigChange]);

  const openAddEditor = (mediaType: MediaType = MediaType.Image) => {
    const hasDefault = mediaType === MediaType.Image
      ? Boolean(config.imageModelId)
      : Boolean(config.videoModelId);
    setEditorError(null);
    setEditor({
      draft: newEntry(mediaType),
      isNew: true,
      makeDefault: !hasDefault,
    });
  };

  const openEditEditor = (entry: LocalMediaModelEntry) => {
    const isDefault = entry.mediaType === MediaType.Image
      ? config.imageModelId === entry.id
      : config.videoModelId === entry.id;
    setEditorError(null);
    setEditor({ draft: { ...entry }, isNew: false, makeDefault: isDefault });
  };

  const closeEditor = () => {
    if (saving) return;
    setEditor(null);
    setEditorError(null);
  };

  const saveEditor = async () => {
    if (!editor || saving) return;
    const draft = editor.draft;
    const modelId = draft.modelId.trim();
    if (!modelId) {
      setEditorError(i18nService.t('localMediaModelIdRequired'));
      return;
    }
    const label = draft.label.trim() || modelId;
    const baseUrl = draft.baseUrl.trim() || ARK_DEFAULT_BASE_URL;
    const apiKey = draft.apiKey.trim();
    const nextEntry: LocalMediaModelEntry = {
      id: draft.id,
      label,
      provider: draft.provider,
      mediaType: draft.mediaType,
      modelId,
      baseUrl,
      apiKey,
      enabled: draft.enabled,
      watermark: draft.watermark,
      ...(draft.extraParams ? { extraParams: draft.extraParams } : {}),
      ...(draft.mediaType === MediaType.Image
        ? { defaultSize: draft.defaultSize?.trim() || '2K' }
        : {
          defaultResolution: draft.defaultResolution?.trim() || '1080p',
          defaultDurationSeconds: draft.defaultDurationSeconds && draft.defaultDurationSeconds > 0
            ? draft.defaultDurationSeconds
            : 5,
        }),
    };

    const existing = config.models.find(entry => entry.id === nextEntry.id);
    const models = editor.isNew
      ? [...config.models, nextEntry]
      : config.models.map(entry => (entry.id === nextEntry.id ? nextEntry : entry));

    let imageModelId = config.imageModelId;
    let videoModelId = config.videoModelId;
    if (existing && existing.mediaType !== nextEntry.mediaType) {
      if (imageModelId === existing.id) imageModelId = undefined;
      if (videoModelId === existing.id) videoModelId = undefined;
    }
    if (nextEntry.mediaType === MediaType.Image) {
      if (editor.makeDefault || !imageModelId || !models.some(m => m.mediaType === MediaType.Image && m.id === imageModelId)) {
        imageModelId = editor.makeDefault ? nextEntry.id : (imageModelId ?? models.find(m => m.mediaType === MediaType.Image)?.id);
      }
      if (!models.some(m => m.mediaType === MediaType.Image && m.id === imageModelId)) {
        imageModelId = models.find(m => m.mediaType === MediaType.Image)?.id;
      }
    } else {
      if (editor.makeDefault || !videoModelId || !models.some(m => m.mediaType === MediaType.Video && m.id === videoModelId)) {
        videoModelId = editor.makeDefault ? nextEntry.id : (videoModelId ?? models.find(m => m.mediaType === MediaType.Video)?.id);
      }
      if (!models.some(m => m.mediaType === MediaType.Video && m.id === videoModelId)) {
        videoModelId = models.find(m => m.mediaType === MediaType.Video)?.id;
      }
    }
    if (!models.some(m => m.mediaType === MediaType.Image && m.id === imageModelId)) {
      imageModelId = models.find(m => m.mediaType === MediaType.Image)?.id;
    }
    if (!models.some(m => m.mediaType === MediaType.Video && m.id === videoModelId)) {
      videoModelId = models.find(m => m.mediaType === MediaType.Video)?.id;
    }

    const saved = await persist({ ...config, models, imageModelId, videoModelId });
    if (saved) closeEditor();
  };

  const removeEntry = (entryToRemove: LocalMediaModelEntry) => {
    const models = config.models.filter(entry => entry.id !== entryToRemove.id);
    const imageModelId = config.imageModelId === entryToRemove.id
      ? models.find(entry => entry.mediaType === MediaType.Image)?.id
      : config.imageModelId;
    const videoModelId = config.videoModelId === entryToRemove.id
      ? models.find(entry => entry.mediaType === MediaType.Video)?.id
      : config.videoModelId;
    void persist({ ...config, models, imageModelId, videoModelId });
  };

  const selectEntry = (entry: LocalMediaModelEntry) => {
    const isDefault = entry.mediaType === MediaType.Image
      ? config.imageModelId === entry.id
      : config.videoModelId === entry.id;
    if (isDefault) return;
    void persist({
      ...config,
      ...(entry.mediaType === MediaType.Image
        ? { imageModelId: entry.id }
        : { videoModelId: entry.id }),
    });
  };

  if (loading) {
    return <div className={SETTINGS_DESCRIPTION_TEXT}>{i18nService.t('localMediaLoading')}</div>;
  }

  const statusText = status
    ? `${status.key ? i18nService.t(status.key) : ''}${status.detail ? `${status.key ? ': ' : ''}${status.detail}` : ''}`
    : '';
  const isDraftImage = editor?.draft.mediaType === MediaType.Image;

  return (
    <div ref={sectionRef} className="space-y-4">
      <div>
        <h3 className={`${SETTINGS_SECTION_TITLE_TEXT} font-semibold text-foreground`}>
          {i18nService.t('localMediaModelsTitle')}
        </h3>
        <p className={`mt-1 ${SETTINGS_DESCRIPTION_TEXT}`}>
          {i18nService.t('localMediaModelsDescription')}
        </p>
      </div>

      {status && (
        <div className={`flex items-center gap-2 rounded-md px-3 py-2 text-[12px] ${status.kind === 'ok' ? 'bg-success/10 text-success' : 'bg-danger/10 text-danger'}`}>
          {status.kind === 'ok'
            ? <CheckCircleIcon className="h-4 w-4" />
            : <ExclamationCircleIcon className="h-4 w-4" />}
          <span>{statusText}</span>
        </div>
      )}

      <div>
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <h3 className="flex items-baseline gap-1.5 text-xs font-medium text-foreground">
            {i18nService.t('localMediaListTitle')}
            <span className="font-normal text-muted">({config.models.length})</span>
          </h3>
          <button
            type="button"
            onClick={() => openAddEditor(MediaType.Image)}
            className="inline-flex items-center gap-0.5 rounded-lg px-2 py-0.5 text-xs text-secondary hover:bg-surface-raised hover:text-foreground transition-colors"
          >
            <PlusIcon className="h-3.5 w-3.5" />
            {i18nService.t('localMediaAddModel')}
          </button>
        </div>

        <div className="space-y-1.5">
          {config.models.map(entry => {
            const isDefault = entry.mediaType === MediaType.Image
              ? config.imageModelId === entry.id
              : config.videoModelId === entry.id;
            const hasKey = Boolean(entry.apiKey.trim());
            return (
              <div
                key={entry.id}
                className="group rounded-xl border border-border bg-surface p-2 transition-colors hover:border-foreground/25"
              >
                <div className="flex min-w-0 items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={isDefault}
                      aria-label={entry.mediaType === MediaType.Image
                        ? i18nService.t('localMediaSetDefaultImage')
                        : i18nService.t('localMediaSetDefaultVideo')}
                      title={entry.mediaType === MediaType.Image
                        ? i18nService.t('localMediaSetDefaultImage')
                        : i18nService.t('localMediaSetDefaultVideo')}
                      onClick={() => selectEntry(entry)}
                      className={`h-2.5 w-2.5 shrink-0 rounded-full border transition-colors ${
                        isDefault
                          ? 'border-green-500 bg-green-500'
                          : 'border-border bg-transparent hover:border-primary'
                      } ${entry.enabled ? '' : 'opacity-60'}`}
                    />
                    <div className="min-w-0">
                      <div className={`truncate font-medium text-foreground ${SETTINGS_DESCRIPTION_TEXT}`}>
                        {getEntryDisplayName(entry)}
                      </div>
                      <div className={`truncate text-secondary ${SETTINGS_META_TEXT}`}>
                        {entry.modelId || '-'}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {entry.mediaType === MediaType.Image ? (
                      <>
                        <span className={`rounded-md bg-surface-raised px-1.5 py-0.5 text-secondary ${SETTINGS_META_TEXT}`}>
                          {i18nService.t('mediaImage')}
                        </span>
                        {entry.defaultSize && (
                          <span className={`rounded-md bg-surface-raised px-1.5 py-0.5 text-secondary ${SETTINGS_META_TEXT}`}>
                            {entry.defaultSize}
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <span className={`rounded-md bg-surface-raised px-1.5 py-0.5 text-secondary ${SETTINGS_META_TEXT}`}>
                          {i18nService.t('mediaVideo')}
                        </span>
                        {entry.defaultResolution && (
                          <span className={`rounded-md bg-surface-raised px-1.5 py-0.5 text-secondary ${SETTINGS_META_TEXT}`}>
                            {entry.defaultResolution}
                          </span>
                        )}
                        {entry.defaultDurationSeconds && (
                          <span className={`rounded-md bg-surface-raised px-1.5 py-0.5 text-secondary ${SETTINGS_META_TEXT}`}>
                            {entry.defaultDurationSeconds}s
                          </span>
                        )}
                      </>
                    )}
                    {isDefault && (
                      <span className={`rounded-md bg-primary/10 px-1.5 py-0.5 font-medium text-primary ${SETTINGS_META_TEXT}`}>
                        {i18nService.t('localMediaDefaultBadge')}
                      </span>
                    )}
                    {!entry.enabled && (
                      <span className={`rounded-md bg-surface-raised px-1.5 py-0.5 text-secondary ${SETTINGS_META_TEXT}`}>
                        {i18nService.t('localMediaDisabled')}
                      </span>
                    )}
                    {!hasKey && (
                      <span className={`rounded-md bg-red-500/10 px-1.5 py-0.5 text-red-500 ${SETTINGS_META_TEXT}`}>
                        {i18nService.t('localMediaKeyMissing')}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => openEditEditor(entry)}
                      aria-label={i18nService.t('localMediaEditModel')}
                      title={i18nService.t('localMediaEditModel')}
                      className="p-0.5 text-secondary opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                    >
                      <PencilSquareIcon className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeEntry(entry)}
                      disabled={saving}
                      aria-label={i18nService.t('deleteCustomProvider')}
                      title={i18nService.t('deleteCustomProvider')}
                      className="p-0.5 text-secondary opacity-0 transition-opacity hover:text-red-500 focus-visible:opacity-100 group-hover:opacity-100 disabled:opacity-40"
                    >
                      <TrashIcon className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}

          {config.models.length === 0 && (
            <div className="rounded-xl border border-dashed border-border bg-surface px-3 py-4 text-center">
              <p className="text-xs font-medium text-foreground">
                {i18nService.t('localMediaNoModels')}
              </p>
              <p className={`mt-1 ${SETTINGS_META_TEXT} text-secondary`}>
                {i18nService.t('localMediaPickerEmptyHint')}
              </p>
              <button
                type="button"
                onClick={() => openAddEditor(MediaType.Image)}
                className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-action px-3 py-1.5 text-xs font-medium text-action-foreground transition-colors hover:bg-action-hover active:scale-[0.98]"
              >
                <PlusIcon className="h-3.5 w-3.5" />
                {i18nService.t('localMediaAddModel')}
              </button>
            </div>
          )}
        </div>
      </div>

      {editor && (
        <Modal
          onClose={closeEditor}
          onEscape={closeEditor}
          portalContainer={modalPortalContainer}
          overlayClassName={modalPortalContainer
            ? 'absolute inset-0 z-30 flex items-center justify-center rounded-2xl bg-background/90 px-4 py-4 backdrop-blur-[2px]'
            : 'fixed inset-0 z-50 flex items-center justify-center bg-background/90 px-4 py-4 backdrop-blur-[2px]'}
          className="flex max-h-full min-h-0 w-full max-w-md flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-modal"
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void saveEditor();
            }}
            className="flex min-h-0 flex-1 flex-col"
          >
            <div className="flex shrink-0 items-center justify-between px-4 pb-3 pt-4">
              <h4 className="text-sm font-semibold text-foreground">
                {editor.isNew
                  ? i18nService.t('localMediaAddModelTitle')
                  : i18nService.t('localMediaEditModel')}
              </h4>
              <button
                type="button"
                onClick={closeEditor}
                aria-label={i18nService.t('close')}
                className="rounded-md p-1 text-secondary hover:bg-surface-raised hover:text-foreground"
              >
                <XMarkIcon className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-4 pb-4 [scrollbar-gutter:stable]">
              {editorError && (
                <p role="alert" className="rounded-xl border border-red-500/25 bg-red-500/10 px-2.5 py-2 text-xs text-red-600 dark:text-red-400">
                  {editorError}
                </p>
              )}

              <div>
                <span className={LABEL_CLASS}>{i18nService.t('localMediaModelType')}</span>
                <div className="flex gap-2">
                  {[MediaType.Image, MediaType.Video].map(type => (
                    <button
                      key={type}
                      type="button"
                      onClick={() => setEditor(current => current ? {
                        ...current,
                        draft: {
                          ...current.draft,
                          mediaType: type,
                          ...(type === MediaType.Image
                            ? { defaultSize: current.draft.defaultSize || '2K', defaultResolution: undefined, defaultDurationSeconds: undefined }
                            : { defaultResolution: current.draft.defaultResolution || '1080p', defaultDurationSeconds: current.draft.defaultDurationSeconds || 5, defaultSize: undefined }),
                        },
                      } : current)}
                      className={`flex-1 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors ${
                        editor.draft.mediaType === type
                          ? 'border-primary/40 bg-primary-muted text-primary'
                          : 'border-border bg-surface text-secondary hover:bg-surface-raised hover:text-foreground'
                      }`}
                    >
                      {i18nService.t(type === MediaType.Image ? 'mediaImage' : 'mediaVideo')}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="local-media-label" className={LABEL_CLASS}>
                    {i18nService.t('localMediaDisplayName')}
                  </label>
                  <input
                    id="local-media-label"
                    className={INPUT_CLASS}
                    value={editor.draft.label}
                    onChange={event => setEditor(current => current ? {
                      ...current,
                      draft: { ...current.draft, label: event.target.value },
                    } : current)}
                    placeholder="Doubao Seedream 5.5"
                  />
                </div>
                <div>
                  <label htmlFor="local-media-model-id" className={LABEL_CLASS}>
                    {i18nService.t('localMediaModelId')}
                    <span className="ml-0.5 text-red-500">*</span>
                  </label>
                  <input
                    id="local-media-model-id"
                    autoFocus
                    className={`${INPUT_CLASS} font-mono`}
                    value={editor.draft.modelId}
                    onChange={event => {
                      setEditorError(null);
                      setEditor(current => current ? {
                        ...current,
                        draft: { ...current.draft, modelId: event.target.value },
                      } : current);
                    }}
                    placeholder="doubao-seedream-5-5-260628"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="local-media-base-url" className={LABEL_CLASS}>
                  {i18nService.t('localMediaBaseUrl')}
                </label>
                <input
                  id="local-media-base-url"
                  className={INPUT_CLASS}
                  value={editor.draft.baseUrl}
                  onChange={event => setEditor(current => current ? {
                    ...current,
                    draft: { ...current.draft, baseUrl: event.target.value },
                  } : current)}
                  placeholder={ARK_DEFAULT_BASE_URL}
                />
                <p className={`mt-1 ${SETTINGS_META_TEXT} text-muted`}>
                  {i18nService.t('localMediaBaseUrlHint')
                    .replace('{payg}', ARK_DEFAULT_BASE_URL)
                    .replace('{plan}', ARK_AGENT_PLAN_BASE_URL)}
                </p>
              </div>

              <div>
                <label htmlFor="local-media-api-key" className={LABEL_CLASS}>
                  {i18nService.t('localMediaApiKey')}
                </label>
                <input
                  id="local-media-api-key"
                  className={`${INPUT_CLASS} font-mono`}
                  type="password"
                  value={editor.draft.apiKey}
                  onChange={event => setEditor(current => current ? {
                    ...current,
                    draft: { ...current.draft, apiKey: event.target.value },
                  } : current)}
                  placeholder="ARK API Key"
                  autoComplete="off"
                />
                <p className={`mt-1 ${SETTINGS_META_TEXT} text-muted`}>
                  {i18nService.t('localMediaApiKeyHint')}
                </p>
              </div>

              {isDraftImage ? (
                <div>
                  <label htmlFor="local-media-default-size" className={LABEL_CLASS}>
                    {i18nService.t('localMediaDefaultSize')}
                  </label>
                  <input
                    id="local-media-default-size"
                    className={INPUT_CLASS}
                    value={editor.draft.defaultSize ?? ''}
                    onChange={event => setEditor(current => current ? {
                      ...current,
                      draft: { ...current.draft, defaultSize: event.target.value },
                    } : current)}
                    placeholder="2K / 1.5K / 1K / 2048x2048"
                  />
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="local-media-default-resolution" className={LABEL_CLASS}>
                      {i18nService.t('localMediaDefaultResolution')}
                    </label>
                    <input
                      id="local-media-default-resolution"
                      className={INPUT_CLASS}
                      value={editor.draft.defaultResolution ?? ''}
                      onChange={event => setEditor(current => current ? {
                        ...current,
                        draft: { ...current.draft, defaultResolution: event.target.value },
                      } : current)}
                      placeholder="1080p / 720p"
                    />
                  </div>
                  <div>
                    <label htmlFor="local-media-default-duration" className={LABEL_CLASS}>
                      {i18nService.t('localMediaDefaultDuration')}
                    </label>
                    <input
                      id="local-media-default-duration"
                      className={INPUT_CLASS}
                      type="number"
                      min={1}
                      max={60}
                      value={editor.draft.defaultDurationSeconds ?? 5}
                      onChange={event => setEditor(current => current ? {
                        ...current,
                        draft: { ...current.draft, defaultDurationSeconds: Number(event.target.value) || undefined },
                      } : current)}
                    />
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-4">
                <label className="flex items-center gap-1.5 text-xs text-secondary">
                  <input
                    type="checkbox"
                    checked={editor.draft.enabled}
                    onChange={event => setEditor(current => current ? {
                      ...current,
                      draft: { ...current.draft, enabled: event.target.checked },
                    } : current)}
                  />
                  {i18nService.t('localMediaEnabled')}
                </label>
                <label className="flex items-center gap-1.5 text-xs text-secondary">
                  <input
                    type="checkbox"
                    checked={editor.draft.watermark === true}
                    onChange={event => setEditor(current => current ? {
                      ...current,
                      draft: { ...current.draft, watermark: event.target.checked },
                    } : current)}
                  />
                  {i18nService.t('localMediaProviderWatermark')}
                </label>
                <label className="flex items-center gap-1.5 text-xs text-secondary">
                  <input
                    type="checkbox"
                    checked={editor.makeDefault}
                    onChange={event => setEditor(current => current ? {
                      ...current,
                      makeDefault: event.target.checked,
                    } : current)}
                  />
                  {i18nService.t(editor.draft.mediaType === MediaType.Image
                    ? 'localMediaSetDefaultImage'
                    : 'localMediaSetDefaultVideo')}
                </label>
              </div>
            </div>

            <div className="flex shrink-0 justify-end space-x-2 border-t border-border bg-background px-4 py-3">
              <button
                type="button"
                onClick={closeEditor}
                disabled={saving}
                className="rounded-xl border border-border px-3 py-1.5 text-xs text-foreground transition-colors hover:bg-surface-raised disabled:opacity-50"
              >
                {i18nService.t('cancel')}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-xl bg-action px-3 py-1.5 text-xs font-medium text-action-foreground transition-colors hover:bg-action-hover active:scale-[0.98] disabled:opacity-50"
              >
                {i18nService.t('localMediaSave')}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
};

export default LocalMediaModelsSection;
