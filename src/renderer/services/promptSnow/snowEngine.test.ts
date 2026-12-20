import { describe, expect, test } from 'vitest';

import {
  advanceSnowParticle,
  buildFrostCluster,
  createSeededRandom,
  createSnowParticle,
  createSnowRidge,
  depositSnow,
  FrostCorner,
  placeFrostPoint,
  PromptSnowConfig,
  relaxRidge,
  resolveCardTopOffsetAt,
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

describe('frost clusters', () => {
  test('are deterministic and stay inside the corner quadrant', () => {
    const first = buildFrostCluster({ seed: 11, reach: 90 });
    const second = buildFrostCluster({ seed: 11, reach: 90 });
    expect(first).toEqual(second);
    expect(first.branches.length).toBeGreaterThan(10);
    expect(first.glowRadius).toBe(90);
    for (const branch of first.branches) {
      for (const point of branch.points) {
        expect(point.x).toBeGreaterThanOrEqual(0);
        expect(point.y).toBeGreaterThanOrEqual(0);
        expect(point.x).toBeLessThanOrEqual(90);
        expect(point.y).toBeLessThanOrEqual(90);
      }
    }
  });

  test('places clusters inside the matching card corners', () => {
    const point = { x: 10, y: 20 };
    expect(placeFrostPoint(point, FrostCorner.TopRight, 300, 120)).toEqual({ x: 290, y: 20 });
    expect(placeFrostPoint(point, FrostCorner.BottomLeft, 300, 120)).toEqual({ x: 10, y: 100 });
  });
});
