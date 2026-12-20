import type { CSSProperties } from 'react';

import type { SkinPresentation } from '../../shared/skin/presentation';

export type SkinPresentationStyle = CSSProperties & Record<`--lobster-skin-${string}`, string>;

export const SKIN_PRESENTATION_ROOT_PROPERTIES = [
  '--lobster-skin-canvas',
  '--lobster-skin-panel',
  '--lobster-skin-panel-raised',
  '--lobster-skin-accent',
  '--lobster-skin-accent-foreground',
  '--lobster-skin-accent-alt',
  '--lobster-skin-foreground',
  '--lobster-skin-muted',
  '--lobster-skin-border',
  '--lobster-skin-focus-x',
  '--lobster-skin-focus-y',
] as const;

export const buildSkinPresentationStyle = (
  presentation: SkinPresentation,
): SkinPresentationStyle => ({
  '--lobster-skin-canvas': presentation.palette.canvas,
  '--lobster-skin-panel': presentation.palette.panel,
  '--lobster-skin-panel-raised': presentation.palette.panelRaised,
  '--lobster-skin-accent': presentation.palette.accent,
  '--lobster-skin-accent-foreground': presentation.palette.accentForeground,
  '--lobster-skin-accent-alt': presentation.palette.accentAlt,
  '--lobster-skin-foreground': presentation.palette.foreground,
  '--lobster-skin-muted': presentation.palette.muted,
  '--lobster-skin-border': presentation.palette.border,
  '--lobster-skin-focus-x': `${(presentation.art?.focusX ?? 0.5) * 100}%`,
  '--lobster-skin-focus-y': `${(presentation.art?.focusY ?? 0.5) * 100}%`,
});

/**
 * Publish the active skin palette on the document root. Portals (modals,
 * popovers, tooltips) mount under document.body outside SkinPresentationScope,
 * so the root is the only place where every surface inherits the same palette.
 */
export const applySkinPresentationToRoot = (
  presentation: SkinPresentation | undefined,
): void => {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;

  if (!presentation) {
    delete root.dataset.skinTheme;
    for (const property of SKIN_PRESENTATION_ROOT_PROPERTIES) {
      root.style.removeProperty(property);
    }
    return;
  }

  root.dataset.skinTheme = presentation.mode;
  const style = buildSkinPresentationStyle(presentation);
  for (const property of SKIN_PRESENTATION_ROOT_PROPERTIES) {
    const value = style[property];
    if (value !== undefined) root.style.setProperty(property, String(value));
  }
};
