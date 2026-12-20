import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  SkinPreferredAppearance,
  SkinPresentationMode,
} from '../../shared/skin/constants';
import type { SkinPresentation } from '../../shared/skin/presentation';
import {
  applySkinPresentationToRoot,
  buildSkinPresentationStyle,
  SKIN_PRESENTATION_ROOT_PROPERTIES,
} from './skinPresentationStyle';

const presentation: SkinPresentation = {
  mode: SkinPresentationMode.ImmersiveShell,
  preferredAppearance: SkinPreferredAppearance.Dark,
  palette: {
    canvas: '#081a1b',
    panel: '#0d2425',
    panelRaised: '#153335',
    accent: '#63d2c4',
    accentForeground: '#041314',
    accentAlt: '#e5b95a',
    foreground: '#e8f4f2',
    muted: '#9ebbb7',
    border: '#2e5556',
  },
  art: { focusX: 0.4, focusY: 0.6 },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('skin presentation palette', () => {
  test('mirrors palette values into CSS variables on the document root', () => {
    const properties = new Map<string, string>();
    const root = {
      dataset: {} as Record<string, string>,
      style: {
        setProperty: vi.fn((name: string, value: string) => properties.set(name, value)),
        removeProperty: vi.fn((name: string) => properties.delete(name)),
      },
    };
    vi.stubGlobal('document', { documentElement: root });

    applySkinPresentationToRoot(presentation);

    expect(root.dataset.skinTheme).toBe(SkinPresentationMode.ImmersiveShell);
    expect(properties.get('--lobster-skin-canvas')).toBe('#081a1b');
    expect(properties.get('--lobster-skin-accent')).toBe('#63d2c4');
    expect(properties.get('--lobster-skin-focus-x')).toBe('40%');
    expect(properties.get('--lobster-skin-focus-y')).toBe('60%');

    applySkinPresentationToRoot(undefined);

    expect(root.dataset.skinTheme).toBeUndefined();
    for (const property of SKIN_PRESENTATION_ROOT_PROPERTIES) {
      expect(root.style.removeProperty).toHaveBeenCalledWith(property);
    }
  });

  test('keeps inline style for scope consumers in sync with the root palette', () => {
    expect(buildSkinPresentationStyle(presentation)).toMatchObject({
      '--lobster-skin-panel': '#0d2425',
      '--lobster-skin-panel-raised': '#153335',
      '--lobster-skin-foreground': '#e8f4f2',
      '--lobster-skin-muted': '#9ebbb7',
      '--lobster-skin-border': '#2e5556',
    });
  });
});
