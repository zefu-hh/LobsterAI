// Pure simulation helpers for the composer snow effect. Kept free of DOM and
// canvas calls so the behaviour can be unit tested in Node.

export const PromptSnowConfig = {
  DefaultSeed: 20261220,
  MaxDevicePixelRatio: 2,
  SkyHeightWide: 96,
  SkyHeightCompact: 72,
  CompactWidthThreshold: 460,
  SidePadding: 18,
  RidgeColumnWidth: 4,
  RidgeBaseHeight: 2.1,
  RidgeMinHeight: 1.1,
  RidgeMaxHeight: 7.2,
  RidgeRelaxPerSecond: 0.7,
  TypingMeltIntervalMs: 90,
  FrostMaxLevel: 1,
  FrostMinLevel: 0.05,
  FrostRecoverPerSecond: 0.045,
} as const;

export const FrostCorner = {
  TopRight: 'top-right',
  BottomLeft: 'bottom-left',
} as const;

export type FrostCorner = typeof FrostCorner[keyof typeof FrostCorner];

export type RandomSource = () => number;

const clamp = (value: number, min: number, max: number): number => (
  Math.min(max, Math.max(min, value))
);

export const resolvePromptSnowSkyHeight = (width: number): number => (
  width < PromptSnowConfig.CompactWidthThreshold
    ? PromptSnowConfig.SkyHeightCompact
    : PromptSnowConfig.SkyHeightWide
);

export const resolveFrostReach = (width: number, height: number): number => clamp(
  Math.min(Math.max(width * 0.16, 58), height * 0.86, 128),
  36,
  140,
);

export const resolvePromptSnowParticleCount = (canvasWidth: number): number => (
  clamp(Math.round(canvasWidth / 8.5), 20, 110)
);

export const createSeededRandom = (seed: number): RandomSource => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
};

export interface SnowParticle {
  x: number;
  y: number;
  radius: number;
  fallSpeed: number;
  swayAmplitude: number;
  swayFrequency: number;
  phase: number;
  opacity: number;
  twinklePhase: number;
  /** 0..1 depth factor; bigger flakes fall faster and drift less predictably. */
  layer: number;
}

export const createSnowParticle = (
  random: RandomSource,
  width: number,
  skyHeight: number,
  spawnAtTop = false,
): SnowParticle => {
  const layer = random();
  return {
    x: random() * width,
    y: spawnAtTop ? -random() * skyHeight * 0.5 - 4 : random() * skyHeight,
    radius: 0.75 + layer * layer * 1.75,
    fallSpeed: 22 + layer * 40 + random() * 14,
    swayAmplitude: 5 + random() * 18,
    swayFrequency: 0.4 + random() * 0.7,
    phase: random() * Math.PI * 2,
    opacity: 0.34 + layer * 0.42 + random() * 0.2,
    twinklePhase: random() * Math.PI * 2,
    layer,
  };
};

export const respawnSnowParticle = (
  particle: SnowParticle,
  random: RandomSource,
  width: number,
  skyHeight: number,
): void => {
  particle.x = random() * width;
  particle.y = -random() * skyHeight * 0.5 - 4;
  particle.phase = random() * Math.PI * 2;
  particle.twinklePhase = random() * Math.PI * 2;
  particle.opacity = 0.34 + particle.layer * 0.42 + random() * 0.2;
};

/** Advances a flake one step and wraps it horizontally around the canvas. */
export const advanceSnowParticle = (
  particle: SnowParticle,
  deltaSeconds: number,
  elapsedSeconds: number,
  boundsWidth: number,
): void => {
  particle.y += particle.fallSpeed * deltaSeconds;
  const sway = Math.sin(elapsedSeconds * particle.swayFrequency + particle.phase);
  const gust = Math.sin(elapsedSeconds * 0.35 + particle.phase * 0.5);
  particle.x += (sway * particle.swayAmplitude + gust * 5) * deltaSeconds;
  if (particle.x < -12) {
    particle.x += boundsWidth + 24;
  } else if (particle.x > boundsWidth + 12) {
    particle.x -= boundsWidth + 24;
  }
};

