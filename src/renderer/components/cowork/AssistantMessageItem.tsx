import './assistantMessageMeta.css';

import { ClockIcon, EllipsisHorizontalIcon, TrashIcon } from '@heroicons/react/24/outline';
import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { stripAssistantImageDiagnostic } from '../../../shared/cowork/assistantImageDiagnostic';
import {
  type CoworkGoal,
  formatCoworkGoalCompletionDuration,
} from '../../../shared/cowork/goal';
import {
  COWORK_SELECTED_TEXT_MAX_COMMENT_CHARS,
  type CoworkSelectedTextSnippet,
} from '../../../shared/cowork/selectedText';
import { ModelPresetId, parseModelPresetId } from '../../../shared/modelPresets/constants';
import { i18nService } from '../../services/i18n';
import type { CoworkMessage, CoworkMessageMetadata } from '../../types/cowork';
import { formatMessageDateTime, formatMessageShortDateTime } from '../../utils/tokenFormat';
import BalancedModelIcon from '../icons/BalancedModelIcon';
import GoalIcon from '../icons/GoalIcon';
import MessageForkIcon from '../icons/MessageForkIcon';
import MarkdownContent from '../MarkdownContent';
import { reportConversationMessageAction } from './conversationAnalytics';
import ImagePreviewModal, { type ImagePreviewSource } from './ImagePreviewModal';
import {
  collectMarkdownPreviewGallery,
  type ImagePreviewGalleryState,
} from './imagePreviewNavigation';
import { MessageActionButton, MessageCopyButton } from './MessageActionButton';
import {
  getMessageModelLabel,
  getMessageModelLabelParts,
  MEDIA_TOKEN_DISPLAY_RE,
} from './messageDisplayUtils';
import MessageSpeechButton from './messageSpeech/MessageSpeechButton';
import { resolveFixedPopoverPlacement, resolvePopoverBoundaryBounds } from './popoverPlacement';
import ProposedPlanBlock from './ProposedPlanBlock';
import { parseProposedPlanBlock } from './proposedPlanParser';
import {
  PENDING_SELECTED_TEXT_ANNOTATION_ID,
  resolveSelectedTextAnnotationRange,
} from './selectedTextAnnotations';

export { MessageCopyButton as CopyButton } from './MessageActionButton';

// Stays on one line: a narrow column shortens the date (assistantMessageMeta.css),
// then the model inside the parentheses gives way; nothing wraps.
// Every visible gap in the row is 12px: clickable items (usage chip, action
// buttons) cancel their hover padding with a matching negative margin, and the
// 26px action buttons around 14px icons leave the same 12px between icons.
export const MESSAGE_META_CLASS_NAME = 'cowork-message-meta mt-1 flex min-w-0 items-center gap-3 whitespace-nowrap text-[12px] font-normal leading-5 text-secondary select-none';
const MESSAGE_META_ACTION_CLASS_NAME = 'inline-flex h-[26px] w-[26px] shrink-0 items-center justify-center [&>svg]:h-3.5 [&>svg]:w-3.5';

const ForkButton: React.FC<{
  message: CoworkMessage;
  onFork: () => void;
}> = ({ message, onFork }) => (
  <MessageActionButton
    label={i18nService.t('coworkForkFromMessage')}
    onClick={(event) => {
      event.stopPropagation();
      reportConversationMessageAction({
        actionType: 'fork_from_assistant_message',
        message,
      });
      onFork();
    }}
    className={MESSAGE_META_ACTION_CLASS_NAME}
  >
    <MessageForkIcon className="h-3.5 w-3.5 shrink-0" />
  </MessageActionButton>
);

/** Time and model of a turn's meta row. */
export const MessageMetaDetails: React.FC<{
  timestamp: number;
  turnMetadata?: CoworkMessageMetadata | null;
}> = ({ timestamp, turnMetadata }) => {
  const modelLabel = getMessageModelLabelParts(turnMetadata);
  const isBalancedPreset = parseModelPresetId(turnMetadata?.modelPresetId) === ModelPresetId.Balanced;
  return (
    <>
      <span className="shrink-0 tabular-nums" title={formatMessageDateTime(timestamp)}>
        <span className="cowork-message-meta-full-date">{formatMessageDateTime(timestamp)}</span>
        <span className="cowork-message-meta-short-date">{formatMessageShortDateTime(timestamp)}</span>
      </span>
      {modelLabel && (
        <span className="inline-flex min-w-0 items-center gap-1 overflow-hidden" title={getMessageModelLabel(turnMetadata) ?? undefined}>
          {isBalancedPreset && <BalancedModelIcon className="h-3.5 w-3.5 shrink-0" />}
          {modelLabel.detail ? (
            <span className="flex min-w-0">
              <span className="shrink-0">{modelLabel.name}（</span>
              <span className="min-w-0 truncate">{modelLabel.detail}</span>
              <span className="shrink-0">）</span>
            </span>
          ) : (
            <span className="min-w-0 truncate">{modelLabel.name}</span>
          )}
        </span>
      )}
    </>
  );
};

