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

export const FrostReferenceReach = 175;
export const FrostReferenceWidth = 175 * (1 + 0.36);
export const FrostSecondaryScale = 0.36;

/** Frost recedes as the prompt grows; 24+ characters leave 6% of the corner. */
export const resolveFrostGrowthTarget = (textLength: number): number => (
  1 - clamp(textLength / 24, 0, 1) * 0.94
);

/** Scales the frost footprint with the card width, capped at its full size. */
export const resolveFrostScale = (width: number): number => (
  clamp((width * 0.92) / FrostReferenceWidth, 0, 1)
);

/** Radius of the frosted corner area; shrinks toward the corner as frost recedes. */
export const resolveFrostExtent = (scale: number, growth: number): number => (
  FrostReferenceReach * scale * (0.25 + 0.75 * clamp(growth, 0, 1))
);

export interface FrostSpeck {
  x: number;
  y: number;
  distance: number;
  alpha: number;
  size: number;
}

export interface FrostFernSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
  alpha: number;
  /** Frond growth value at which this segment starts to appear. */
  startL: number;
  /** Frond growth value at which this segment is fully drawn. */
  endL: number;
}

export interface FrostFrond {
  /** 1 at the corner, 0 at the far edge of the frosted area. */
  near: number;
  baseAlpha: number;
  segments: FrostFernSegment[];
}

export interface CornerFrostGeometry {
  specks: FrostSpeck[];
  fronds: FrostFrond[];
}

interface FernBranchOptions {
  random: RandomSource;
  segments: FrostFernSegment[];
  x: number;
  y: number;
  angle: number;
  length: number;
  depth: number;
  alpha: number;
  offsetL: number;
  spanL: number;
}

/**
 * Grows one feathery ice frond: a wobbling stem with paired side needles that
 * may carry a third generation of smaller needles. Every segment records the
 * growth window in which it appears, so the frost can creep outward smoothly.
 */
const growFernBranch = (options: FernBranchOptions): void => {
  const { random, segments, length, depth, alpha, offsetL, spanL } = options;
  const stepCount = Math.max(3, Math.round(length / 4.5));
  const stepLength = length / stepCount;
  let x = options.x;
  let y = options.y;
  let angle = options.angle;

  for (let step = 1; step <= stepCount; step += 1) {
    angle += (random() - 0.5) * 0.16;
    const nextX = x + Math.cos(angle) * stepLength;
    const nextY = y + Math.sin(angle) * stepLength;
    const tStart = (step - 1) / stepCount;
    const tEnd = step / stepCount;
    segments.push({
      x1: x,
      y1: y,
      x2: nextX,
      y2: nextY,
      width: Math.max(0.45, (1.05 - depth * 0.28) * (1 - tEnd * 0.45)),
      alpha: alpha * (1 - tEnd * 0.7),
      startL: offsetL + tStart * spanL,
      endL: offsetL + tEnd * spanL,
    });

    const canBranch = (depth < 1 || (depth < 2 && length > 13)) && step < stepCount;
    if (canBranch) {
      const weightA = random();
      const weightB = random();
      const childBaseLength = length * 0.36 * (1 - tEnd * 0.8);
      const childOffset = offsetL + tEnd * spanL;
      const childSpan = ((1 - tEnd) * spanL) / 1.15;
      growFernBranch({
        random,
        segments,
        x: nextX,
        y: nextY,
        angle: angle + 0.95,
        length: childBaseLength * (0.7 + weightA * 0.6),
        depth: depth + 1,
        alpha: alpha * 0.8,
        offsetL: childOffset,
        spanL: childSpan,
      });
      growFernBranch({
        random,
        segments,
        x: nextX,
        y: nextY,
        angle: angle - 0.95,
        length: childBaseLength * (0.7 + weightB * 0.6),
        depth: depth + 1,
        alpha: alpha * 0.8,
        offsetL: childOffset,
        spanL: childSpan,
      });
    }

    x = nextX;
    y = nextY;
  }
};

/**
 * Builds one corner's frosted region in local corner coordinates: +x runs along
 * the horizontal card edge into the card and +y along the vertical edge.
 */
export const buildCornerFrost = (
  seed: number,
  scale: number,
  cornerRadius: number,
): CornerFrostGeometry => {
  const safeScale = Math.max(0.05, scale);
  const safeRadius = Math.max(0, cornerRadius);
  const reach = FrostReferenceReach * safeScale;
  const edgeStart = Math.max(0, safeRadius - 2);

  const speckRandom = createSeededRandom(seed);
  const speckCount = Math.round(1300 * safeScale);
  const specks: FrostSpeck[] = [];
  for (let index = 0; index < speckCount; index += 1) {
    const distance = Math.pow(speckRandom(), 1.7) * reach;
    const angle = speckRandom() * (Math.PI / 2);
    specks.push({
      x: Math.cos(angle) * distance,
      y: Math.sin(angle) * distance,
      distance,
      alpha: 0.05 + speckRandom() * 0.3,
      size: speckRandom() < 0.08 ? 1.4 : 0.8,
    });
  }

  const frondRandom = createSeededRandom(seed + 99);
  const seeds: Array<{ x: number; y: number; angle: number; distance: number }> = [];
  const topEdgeReach = 150 * safeScale;
  for (let x = edgeStart; x < topEdgeReach; ) {
    seeds.push({
      x,
      y: 0,
      angle: Math.PI / 2 + (frondRandom() - 0.5) * 0.9,
      distance: x,
    });
    x += 9 + frondRandom() * 7;
  }
  const sideEdgeReach = 84 * safeScale + 12;
  for (let y = edgeStart; y < sideEdgeReach; ) {
    seeds.push({
      x: 0,
      y,
      angle: (frondRandom() - 0.5) * 0.9,
      distance: y * 1.7,
    });
    y += 9 + frondRandom() * 7;
  }
  for (let index = 0; index < 2; index += 1) {
    const arcAngle = Math.PI + ((index + 0.5) / 2) * (Math.PI / 2);
    seeds.push({
      x: safeRadius + Math.cos(arcAngle) * safeRadius,
      y: safeRadius + Math.sin(arcAngle) * safeRadius,
      angle: arcAngle + Math.PI + (frondRandom() - 0.5) * 0.4,
      distance: 30 * safeScale,
    });
  }

  const fronds: FrostFrond[] = seeds.map((frondSeed, index) => {
    const near = 1 - clamp(frondSeed.distance / Math.max(1, topEdgeReach), 0, 1);
    const length = (5 + 24 * Math.pow(near, 1.3))
      * Math.sqrt(safeScale)
      * (0.6 + frondRandom() * 0.7);
    const baseAlpha = 0.1 + 0.3 * near;
    const segments: FrostFernSegment[] = [];
    growFernBranch({
      random: createSeededRandom(seed * 13 + index * 101),
      segments,
      x: frondSeed.x,
      y: frondSeed.y,
      angle: frondSeed.angle,
      length,
      depth: 0,
      alpha: baseAlpha,
      offsetL: 0,
      spanL: 1,
    });
    return { near, baseAlpha, segments };
  });

  return { specks, fronds };
};