/** Vertical dip of a rounded card's top edge at `x` (0 on the straight top). */
export const resolveCardTopOffsetAt = (x: number, width: number, radius: number): number => {
  if (width <= 0 || radius <= 0 || x < 0 || x > width) {
    return 0;
  }
  const cornerRadius = Math.min(radius, width / 2);
  if (x < cornerRadius) {
    const dx = cornerRadius - x;
    return cornerRadius - Math.sqrt(Math.max(0, cornerRadius * cornerRadius - dx * dx));
  }
  if (x > width - cornerRadius) {
    const dx = x - (width - cornerRadius);
    return cornerRadius - Math.sqrt(Math.max(0, cornerRadius * cornerRadius - dx * dx));
  }
  return 0;
};

export interface SnowRidge {
  heights: Float32Array;
  columnWidth: number;
  timeSeed: number;
}

const ridgeBaseAt = (
  ridge: SnowRidge,
  index: number,
  elapsedSeconds: number,
): number => {
  const columnCount = ridge.heights.length;
  const columnPosition = (index + 0.5) / columnCount;
  const wave = Math.sin(columnPosition * Math.PI * 3.2 + ridge.timeSeed * 0.001) * 0.5
    + Math.sin(columnPosition * Math.PI * 7.1 + ridge.timeSeed * 0.002 + 1.7) * 0.28;
  const drift = Math.sin(elapsedSeconds * 0.35 + columnPosition * 5.2) * 0.18;
  return clamp(
    PromptSnowConfig.RidgeBaseHeight + wave * 0.42 + drift,
    PromptSnowConfig.RidgeMinHeight,
    PromptSnowConfig.RidgeMaxHeight * 0.55,
  );
};

export const createSnowRidge = (
  width: number,
  columnWidth: number = PromptSnowConfig.RidgeColumnWidth,
  seed: number = PromptSnowConfig.DefaultSeed,
  elapsedSeconds = 0,
): SnowRidge => {
  const columnCount = Math.max(1, Math.ceil(Math.max(1, width) / columnWidth));
  const ridge: SnowRidge = {
    heights: new Float32Array(columnCount),
    columnWidth,
    timeSeed: seed,
  };
  for (let index = 0; index < columnCount; index += 1) {
    ridge.heights[index] = ridgeBaseAt(ridge, index, elapsedSeconds);
  }
  return ridge;
};

/** Slowly pulls each column back toward its resting height. */
export const relaxRidge = (
  ridge: SnowRidge,
  deltaSeconds: number,
  elapsedSeconds: number,
): void => {
  const blend = Math.min(1, Math.max(0, deltaSeconds) * PromptSnowConfig.RidgeRelaxPerSecond);
  if (blend <= 0) return;
  for (let index = 0; index < ridge.heights.length; index += 1) {
    const base = ridgeBaseAt(ridge, index, elapsedSeconds);
    ridge.heights[index] += (base - ridge.heights[index]) * blend;
  }
};

/** Adds snow where a flake landed, feathered across the neighbouring columns. */
export const depositSnow = (ridge: SnowRidge, x: number, amount: number): void => {
  const count = ridge.heights.length;
  const center = clamp(Math.floor(x / ridge.columnWidth), 0, count - 1);
  const offsets: ReadonlyArray<readonly [number, number]> = [
    [0, 1],
    [-1, 0.55],
    [1, 0.55],
    [-2, 0.25],
    [2, 0.25],
  ];
  for (const [offset, weight] of offsets) {
    const index = center + offset;
    if (index < 0 || index >= count) continue;
    ridge.heights[index] = Math.min(
      PromptSnowConfig.RidgeMaxHeight,
      ridge.heights[index] + amount * weight,
    );
  }
};

/** Multiplies every column by `factor`, never going below the minimum snow line. */
export const thinRidge = (ridge: SnowRidge, factor: number): void => {
  const clampedFactor = clamp(factor, 0, 1);
  for (let index = 0; index < ridge.heights.length; index += 1) {
    ridge.heights[index] = Math.max(
      PromptSnowConfig.RidgeMinHeight,
      ridge.heights[index] * clampedFactor,
    );
  }
};

/** Linearly samples the snow ridge height at a card-local x position. */
export const sampleRidgeHeight = (ridge: SnowRidge, x: number): number => {
  const heights = ridge.heights;
  if (heights.length === 0) return 0;
  const position = x / ridge.columnWidth - 0.5;
  const lowerIndex = Math.floor(position);
  const mix = position - lowerIndex;
  const heightAt = (index: number): number => heights[clamp(index, 0, heights.length - 1)];
  return heightAt(lowerIndex) * (1 - mix) + heightAt(lowerIndex + 1) * mix;
};

