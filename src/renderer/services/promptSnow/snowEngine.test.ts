import { describe, expect, test } from 'vitest';

import {
  advanceSnowParticle,
  buildCornerFrost,
  createSeededRandom,
  createSnowParticle,
  createSnowRidge,
  depositSnow,
  FrostReferenceReach,
  FrostSecondaryScale,
  PromptSnowConfig,
  relaxRidge,
  resolveCardTopOffsetAt,
  resolveFrostExtent,
  resolveFrostGrowthTarget,
  resolveFrostScale,
  resolvePromptSnowSkyHeight,
  sampleRidgeHeight,
  thinRidge,
} from './snowEngine';

describe('createSeededRandom', () => {
  test('is deterministic for a given seed', () => {
    const first = createSeededRandom(20261220);
    const second = createSeededRandom(20261220);
    expect([first(), first(), first()]).toEqual([second(), second(), second()]);
  });
});

describe('snow particles', () => {
  test('spawn within the sky band and wrap horizontally while falling', () => {
    const random = createSeededRandom(7);
    const particle = createSnowParticle(random, 400, 96);
    expect(particle.x).toBeGreaterThanOrEqual(0);
    expect(particle.x).toBeLessThan(400);
    expect(particle.y).toBeGreaterThanOrEqual(0);
    expect(particle.y).toBeLessThan(96);

    const startY = particle.y;
    for (let step = 0; step < 600; step += 1) {
      advanceSnowParticle(particle, 1 / 30, step / 30, 400);
      expect(particle.x).toBeGreaterThanOrEqual(-12);
      expect(particle.x).toBeLessThanOrEqual(412);
    }
    expect(particle.y).toBeGreaterThan(startY);
  });

  test('uses a shorter sky band for narrow composers', () => {
    expect(resolvePromptSnowSkyHeight(320)).toBe(PromptSnowConfig.SkyHeightCompact);
    expect(resolvePromptSnowSkyHeight(720)).toBe(PromptSnowConfig.SkyHeightWide);
  });
});

describe('card top geometry', () => {
  test('is flat on the top edge and dips along rounded corners', () => {
    expect(resolveCardTopOffsetAt(100, 300, 24)).toBe(0);
    expect(resolveCardTopOffsetAt(0, 300, 24)).toBeCloseTo(24);
    expect(resolveCardTopOffsetAt(300, 300, 24)).toBeCloseTo(24);
    expect(resolveCardTopOffsetAt(12, 300, 24)).toBeGreaterThan(0);
  });

  test('handles widths smaller than the corner radius', () => {
    expect(resolveCardTopOffsetAt(0, 20, 24)).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(resolveCardTopOffsetAt(10, 20, 24))).toBe(true);
  });
});

describe('snow ridge', () => {
  test('starts near its resting profile and stays within bounds', () => {
    const ridge = createSnowRidge(320);
    expect(ridge.heights.length).toBe(Math.ceil(320 / PromptSnowConfig.RidgeColumnWidth));
    for (const height of ridge.heights) {
      expect(height).toBeGreaterThanOrEqual(PromptSnowConfig.RidgeMinHeight);
      expect(height).toBeLessThanOrEqual(PromptSnowConfig.RidgeMaxHeight);
    }
  });

  test('landing deposits snow, capped at the maximum', () => {
    const ridge = createSnowRidge(240);
    const before = sampleRidgeHeight(ridge, 120);
    depositSnow(ridge, 120, 1);
    expect(sampleRidgeHeight(ridge, 120)).toBeGreaterThan(before);
    for (let index = 0; index < 200; index += 1) {
      depositSnow(ridge, 120, 5);
    }
    for (const height of ridge.heights) {
      expect(height).toBeLessThanOrEqual(PromptSnowConfig.RidgeMaxHeight);
    }
  });

  test('typing thins the ridge but never below the minimum, then it relaxes back', () => {
    const ridge = createSnowRidge(240);
    depositSnow(ridge, 100, 1);
    const average = (): number => (
      Array.from(ridge.heights).reduce((sum, height) => sum + height, 0) / ridge.heights.length
    );
    const before = average();
    thinRidge(ridge, 0.5);
    expect(average()).toBeLessThan(before);
    for (let index = 0; index < 20; index += 1) thinRidge(ridge, 0.5);
    for (const height of ridge.heights) {
      expect(height).toBeGreaterThanOrEqual(PromptSnowConfig.RidgeMinHeight);
    }
    const thinned = average();
    for (let step = 0; step < 180; step += 1) relaxRidge(ridge, 1 / 30, step / 30);
    expect(average()).toBeGreaterThan(thinned + 0.2);
  });

  test('blowing the ridge leaves only a thin line', () => {
    const ridge = createSnowRidge(240);
    depositSnow(ridge, 60, 3);
    thinRidge(ridge, 0.04);
    for (const height of ridge.heights) {
      expect(height).toBeLessThanOrEqual(PromptSnowConfig.RidgeMinHeight + 0.001);
    }
  });
});

describe('corner frost', () => {
  test('recedes as the prompt text grows and returns when cleared', () => {
    expect(resolveFrostGrowthTarget(0)).toBe(1);
    expect(resolveFrostGrowthTarget(12)).toBeCloseTo(0.53);
    expect(resolveFrostGrowthTarget(24)).toBeCloseTo(0.06);
    expect(resolveFrostGrowthTarget(200)).toBeCloseTo(0.06);
  });

  test('scales its footprint with card width and growth', () => {
    expect(resolveFrostScale(900)).toBe(1);
    expect(resolveFrostScale(119)).toBeLessThan(1);
    expect(resolveFrostExtent(1, 1)).toBe(FrostReferenceReach);
    expect(resolveFrostExtent(1, 0.06)).toBeLessThan(FrostReferenceReach * 0.4);
    expect(FrostSecondaryScale).toBeLessThan(1);
  });

  test('builds deterministic ferns and ice dust inside the corner quadrant', () => {
    const first = buildCornerFrost(11, 1, 24);
    const second = buildCornerFrost(11, 1, 24);
    expect(first).toEqual(second);
    expect(first.fronds.length).toBeGreaterThan(10);
    expect(first.specks.length).toBe(1300);
    for (const speck of first.specks) {
      expect(speck.x).toBeGreaterThanOrEqual(0);
      expect(speck.y).toBeGreaterThanOrEqual(0);
      expect(speck.distance).toBeLessThanOrEqual(FrostReferenceReach + 1e-6);
    }
    for (const frond of first.fronds) {
      expect(frond.segments.length).toBeGreaterThan(2);
      expect(frond.near).toBeGreaterThanOrEqual(0);
      expect(frond.near).toBeLessThanOrEqual(1);
      for (const segment of frond.segments) {
        expect(segment.startL).toBeGreaterThanOrEqual(0);
        expect(segment.endL).toBeGreaterThan(segment.startL);
        expect(segment.width).toBeGreaterThanOrEqual(0.45);
      }
    }
  });

  test('uses fewer crystals in the secondary corner than the primary one', () => {
    const primary = buildCornerFrost(7, 1, 24);
    const secondary = buildCornerFrost(23, 0.36, 24);
    expect(secondary.fronds.length).toBeLessThan(primary.fronds.length);
    expect(secondary.specks.length).toBeLessThan(primary.specks.length);
  });
});
