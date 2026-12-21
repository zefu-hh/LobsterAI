import { PencilSquareIcon, TrashIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useRef, useState } from 'react';

import {
  COWORK_SELECTED_TEXT_MAX_COMMENT_CHARS,
  type CoworkSelectedTextSnippet,
} from '../../../shared/cowork/selectedText';
import { i18nService } from '../../services/i18n';
import CardOverflowMenu from '../common/CardOverflowMenu';
import SelectedTextIcon from '../icons/SelectedTextIcon';
import {
  getSelectedTextQuotedPreview,
  getSelectedTextSnippetTitle,
} from './selectedTextPresentation';

interface SelectedTextReferenceCardsProps {
  snippets: CoworkSelectedTextSnippet[];
  onUpdateComment: (snippetId: string, comment: string) => void;
  onRemove: (snippetId: string) => void;
}

const SelectedTextReferenceCards: React.FC<SelectedTextReferenceCardsProps> = ({
  snippets,
  onUpdateComment,
  onRemove,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftComment, setDraftComment] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editingId && !snippets.some(snippet => snippet.id === editingId)) {
      setEditingId(null);
      setDraftComment('');
    }
  }, [editingId, snippets]);

  useEffect(() => {
    if (!editingId) return;
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, [editingId]);

  if (snippets.length === 0) return null;

  const startEditing = (snippet: CoworkSelectedTextSnippet) => {
    setEditingId(snippet.id);
    setDraftComment(snippet.comment ?? '');
  };

  const cancelEditing = () => {
    setEditingId(null);
    setDraftComment('');
  };

  const saveEditing = () => {
    if (!editingId) return;
    onUpdateComment(editingId, draftComment.trim());
    setEditingId(null);
    setDraftComment('');
  };

  return (
    <div className="flex max-h-[140px] flex-wrap items-start gap-1.5 overflow-y-auto pr-1">
      {snippets.map((snippet) => {
        if (snippet.id === editingId) {
          return (
            <div
              key={snippet.id}
              className="w-[min(340px,100%)] rounded-xl border border-primary/40 bg-surface px-2.5 py-2 shadow-subtle"
            >
              <div className="flex items-center gap-2">
                <SelectedTextIcon className="h-3.5 w-3.5 shrink-0 text-secondary" />
                <input
                  ref={inputRef}
                  type="text"
                  value={draftComment}
                  maxLength={COWORK_SELECTED_TEXT_MAX_COMMENT_CHARS}
                  onChange={(event) => setDraftComment(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault();
                      saveEditing();
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      event.stopPropagation();
                      cancelEditing();
                    }
                  }}
                  placeholder={i18nService.t('coworkSelectedTextCommentPlaceholder')}
                  aria-label={i18nService.t('coworkSelectedTextCommentPlaceholder')}
                  className="min-w-0 flex-1 bg-transparent text-[13px] font-medium leading-[18px] text-foreground outline-none placeholder:font-normal placeholder:text-muted"
                />
              </div>
              <div className="mt-0.5 truncate text-xs leading-4 text-secondary" title={snippet.text}>
                {getSelectedTextQuotedPreview(snippet.text)}
              </div>
              <div className="mt-2 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onRemove(snippet.id)}
                  title={i18nService.t('coworkSelectedTextRemove')}
                  aria-label={i18nService.t('coworkSelectedTextRemove')}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-raised hover:text-red-500 dark:hover:text-red-400"
                >
                  <TrashIcon className="h-3.5 w-3.5" />
                </button>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={cancelEditing}
                    className="rounded-lg px-2.5 py-1 text-xs font-medium text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
                  >
                    {i18nService.t('cancel')}
                  </button>
                  <button
                    type="button"
                    onClick={saveEditing}
                    className="rounded-lg bg-action px-3 py-1 text-xs font-medium text-action-foreground transition-colors hover:bg-action-hover"
                  >
                    {i18nService.t('save')}
                  </button>
                </div>
              </div>
            </div>
          );
        }

        return (
          <div key={snippet.id} className="flex max-w-full items-center gap-0.5">
            <button
              type="button"
              onClick={() => startEditing(snippet)}
              title={[snippet.comment, snippet.text].filter(Boolean).join('\n')}
              className="flex w-fit min-w-0 max-w-[min(100%,340px)] items-center gap-2 rounded-xl border border-border bg-surface-raised/60 px-2.5 py-1.5 text-left transition-colors hover:bg-surface-raised"
            >
              <SelectedTextIcon className="h-3.5 w-3.5 shrink-0 text-secondary" />
              <span className="min-w-0">
                <span className="block truncate text-[13px] font-medium leading-[18px] text-foreground">
                  {getSelectedTextSnippetTitle(snippet)}
                </span>
                <span className="mt-0.5 block truncate text-xs leading-4 text-secondary">
                  {getSelectedTextQuotedPreview(snippet.text)}
                </span>
              </span>
            </button>
            <CardOverflowMenu
              className="-ml-0.5 shrink-0"
              items={[
                {
                  key: 'edit',
                  label: i18nService.t('edit'),
                  icon: <PencilSquareIcon className="h-4 w-4" />,
                  onSelect: () => startEditing(snippet),
                },
                {
                  key: 'remove',
                  label: i18nService.t('coworkSelectedTextRemove'),
                  icon: <TrashIcon className="h-4 w-4" />,
                  destructive: true,
                  onSelect: () => onRemove(snippet.id),
                },
              ]}
            />
          </div>
        );
      })}
    </div>
  );
};

export default SelectedTextReferenceCards;
