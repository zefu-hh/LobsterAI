import {
  getModelThinkingLevels,
  type ModelThinkingConfig,
  ModelThinkingLevel,
} from '@shared/providers/modelThinking';
import React, { useEffect, useRef } from 'react';

import { i18nService } from '../../services/i18n';

const THINKING_LEVEL_I18N_KEYS: Record<ModelThinkingLevel, string> = {
  [ModelThinkingLevel.Off]: 'modelThinkingLevelOff',
  [ModelThinkingLevel.Minimal]: 'modelThinkingLevelMinimal',
  [ModelThinkingLevel.Low]: 'modelThinkingLevelLow',
  [ModelThinkingLevel.Medium]: 'modelThinkingLevelMedium',
  [ModelThinkingLevel.High]: 'modelThinkingLevelHigh',
  [ModelThinkingLevel.XHigh]: 'modelThinkingLevelXHigh',
  [ModelThinkingLevel.Max]: 'modelThinkingLevelMax',
};

export const getModelThinkingLevelLabel = (level: ModelThinkingLevel): string => (
  i18nService.t(THINKING_LEVEL_I18N_KEYS[level])
);

interface ModelThinkingMenuProps {
  config: ModelThinkingConfig;
  selectedLevel?: ModelThinkingLevel;
  onSelect: (level: ModelThinkingLevel) => void;
  onEscape: () => void;
  /** Rendered inside the model hover card instead of as its own floating popover. */
  embedded?: boolean;
}

