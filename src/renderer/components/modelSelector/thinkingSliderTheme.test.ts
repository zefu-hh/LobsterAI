import { ModelThinkingLevel } from '@shared/providers/modelThinking';
import { describe, expect, test } from 'vitest';

import {
  hexToRgba,
  THINKING_THUMB_HEIGHT,
  THINKING_THUMB_WIDTH,
  thinkingGearOffset,
  thinkingGearPosition,
  thinkingLevelAccent,
  thinkingSliderFill,
} from './thinkingSliderTheme';

describe('thinking slider gear colours', () => {
  test('gives every gear its own colour', () => {
    const colours = Object.values(ModelThinkingLevel).map(level => thinkingLevelAccent(level).color);
    expect(new Set(colours).size).toBe(colours.length);
  });

  test('warms up as the gear rises', () => {
    const low = thinkingLevelAccent(ModelThinkingLevel.Low);
    const medium = thinkingLevelAccent(ModelThinkingLevel.Medium);
    const high = thinkingLevelAccent(ModelThinkingLevel.High);
    expect(low.color).not.toBe(medium.color);
    expect(medium.color).not.toBe(high.color);
  });

  test('falls back to the middle gear when no level is known', () => {
    expect(thinkingLevelAccent(undefined)).toEqual(thinkingLevelAccent(ModelThinkingLevel.Medium));
  });

  test('derives the halo from the gear colour', () => {
    const accent = thinkingLevelAccent(ModelThinkingLevel.High);
    expect(accent.glow).toBe(hexToRgba(accent.color, 0.38));
    expect(accent.glow).toMatch(/^rgba\(\d+, \d+, \d+, 0\.38\)$/);
  });

  test('fills the track from the pale end into the gear colour', () => {
    const accent = thinkingLevelAccent(ModelThinkingLevel.Low);
    expect(thinkingSliderFill(accent)).toBe(`linear-gradient(90deg, ${accent.from} 0%, ${accent.color} 100%)`);
  });
});

describe('thinking slider gear geometry', () => {
  test('spreads gears evenly between both ends of the track', () => {
    expect(thinkingGearPosition(0, 3)).toBe(0);
    expect(thinkingGearPosition(1, 3)).toBe(0.5);
    expect(thinkingGearPosition(2, 3)).toBe(1);
    expect(thinkingGearPosition(0, 5)).toBe(0);
    expect(thinkingGearPosition(4, 5)).toBe(1);
  });

  test('centres a lone gear so it never sits off the track', () => {
    expect(thinkingGearPosition(0, 1)).toBe(0.5);
    expect(thinkingGearPosition(0, 0)).toBe(0.5);
  });

  test('insets the first and last gear by half a thumb so neither overhangs', () => {
    const half = THINKING_THUMB_WIDTH / 2;
    expect(THINKING_THUMB_WIDTH).toBeLessThan(THINKING_THUMB_HEIGHT);
    expect(thinkingGearOffset(0)).toBe(`calc(${half}px + (100% - ${half * 2}px) * 0)`);
    expect(thinkingGearOffset(1)).toBe(`calc(${half}px + (100% - ${half * 2}px) * 1)`);
  });
});
