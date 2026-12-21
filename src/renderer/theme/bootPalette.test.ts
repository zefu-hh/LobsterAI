import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, test } from 'vitest';

import { allThemes } from './themes';

const INDEX_HTML_PATH = resolve(__dirname, '../../..', 'index.html');
const BOOT_THEME_TOKENS = [
  'background',
  'surface',
  'surface-raised',
  'foreground',
  'text-secondary',
  'primary',
  'accent',
  'border',
] as const;

const normalizeToken = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, '');

const readBootThemes = (): Record<string, string[]> => {
  const html = readFileSync(INDEX_HTML_PATH, 'utf-8');
  const match = html.match(/var BOOT_THEMES = (\{[\s\S]*?\});/);
  if (!match) {
    throw new Error('BOOT_THEMES palette map not found in index.html');
  }
  return JSON.parse(match[1]) as Record<string, string[]>;
};

describe('startup splash theme palette', () => {
  test('mirrors every built-in theme token used by the launch screen', () => {
    const bootThemes = readBootThemes();
    const expectedIds = allThemes.map(theme => theme.meta.id).sort();

    expect(Object.keys(bootThemes).sort()).toEqual(expectedIds);

    for (const theme of allThemes) {
      const expectedPalette = BOOT_THEME_TOKENS.map(token => normalizeToken(theme.tokens[token]));
      const bootPalette = (bootThemes[theme.meta.id] ?? []).map(normalizeToken);
      expect(bootPalette, theme.meta.id).toEqual(expectedPalette);
    }
  });
});