const ModelThinkingMenu: React.FC<ModelThinkingMenuProps> = ({
  config,
  selectedLevel,
  onSelect,
  onEscape,
  embedded = false,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const levels = getModelThinkingLevels(config);
  const supportsOff = levels.includes(ModelThinkingLevel.Off);
  const enabledLevels: ModelThinkingLevel[] = levels.filter(level => level !== ModelThinkingLevel.Off);
  const thinkingEnabled = (selectedLevel ?? config.defaultLevel) !== ModelThinkingLevel.Off;
  const enabledFallback = config.defaultLevel !== ModelThinkingLevel.Off
    ? config.defaultLevel
    : enabledLevels[0];
  const activeLevel = selectedLevel && enabledLevels.includes(selectedLevel)
    ? selectedLevel
    : enabledFallback ?? enabledLevels[0];
  const activeIndex = Math.max(0, activeLevel ? enabledLevels.indexOf(activeLevel) : 0);
  const fillPercent = enabledLevels.length <= 1
    ? 100
    : (activeIndex / (enabledLevels.length - 1)) * 100;

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const selected = menuRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]');
      const first = menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)');
      (selected ?? first)?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  const focusLevelButton = (index: number) => {
    const buttons = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('button[role="radio"]') ?? [],
    );
    if (buttons.length === 0) return;
    const nextIndex = (index + buttons.length) % buttons.length;
    buttons[nextIndex]?.focus();
  };

  const handleSelectLevel = (level: ModelThinkingLevel) => {
    onSelect(level);
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={i18nService.t('modelThinkingStrength')}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onEscape();
          return;
        }
        if (!supportsOff && !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        if (supportsOff && !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        if (supportsOff) {
          const buttons = Array.from(
            menuRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [],
          );
          if (buttons.length === 0) return;
          const currentIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const nextIndex = event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? buttons.length - 1
              : event.key === 'ArrowDown'
                ? (currentIndex + 1 + buttons.length) % buttons.length
                : (currentIndex - 1 + buttons.length) % buttons.length;
          buttons[nextIndex]?.focus();
          return;
        }
        const currentButtonIndex = Array.from(
          menuRef.current?.querySelectorAll<HTMLButtonElement>('button[role="radio"]') ?? [],
        ).indexOf(document.activeElement as HTMLButtonElement);
        const nextIndex = event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? enabledLevels.length - 1
            : event.key === 'ArrowRight'
              ? currentButtonIndex + 1
              : currentButtonIndex - 1;
        focusLevelButton(nextIndex);
        const nextLevel = enabledLevels[(nextIndex + enabledLevels.length) % enabledLevels.length];
        if (nextLevel) handleSelectLevel(nextLevel);
      }}
      className={embedded
        ? 'w-full'
        : 'rounded-2xl border border-border bg-surface p-3 shadow-popover'}
    >
      {supportsOff && (
        <button
          type="button"
          role="switch"
          aria-checked={thinkingEnabled}
          onClick={() => {
            if (thinkingEnabled) {
              onSelect(ModelThinkingLevel.Off);
            } else if (enabledFallback) {
              onSelect(enabledFallback);
            }
          }}
          className="mb-2.5 flex w-full items-center justify-between gap-3 rounded-lg px-0.5 py-1 text-left text-[13px] font-medium leading-5 text-foreground"
        >
          <span>{i18nService.t('modelThinkingMode')}</span>
          <span
            aria-hidden="true"
            className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
              thinkingEnabled ? 'bg-emerald-500' : 'bg-border'
            }`}
          >
            <span
              className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${
                thinkingEnabled ? 'translate-x-[18px]' : 'translate-x-0.5'
              }`}
            />
          </span>
        </button>
      )}

      {(!supportsOff || thinkingEnabled) && enabledLevels.length > 0 && (
        <>
          <div className="mb-2 flex items-center justify-between gap-3 px-0.5">
            <span className="flex min-w-0 items-baseline gap-2">
              <span className="shrink-0 text-[12px] leading-4 text-secondary">
                {i18nService.t('modelThinkingStrength')}
              </span>
              <span className="truncate text-[13px] font-semibold leading-5 text-foreground">
                {activeLevel ? getModelThinkingLevelLabel(activeLevel) : ''}
              </span>
            </span>
          </div>
          <div
            role="radiogroup"
            aria-label={i18nService.t('modelThinkingStrength')}
            className="relative h-9 w-full min-w-[240px]"
          >
            <div className="absolute left-3.5 right-3.5 top-1/2 h-7 -translate-y-1/2 overflow-hidden rounded-[14px] border border-border bg-surface-raised">
              <div
                className="h-full rounded-[13px] transition-[width] duration-300 ease-out"
                style={{
                  width: `${fillPercent}%`,
                  background: 'linear-gradient(90deg, color-mix(in srgb, var(--lobster-primary) 42%, transparent) 0%, var(--lobster-primary) 100%)',
                  boxShadow: '0 0 12px color-mix(in srgb, var(--lobster-primary) 26%, transparent)',
                }}
              />
              {enabledLevels.map((level, index) => {
                const position = enabledLevels.length <= 1
                  ? 100
                  : (index / (enabledLevels.length - 1)) * 100;
                return (
                  <span
                    key={`tick-${level}`}
                    aria-hidden="true"
                    className="absolute top-1/2 h-2.5 w-[2px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground/20"
                    style={{ left: `calc(14px + (100% - 28px) * ${position / 100})` }}
                  />
                );
              })}
            </div>
            {enabledLevels.map((level, index) => {
              const position = enabledLevels.length <= 1
                ? 100
                : (index / (enabledLevels.length - 1)) * 100;
              const selected = level === activeLevel;
              const label = getModelThinkingLevelLabel(level);
              return (
                <button
                  key={level}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={label}
                  title={label}
                  onClick={() => handleSelectLevel(level)}
                  className="absolute top-1/2 z-10 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full outline-none transition-transform hover:scale-105 focus-visible:ring-2 focus-visible:ring-primary/40"
                  style={{ left: `calc(14px + (100% - 28px) * ${position / 100})` }}
                >
                  {selected ? (
                    <span className="flex h-7 w-7 items-center justify-center rounded-full border border-border bg-background shadow-[0_2px_8px_rgba(0,0,0,0.18)]">
                      <span className="flex items-center gap-[2px]" aria-hidden="true">
                        <span className="h-2.5 w-[2px] rounded-full bg-secondary" />
                        <span className="h-2.5 w-[2px] rounded-full bg-secondary" />
                      </span>
                    </span>
                  ) : (
                    <span className="h-2.5 w-2.5 rounded-full bg-transparent transition-colors hover:bg-foreground/10" />
                  )}
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
};

export default ModelThinkingMenu;