const COMPACT_META_POPOVER_WIDTH_PX = 240;
const COMPACT_META_POPOVER_ESTIMATED_HEIGHT_PX = 120;
const COMPACT_META_POPOVER_GAP_PX = 6;
const COMPACT_META_POPOVER_MARGIN_PX = 12;

const CompactMetaOverflowButton: React.FC<{
  timestamp: number;
  turnMetadata?: CoworkMessageMetadata | null;
  turnUsageSlot?: React.ReactNode;
  goalCompletionLabel?: string | null;
}> = ({ timestamp, turnMetadata, turnUsageSlot, goalCompletionLabel }) => {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<React.CSSProperties>({});
  const triggerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const fullModelLabel = getMessageModelLabel(turnMetadata);
  const isBalancedPreset = parseModelPresetId(turnMetadata?.modelPresetId) === ModelPresetId.Balanced;

  const updatePosition = useCallback(() => {
    const anchorEl = triggerRef.current;
    if (!anchorEl) return;
    const rect = anchorEl.getBoundingClientRect();
    const boundary = resolvePopoverBoundaryBounds(anchorEl);
    const placement = resolveFixedPopoverPlacement({
      anchor: rect,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      desiredWidth: COMPACT_META_POPOVER_WIDTH_PX,
      estimatedHeight: COMPACT_META_POPOVER_ESTIMATED_HEIGHT_PX,
      gap: COMPACT_META_POPOVER_GAP_PX,
      margin: COMPACT_META_POPOVER_MARGIN_PX,
      boundary,
    });
    setPosition({
      width: placement.width,
      left: placement.left,
      ...(placement.direction === 'up'
        ? { bottom: placement.bottom }
        : { top: placement.top }),
      maxHeight: placement.maxHeight,
    });
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const isInsideTurnUsagePopover = (target: EventTarget | null): boolean => (
      target instanceof Element && Boolean(target.closest('[data-turn-usage-popover="true"]'))
    );
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (
        (target instanceof Node && (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)))
        || isInsideTurnUsagePopover(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    const handleViewportChange = (event: Event) => {
      const target = event.target;
      if (
        (target instanceof Node && popoverRef.current?.contains(target))
        || isInsideTurnUsagePopover(target)
      ) {
        return;
      }
      setOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('scroll', handleViewportChange, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('scroll', handleViewportChange, true);
    };
  }, [open]);

  return (
    <div ref={triggerRef} className="inline-flex shrink-0 items-center">
      <MessageActionButton
        label={i18nService.t('more')}
        pressed={open}
        onClick={(event) => {
          event.stopPropagation();
          if (!open) {
            updatePosition();
          }
          setOpen((prev) => !prev);
        }}
        className={MESSAGE_META_ACTION_CLASS_NAME}
      >
        <EllipsisHorizontalIcon className="h-4 w-4 shrink-0" />
      </MessageActionButton>
      {open && createPortal(
        <div
          ref={popoverRef}
          role="dialog"
          aria-label={i18nService.t('more')}
          className="fixed z-[90] flex animate-scale-in flex-col gap-1.5 rounded-xl border border-border bg-surface px-3 py-2.5 text-[12px] font-normal leading-5 text-secondary shadow-popover"
          style={position}
        >
          {goalCompletionLabel && (
            <div className="flex items-center gap-1.5 text-secondary">
              <GoalIcon className="h-3.5 w-3.5 shrink-0" />
              <span>{goalCompletionLabel}</span>
            </div>
          )}
          <div className="flex items-center gap-1.5 tabular-nums">
            <ClockIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
            <span>{formatMessageDateTime(timestamp)}</span>
          </div>
          {fullModelLabel && (
            <div className="flex items-start gap-1.5 text-foreground">
              {isBalancedPreset && <BalancedModelIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-secondary" />}
              <span className="min-w-0 break-words">{fullModelLabel}</span>
            </div>
          )}
          {turnUsageSlot && (
            <div className="border-t border-border/70 pt-1.5 pl-2">
              {turnUsageSlot}
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
};

/** Shared by a text reply and a stopped turn that has no final text reply. */
export const AssistantMessageMeta: React.FC<{
  message: CoworkMessage;
  copyContent: string;
  timestamp?: number;
  turnMetadata?: CoworkMessageMetadata | null;
  turnUsageSlot?: React.ReactNode;
  onFork?: (messageId: string) => void;
  enableMessageSpeech?: boolean;
  compactMeta?: boolean;
  goalCompletionLabel?: string | null;
}> = ({ message, copyContent, timestamp = message.timestamp, turnMetadata, turnUsageSlot, onFork,
  enableMessageSpeech = false, compactMeta = false, goalCompletionLabel }) => {
  if (compactMeta) {
    return (
      <div
        className="cowork-message-meta mt-1 -ml-1.5 flex min-w-0 items-center gap-0.5 text-[12px] font-normal leading-5 text-secondary select-none"
        data-cowork-search-exclude="true"
      >
        {onFork && <ForkButton message={message} onFork={() => onFork(message.id)} />}
        <MessageCopyButton
          className={MESSAGE_META_ACTION_CLASS_NAME}
          content={copyContent}
          disabled={!copyContent.trim()}
          onCopy={(result) => reportConversationMessageAction({
            actionType: 'copy_message',
            message,
            params: {
              result,
              copySource: 'assistant_message',
              copiedLength: copyContent.length,
            },
          })}
        />
        {enableMessageSpeech && (
          <MessageSpeechButton
            messageId={message.id}
            content={copyContent}
            className={MESSAGE_META_ACTION_CLASS_NAME}
          />
        )}
        <CompactMetaOverflowButton
          timestamp={timestamp}
          turnMetadata={turnMetadata}
          turnUsageSlot={turnUsageSlot}
          goalCompletionLabel={goalCompletionLabel}
        />
      </div>
    );
  }
  return (
    <div className={MESSAGE_META_CLASS_NAME} data-cowork-search-exclude="true">
      {goalCompletionLabel && (
        <span className="inline-flex shrink-0 items-center gap-1 text-secondary">
          <GoalIcon className="h-3.5 w-3.5" />
          <span>{goalCompletionLabel}</span>
        </span>
      )}
      <MessageMetaDetails timestamp={timestamp} turnMetadata={turnMetadata} />
      {turnUsageSlot}
      <div className="-ml-1.5 flex shrink-0 items-center">
        {onFork && <ForkButton message={message} onFork={() => onFork(message.id)} />}
        <MessageCopyButton
          className={MESSAGE_META_ACTION_CLASS_NAME}
          content={copyContent}
          disabled={!copyContent.trim()}
          onCopy={(result) => reportConversationMessageAction({
            actionType: 'copy_message',
            message,
            params: {
              result,
              copySource: 'assistant_message',
              copiedLength: copyContent.length,
            },
          })}
        />
        {enableMessageSpeech && <MessageSpeechButton messageId={message.id} content={copyContent} className={MESSAGE_META_ACTION_CLASS_NAME} />}
      </div>
    </div>
  );
};

export const getAssistantMessageParts = (content: string) => {
  const proposedPlan = parseProposedPlanBlock(stripAssistantImageDiagnostic(content));
  const displayContent = proposedPlan.visibleText.replace(MEDIA_TOKEN_DISPLAY_RE, '').trimEnd();
  return { proposedPlan, displayContent, copyContent: [displayContent, proposedPlan.planText].filter(Boolean).join('\n\n') };
};

export const getAssistantMessageCopyContent = (content: string): string => getAssistantMessageParts(content).copyContent;

export const getGoalCompletionLabel = (completedGoal?: CoworkGoal | null): string | null => {
  const goalCompletionDuration = completedGoal
    ? formatCoworkGoalCompletionDuration(completedGoal)
    : null;
  return goalCompletionDuration
    ? i18nService.t('coworkGoalCompletedIn').replace('{duration}', goalCompletionDuration)
    : null;
};

// ── AssistantMessageItem ─────────────────────────────────────────────────────

const EMPTY_SELECTED_TEXT_ANNOTATIONS: CoworkSelectedTextSnippet[] = [];

interface SelectedTextAnnotationBadge {
  id: string;
  index: number;
  left: number;
  top: number;
  popoverLeft: number;
}

const AssistantMessageItemImpl: React.FC<{
  message: CoworkMessage;
  isGalleryImage?: (src: string) => boolean;
  resolveLocalFilePath?: (href: string, text: string) => string | null;
  mapDisplayText?: (value: string) => string;
  showCopyButton?: boolean;
  enableMessageSpeech?: boolean;
  compactMeta?: boolean;
  onFork?: (messageId: string) => void;
  turnMetadata?: CoworkMessageMetadata | null;
  completedGoal?: CoworkGoal | null;
  /** Finished turn's credit usage, shown in the meta row of its final reply. */
  turnUsageSlot?: React.ReactNode;
  planConfirmationMessageId?: string | null;
  onConfirmPlan?: (messageId: string) => void;
  onAdjustPlan?: (messageId: string) => void;
  forceSearchExpanded?: boolean;
  isStreaming?: boolean;
  selectedTextAnnotations?: CoworkSelectedTextSnippet[];
  onUpdateSelectedTextComment?: (snippetId: string, comment: string) => void;
  onRemoveSelectedTextSnippet?: (snippetId: string) => void;
}> = ({
  message,
  isGalleryImage,
  resolveLocalFilePath,
  mapDisplayText,
  showCopyButton = false,
  enableMessageSpeech = false,
  compactMeta = false,
  onFork,
  turnMetadata,
  completedGoal,
  turnUsageSlot,
  planConfirmationMessageId,
  onConfirmPlan,
  onAdjustPlan,
  forceSearchExpanded = false,
  isStreaming = false,
  selectedTextAnnotations,
  onUpdateSelectedTextComment,
  onRemoveSelectedTextSnippet,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const messageRef = useRef(message);
  messageRef.current = message;
  const [previewGallery, setPreviewGallery] = useState<ImagePreviewGalleryState | null>(null);
  const annotations = selectedTextAnnotations ?? EMPTY_SELECTED_TEXT_ANNOTATIONS;
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;
  const annotationSignature = annotations
    .map(snippet => [
      snippet.id,
      snippet.comment ?? '',
      snippet.startOffset ?? '',
      snippet.endOffset ?? '',
      snippet.text,
    ].join('\u0000'))
    .join('\u0001');
  const [annotationBadges, setAnnotationBadges] = useState<SelectedTextAnnotationBadge[]>([]);
  const [editingAnnotationId, setEditingAnnotationId] = useState<string | null>(null);
  const [annotationCommentDraft, setAnnotationCommentDraft] = useState('');
  const annotationInputRef = useRef<HTMLInputElement>(null);
  const rawContent = mapDisplayText ? mapDisplayText(message.content) : message.content;
  const { proposedPlan, displayContent, copyContent } = getAssistantMessageParts(rawContent);
  const goalCompletionLabel = getGoalCompletionLabel(completedGoal);
  const showPlanConfirmationActions = planConfirmationMessageId === message.id;
  const handleImageClick = useCallback((image: ImagePreviewSource, element?: HTMLImageElement) => {
    reportConversationMessageAction({
      actionType: 'open_message_image',
      message: messageRef.current,
      params: {
        messageRole: 'assistant',
      },
    });
    setPreviewGallery(collectMarkdownPreviewGallery(containerRef.current, element, image));
  }, []);
  useEffect(() => {
    if (!proposedPlan.didNormalizePlanText) return;
    window.electron?.log?.fromRenderer?.(
      'debug',
      'AssistantMessageItem',
      `Normalized inline section labels in proposed plan ${message.id}.`,
    );
  }, [message.id, proposedPlan.didNormalizePlanText]);
  useEffect(() => {
    if (!proposedPlan.ignoredInlineOpenTagCount) return;
    window.electron?.log?.fromRenderer?.(
      'debug',
      'AssistantMessageItem',
      `Ignored ${proposedPlan.ignoredInlineOpenTagCount} inline proposed plan tag mention(s) before block in message ${message.id}.`,
    );
  }, [message.id, proposedPlan.ignoredInlineOpenTagCount]);
  const measureAnnotations = useCallback(() => {
    const root = containerRef.current;
    const current = annotationsRef.current;
    if (!root) return;
    if (current.length === 0) {
      setAnnotationBadges(previous => (previous.length === 0 ? previous : []));
      return;
    }
    const rootRect = root.getBoundingClientRect();
    const badges: SelectedTextAnnotationBadge[] = [];
    current.forEach((snippet, index) => {
      const range = resolveSelectedTextAnnotationRange(root, snippet);
      if (!range) return;
      const rects = Array.from(range.getClientRects())
        .filter(rect => rect.width > 0 && rect.height > 0);
      const anchorRect = rects[rects.length - 1] ?? range.getBoundingClientRect();
      if (anchorRect.width === 0 && anchorRect.height === 0) return;
      const left = Math.max(0, Math.min(anchorRect.right - rootRect.left - 2, Math.max(0, root.clientWidth - 16)));
      const top = Math.max(0, anchorRect.top - rootRect.top - 9);
      badges.push({
        id: snippet.id,
        index: index + 1,
        left,
        top,
        popoverLeft: Math.max(0, Math.min(left - 12, Math.max(0, root.clientWidth - 340))),
      });
    });
    setAnnotationBadges((previous) => {
      if (
        previous.length === badges.length
        && previous.every((badge, index) => (
          badge.id === badges[index].id
          && badge.index === badges[index].index
          && badge.left === badges[index].left
          && badge.top === badges[index].top
          && badge.popoverLeft === badges[index].popoverLeft
        ))
      ) {
        return previous;
      }
      return badges;
    });
  }, []);

  useEffect(() => {
    const frame = window.requestAnimationFrame(measureAnnotations);
    return () => window.cancelAnimationFrame(frame);
  }, [annotationSignature, displayContent, isStreaming, measureAnnotations]);

  useEffect(() => {
    const root = containerRef.current;
    if (!root || typeof ResizeObserver === 'undefined') return undefined;
    let frame: number | null = null;
    const observer = new ResizeObserver(() => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        frame = null;
        measureAnnotations();
      });
    });
    observer.observe(root);
    return () => {
      observer.disconnect();
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [measureAnnotations]);

  useEffect(() => {
    if (editingAnnotationId && !annotations.some(snippet => snippet.id === editingAnnotationId)) {
      setEditingAnnotationId(null);
      setAnnotationCommentDraft('');
    }
  }, [annotations, editingAnnotationId]);

  useEffect(() => {
    if (!editingAnnotationId) return undefined;
    const close = () => {
      setEditingAnnotationId(null);
      setAnnotationCommentDraft('');
    };
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest('[data-cowork-selected-text-annotation="true"]')) {
        return;
      }
      close();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [editingAnnotationId]);

  useEffect(() => {
    if (!editingAnnotationId) return;
    const input = annotationInputRef.current;
    if (!input) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, [editingAnnotationId]);

  const closeAnnotationEditor = useCallback(() => {
    setEditingAnnotationId(null);
    setAnnotationCommentDraft('');
  }, []);

  const openAnnotationEditor = useCallback((snippet: CoworkSelectedTextSnippet) => {
    if (snippet.id === PENDING_SELECTED_TEXT_ANNOTATION_ID) return;
    if (!onUpdateSelectedTextComment && !onRemoveSelectedTextSnippet) return;
    setEditingAnnotationId(snippet.id);
    setAnnotationCommentDraft(snippet.comment ?? '');
  }, [onRemoveSelectedTextSnippet, onUpdateSelectedTextComment]);

  const saveAnnotationComment = useCallback(() => {
    if (!editingAnnotationId) return;
    onUpdateSelectedTextComment?.(editingAnnotationId, annotationCommentDraft.trim());
    closeAnnotationEditor();
  }, [annotationCommentDraft, closeAnnotationEditor, editingAnnotationId, onUpdateSelectedTextComment]);

  const removeAnnotation = useCallback(() => {
    if (!editingAnnotationId) return;
    onRemoveSelectedTextSnippet?.(editingAnnotationId);
    closeAnnotationEditor();
  }, [closeAnnotationEditor, editingAnnotationId, onRemoveSelectedTextSnippet]);

  const editingAnnotation = editingAnnotationId
    ? annotations.find(snippet => snippet.id === editingAnnotationId) ?? null
    : null;
  const editingAnnotationBadge = editingAnnotationId
    ? annotationBadges.find(badge => badge.id === editingAnnotationId) ?? null
    : null;
  const metaRow = showCopyButton ? (
    <AssistantMessageMeta
      message={message}
      copyContent={copyContent}
      turnMetadata={turnMetadata}
      turnUsageSlot={turnUsageSlot}
      onFork={onFork}
      enableMessageSpeech={enableMessageSpeech}
      compactMeta={compactMeta}
      goalCompletionLabel={goalCompletionLabel}
    />
  ) : null;
  return (
    <div
      ref={containerRef}
      className="relative focus:outline-none"
      data-cowork-assistant-message-id={message.id}
      data-cowork-search-message-id={message.id}
      tabIndex={showCopyButton ? 0 : undefined}
    >
      <div className="text-foreground">
        {displayContent && (
          <div>
            <MarkdownContent
              content={displayContent}
              hideImage={isGalleryImage}
              messageId={message.id}
              className="prose dark:prose-invert max-w-none"
              resolveLocalFilePath={resolveLocalFilePath}
              forceExpanded={forceSearchExpanded}
              isStreaming={isStreaming}
              onImageClick={handleImageClick}
            />
            {metaRow}
          </div>
        )}
        {proposedPlan.planText && (
          <div className={displayContent ? 'mt-4' : undefined}>
            <ProposedPlanBlock
              content={proposedPlan.planText}
              resolveLocalFilePath={resolveLocalFilePath}
              onImageClick={handleImageClick}
              showConfirmationActions={showPlanConfirmationActions}
              onConfirmExecution={showPlanConfirmationActions ? () => onConfirmPlan?.(message.id) : undefined}
              onAdjustPlan={showPlanConfirmationActions ? () => onAdjustPlan?.(message.id) : undefined}
              forceExpanded={forceSearchExpanded}
              isStreaming={isStreaming}
            />
          </div>
        )}
      </div>
      {!displayContent && metaRow}
      <ImagePreviewModal
        images={previewGallery?.images}
        currentIndex={previewGallery?.index ?? null}
        onIndexChange={(index) => setPreviewGallery((current) => (current ? { ...current, index } : null))}
        onClose={() => setPreviewGallery(null)}
      />
      {annotationBadges.map((badge) => {
        const snippet = annotations.find(item => item.id === badge.id);
        if (!snippet) return null;
        const isPending = snippet.id === PENDING_SELECTED_TEXT_ANNOTATION_ID;
        return (
          <button
            key={snippet.id}
            type="button"
            data-cowork-selected-text-annotation="true"
            data-cowork-selected-text-annotation-badge="true"
            disabled={isPending}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              openAnnotationEditor(snippet);
            }}
            style={{ left: badge.left, top: badge.top }}
            title={snippet.comment?.trim() || i18nService.t('coworkSelectedTextReference')}
            aria-label={`${i18nService.t('coworkSelectedTextReference')} ${badge.index}`}
            className={`absolute z-30 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[#2563eb] px-1 text-[10px] font-semibold leading-none text-white shadow-subtle transition-transform focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
              isPending ? 'pointer-events-none cursor-default' : 'hover:scale-105'
            }`}
          >
            {badge.index}
          </button>
        );
      })}
      {editingAnnotation && editingAnnotationBadge && (
        <div
          data-cowork-selected-text-annotation="true"
          data-cowork-selected-text-annotation-editor="true"
          onMouseUp={(event) => event.stopPropagation()}
          className="absolute z-40 w-[min(340px,100%)] animate-scale-in rounded-2xl border border-border bg-surface-raised p-1.5 shadow-popover"
          style={{
            left: editingAnnotationBadge.popoverLeft,
            top: Math.max(0, editingAnnotationBadge.top + 24),
          }}
        >
          <div className="rounded-xl bg-surface px-3 py-2">
            <input
              ref={annotationInputRef}
              type="text"
              value={annotationCommentDraft}
              maxLength={COWORK_SELECTED_TEXT_MAX_COMMENT_CHARS}
              onChange={(event) => setAnnotationCommentDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  saveAnnotationComment();
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  closeAnnotationEditor();
                }
              }}
              placeholder={i18nService.t('coworkSelectedTextCommentPlaceholder')}
              aria-label={i18nService.t('coworkSelectedTextCommentPlaceholder')}
              className="w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted"
            />
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-2 px-1 pb-0.5">
            <button
              type="button"
              onClick={removeAnnotation}
              title={i18nService.t('coworkSelectedTextRemove')}
              aria-label={i18nService.t('coworkSelectedTextRemove')}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface hover:text-red-500 dark:hover:text-red-400"
            >
              <TrashIcon className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={closeAnnotationEditor}
                className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-secondary transition-colors hover:bg-surface hover:text-foreground"
              >
                {i18nService.t('cancel')}
              </button>
              <button
                type="button"
                onClick={saveAnnotationComment}
                className="rounded-full border border-black/10 bg-white px-4 py-1.5 text-xs font-medium text-neutral-900 shadow-subtle transition-colors hover:bg-neutral-100"
              >
                {i18nService.t('save')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const AssistantMessageItem = memo(AssistantMessageItemImpl);
AssistantMessageItem.displayName = 'AssistantMessageItem';

export default AssistantMessageItem;
