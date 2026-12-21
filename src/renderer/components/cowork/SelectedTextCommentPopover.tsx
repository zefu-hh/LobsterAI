import { CheckIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useRef } from 'react';

import { i18nService } from '../../services/i18n';

interface SelectedTextCommentPopoverProps {
  left: number;
  top: number;
  value: string;
  maxLength: number;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}

const SelectedTextCommentPopover: React.FC<SelectedTextCommentPopoverProps> = ({
  left,
  top,
  value,
  maxLength,
  onChange,
  onSubmit,
  onCancel,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <div
      data-cowork-selected-text-action
      className="absolute z-40 w-[min(calc(100%_-_1rem),380px)] -translate-x-1/2 rounded-2xl border border-border bg-surface-raised p-1.5 shadow-popover"
      style={{ left, top }}
    >
      <div className="flex items-center gap-2 rounded-xl bg-surface px-3 py-1.5">
        <input
          ref={inputRef}
          type="text"
          value={value}
          maxLength={maxLength}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              onSubmit();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              onCancel();
            }
          }}
          placeholder={i18nService.t('coworkSelectedTextCommentPlaceholder')}
          aria-label={i18nService.t('coworkSelectedTextCommentPlaceholder')}
          className="min-w-0 flex-1 bg-transparent py-1 text-sm text-foreground outline-none placeholder:text-muted"
        />
        <button
          type="button"
          onClick={onSubmit}
          title={i18nService.t('coworkSelectedTextConfirmComment')}
          aria-label={i18nService.t('coworkSelectedTextConfirmComment')}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white text-neutral-900 shadow-subtle transition-colors hover:bg-neutral-100 active:scale-95"
        >
          <CheckIcon className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
};

export default SelectedTextCommentPopover;