/** Re-samples the ridge when the card width changes, preserving its profile. */
export const resizeSnowRidge = (ridge: SnowRidge, width: number): SnowRidge => {
  const nextCount = Math.max(1, Math.ceil(Math.max(1, width) / ridge.columnWidth));
  if (nextCount === ridge.heights.length) return ridge;
  const nextHeights = new Float32Array(nextCount);
  const previousWidth = ridge.heights.length * ridge.columnWidth;
  for (let index = 0; index < nextCount; index += 1) {
    const sourceX = ((index + 0.5) / nextCount) * previousWidth;
    nextHeights[index] = sampleRidgeHeight(ridge, sourceX);
  }
  return { ...ridge, heights: nextHeights };
};

export interface FrostPoint {
  x: number;
  y: number;
}

export interface FrostBranch {
  points: FrostPoint[];
  width: number;
  alpha: number;
}

export interface FrostDot {
  x: number;
  y: number;
  radius: number;
  alpha: number;
}

export interface FrostCluster {
  branches: FrostBranch[];
  dots: FrostDot[];
  glowRadius: number;
}

export interface FrostClusterOptions {
  seed: number;
  reach: number;
}

/**
 * Builds one corner's crystal fan in local corner coordinates: both axes point
 * into the card (x along the horizontal edge, y along the vertical edge).
 */
export const buildFrostCluster = ({ seed, reach }: FrostClusterOptions): FrostCluster => {
  const random = createSeededRandom(seed);
  const maxReach = Math.max(24, reach);
  const branches: FrostBranch[] = [];
  const mainBranchCount = 9 + Math.floor(random() * 5);
  const safePoint = (x: number, y: number): FrostPoint => ({
    x: clamp(x, 0, maxReach),
    y: clamp(y, 0, maxReach),
  });

  for (let branchIndex = 0; branchIndex < mainBranchCount; branchIndex += 1) {
    const angle = ((branchIndex + 0.25 + random() * 0.5) / mainBranchCount) * (Math.PI / 2);
    const length = maxReach * (0.32 + random() * 0.68);
    const bend = (random() - 0.5) * 0.7;
    const segments = 5;
    const points: FrostPoint[] = [];
    for (let segment = 0; segment <= segments; segment += 1) {
      const t = segment / segments;
      const distance = length * t;
      const direction = angle + bend * t * t * 0.28;
      points.push(safePoint(Math.cos(direction) * distance, Math.sin(direction) * distance));
    }
    branches.push({
      points,
      width: 0.55 + random() * 0.75,
      alpha: 0.16 + random() * 0.3,
    });

    const offshootCount = 2 + Math.floor(random() * 3);
    for (let offshoot = 0; offshoot < offshootCount; offshoot += 1) {
      const anchor = points[1 + Math.floor(random() * (segments - 1))];
      const side = random() > 0.5 ? 1 : -1;
      const sideAngle = angle + side * (0.45 + random() * 0.75);
      const sideLength = length * (0.16 + random() * 0.28);
      const sideSegments = 3;
      const sidePoints: FrostPoint[] = [{ x: anchor.x, y: anchor.y }];
      for (let segment = 1; segment <= sideSegments; segment += 1) {
        const t = segment / sideSegments;
        const direction = sideAngle + side * t * t * 0.35;
        sidePoints.push(safePoint(
          anchor.x + Math.cos(direction) * sideLength * t,
          anchor.y + Math.sin(direction) * sideLength * t,
        ));
      }
      branches.push({
        points: sidePoints,
        width: 0.4 + random() * 0.45,
        alpha: 0.12 + random() * 0.22,
      });
    }
  }

  const dots: FrostDot[] = [];
  const dotCount = 14 + Math.floor(random() * 12);
  for (let dotIndex = 0; dotIndex < dotCount; dotIndex += 1) {
    const angle = random() * (Math.PI / 2);
    const distance = Math.sqrt(random()) * maxReach * 0.75;
    const point = safePoint(Math.cos(angle) * distance, Math.sin(angle) * distance);
    dots.push({
      x: point.x,
      y: point.y,
      radius: 0.45 + random() * 1.1,
      alpha: 0.1 + random() * 0.26,
    });
  }

  return { branches, dots, glowRadius: maxReach };
};

/** Maps a local frost point onto the card for the given corner. */
export const placeFrostPoint = (
  point: FrostPoint,
  corner: FrostCorner,
  width: number,
  height: number,
): FrostPoint => (
  corner === FrostCorner.TopRight
    ? { x: width - point.x, y: point.y }
    : { x: point.x, y: height - point.y }
);
