import { describe, expect, test } from 'vitest';

import { parseSystemFontList } from './systemFonts';

describe('parseSystemFontList', () => {
  test('deduplicates, trims and sorts installed family names', () => {
    const fonts = parseSystemFontList('Segoe UI\r\n微软雅黑\nArial\n"Segoe UI"\n\n');
    expect(fonts).toEqual(['Arial', 'Segoe UI', '微软雅黑'].sort((a, b) => a.localeCompare(b, 'zh-CN')));
  });

  test('drops alias and icon-only families', () => {
    const fonts = parseSystemFontList('@微软雅黑\nWingdings\nMarlett\nSegoe MDL2 Assets\nSimSun\n');
    expect(fonts).toEqual(['SimSun']);
  });

  test('returns an empty list for blank input', () => {
    expect(parseSystemFontList('\n \r\n')).toEqual([]);
  });
});
