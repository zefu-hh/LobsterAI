import React, { useEffect, useRef } from 'react';

import {
  advanceSnowParticle,
  buildFrostCluster,
  createSeededRandom,
  createSnowParticle,
  createSnowRidge,
  depositSnow,
  type FrostCluster,
  FrostCorner,
  placeFrostPoint,
  PromptSnowConfig,
  relaxRidge,
  resizeSnowRidge,
  resolveCardTopOffsetAt,
  resolveFrostReach,
  resolvePromptSnowParticleCount,
  resolvePromptSnowSkyHeight,
  respawnSnowParticle,
  sampleRidgeHeight,
  type SnowParticle,
  type SnowRidge,
  thinRidge,
} from '../../services/promptSnow/snowEngine';

interface SnowPalette {
  dark: boolean;
  flake: string;
  flakeCore: string;
  dust: string;
  ridgeTop: string;
  ridgeMid: string;
  ridgeBottom: string;
  ridgeEdge: string;
  frost: string;
  frostGlow: string;
}

const LightSnowPalette: SnowPalette = {
  dark: false,
  flake: '104, 150, 208',
  flakeCore: '150, 190, 232',
  dust: '166, 198, 232',
  ridgeTop: 'rgba(255, 255, 255, 0.98)',
  ridgeMid: 'rgba(232, 242, 252, 0.96)',
  ridgeBottom: 'rgba(192, 216, 242, 0.95)',
  ridgeEdge: 'rgba(110, 144, 186, 0.26)',
  frost: '110, 156, 205',
  frostGlow: '158, 196, 236',
};

const DarkSnowPalette: SnowPalette = {
  dark: true,
  flake: '255, 255, 255',
  flakeCore: '255, 255, 255',
  dust: '235, 244, 255',
  ridgeTop: 'rgba(255, 255, 255, 0.97)',
  ridgeMid: 'rgba(232, 242, 255, 0.92)',
  ridgeBottom: 'rgba(198, 220, 245, 0.82)',
  ridgeEdge: 'rgba(8, 12, 22, 0.4)',
  frost: '226, 240, 255',
  frostGlow: '190, 220, 255',
};

const clamp = (value: number, min: number, max: number): number => (
  Math.min(max, Math.max(min, value))
);

const smoothstep = (value: number): number => value * value * (3 - 2 * value);

const nowMs = (): number => (
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()
);

const readIsDarkTheme = (): boolean => (
  typeof document !== 'undefined'
  && document.documentElement.classList.contains('dark')
);

const resolveSnowPalette = (): SnowPalette => (
  readIsDarkTheme() ? DarkSnowPalette : LightSnowPalette
);

interface DustParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  radius: number;
  alpha: number;
}

interface SnowSceneController {
  resize: (width: number, height: number, radius: number) => void;
  typing: (changedCharacters: number) => void;
  burst: () => void;
  destroy: () => void;
}

const createSnowScene = (
  skyCanvas: HTMLCanvasElement,
  frostCanvas: HTMLCanvasElement,
): SnowSceneController => {
  const skyCtx = skyCanvas.getContext('2d');
  const frostCtx = frostCanvas.getContext('2d');
  if (!skyCtx || !frostCtx) {
    return { resize: () => undefined, typing: () => undefined, burst: () => undefined, destroy: () => undefined };
  }

  const random = createSeededRandom(PromptSnowConfig.DefaultSeed);
  const reducedMotion = typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let width = 0;
  let height = 0;
  let radius = 0;
  let skyHeight: number = PromptSnowConfig.SkyHeightWide;
  let canvasWidth = 0;
  let dpr = 1;
  let ridge: SnowRidge = createSnowRidge(1);
  let particles: SnowParticle[] = [];
  let dust: DustParticle[] = [];
  let flakeSprite: HTMLCanvasElement | null = null;
  let frostLayer: HTMLCanvasElement | null = null;
  let palette: SnowPalette = resolveSnowPalette();
  let frostLevel: number = PromptSnowConfig.FrostMaxLevel;
  let lastRenderedFrostOpacity = -1;
  let elapsedSeconds = 0;
  let animationFrameId = 0;
  let lastFrameTime = 0;
  let running = false;
  let destroyed = false;
  let lastRidgeMeltAt = 0;

  const syncFrostOpacity = (): void => {
    const opacity = Math.round(frostLevel * 100) / 100;
    if (opacity === lastRenderedFrostOpacity) return;
    lastRenderedFrostOpacity = opacity;
    frostCanvas.style.opacity = String(opacity);
  };

  const buildFlakeSprite = (): void => {
    const size = 64;
    const sprite = document.createElement('canvas');
    sprite.width = size;
    sprite.height = size;
    const ctx = sprite.getContext('2d');
    if (!ctx) return;
    const half = size / 2;
    const gradient = ctx.createRadialGradient(half, half, 0, half, half, half);
    gradient.addColorStop(0, `rgba(${palette.flakeCore}, 1)`);
    gradient.addColorStop(0.28, `rgba(${palette.flake}, 0.92)`);
    gradient.addColorStop(0.62, `rgba(${palette.flake}, 0.34)`);
    gradient.addColorStop(1, `rgba(${palette.flake}, 0)`);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
    flakeSprite = sprite;
  };

  const paintFrost = (): void => {
    frostCtx.setTransform(1, 0, 0, 1, 0, 0);
    frostCtx.clearRect(0, 0, frostCanvas.width, frostCanvas.height);
    if (frostLayer) {
      frostCtx.drawImage(frostLayer, 0, 0);
    }
  };

  const renderFrostLayer = (): void => {
    if (width <= 0 || height <= 0) return;
    const layer = document.createElement('canvas');
    layer.width = Math.max(1, Math.round(width * dpr));
    layer.height = Math.max(1, Math.round(height * dpr));
    const ctx = layer.getContext('2d');
    if (!ctx) {
      frostLayer = null;
      return;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    ctx.save();
    const cornerRadius = Math.max(0, Math.min(radius, width / 2, height / 2));
    ctx.beginPath();
    ctx.moveTo(cornerRadius, 0);
    ctx.lineTo(width - cornerRadius, 0);
    ctx.quadraticCurveTo(width, 0, width, cornerRadius);
    ctx.lineTo(width, height - cornerRadius);
    ctx.quadraticCurveTo(width, height, width - cornerRadius, height);
    ctx.lineTo(cornerRadius, height);
    ctx.quadraticCurveTo(0, height, 0, height - cornerRadius);
    ctx.lineTo(0, cornerRadius);
    ctx.quadraticCurveTo(0, 0, cornerRadius, 0);
    ctx.closePath();
    ctx.clip();

    const reach = resolveFrostReach(width, height);
    const clusters: Array<{ corner: FrostCorner; cluster: FrostCluster }> = [
      {
        corner: FrostCorner.TopRight,
        cluster: buildFrostCluster({ seed: PromptSnowConfig.DefaultSeed + 17, reach }),
      },
      {
        corner: FrostCorner.BottomLeft,
        cluster: buildFrostCluster({ seed: PromptSnowConfig.DefaultSeed + 41, reach: reach * 0.82 }),
      },
    ];

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const { corner, cluster } of clusters) {
      const originX = corner === FrostCorner.TopRight ? width : 0;
      const originY = corner === FrostCorner.TopRight ? 0 : height;
      const glow = ctx.createRadialGradient(
        originX,
        originY,
        0,
        originX,
        originY,
        cluster.glowRadius,
      );
      glow.addColorStop(0, `rgba(${palette.frostGlow}, 0.32)`);
      glow.addColorStop(0.45, `rgba(${palette.frostGlow}, 0.11)`);
      glow.addColorStop(1, `rgba(${palette.frostGlow}, 0)`);
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, width, height);

      for (const branch of cluster.branches) {
        const placed = branch.points.map(point => placeFrostPoint(point, corner, width, height));
        if (placed.length === 0) continue;
        ctx.beginPath();
        ctx.moveTo(placed[0].x, placed[0].y);
        for (let index = 1; index < placed.length; index += 1) {
          ctx.lineTo(placed[index].x, placed[index].y);
        }
        ctx.strokeStyle = `rgba(${palette.frost}, ${branch.alpha})`;
        ctx.lineWidth = branch.width;
        ctx.stroke();
      }

      for (const dot of cluster.dots) {
        const placed = placeFrostPoint(dot, corner, width, height);
        ctx.beginPath();
        ctx.arc(placed.x, placed.y, dot.radius, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${palette.frost}, ${dot.alpha})`;
        ctx.fill();
      }
    }
    ctx.restore();

    frostLayer = layer;
    paintFrost();
  };

  const drawRidge = (ctx: CanvasRenderingContext2D): void => {
    if (width <= 0) return;
    const taperWidth = Math.min(radius + 14, Math.max(18, width * 0.08));
    const step = 2;
    const topPoints: Array<{ x: number; y: number }> = [];
    const bottomPoints: Array<{ x: number; y: number }> = [];

    const pushSample = (x: number, taperOverride?: number): void => {
      const taper = taperOverride ?? smoothstep(clamp(Math.min(x, width - x) / taperWidth, 0, 1));
      const offset = resolveCardTopOffsetAt(x, width, radius);
      const ridgeHeight = sampleRidgeHeight(ridge, x) * taper;
      topPoints.push({
        x: PromptSnowConfig.SidePadding + x,
        y: skyHeight + offset - ridgeHeight,
      });
      bottomPoints.push({
        x: PromptSnowConfig.SidePadding + x,
        y: skyHeight + offset + 1.7,
      });
    };

    for (let x = 0; x < width; x += step) {
      pushSample(x);
    }
    pushSample(width, 0);
    if (topPoints.length < 2) return;

    ctx.beginPath();
    ctx.moveTo(topPoints[0].x, topPoints[0].y);
    for (let index = 1; index < topPoints.length - 1; index += 1) {
      const midX = (topPoints[index].x + topPoints[index + 1].x) / 2;
      const midY = (topPoints[index].y + topPoints[index + 1].y) / 2;
      ctx.quadraticCurveTo(topPoints[index].x, topPoints[index].y, midX, midY);
    }
    const lastTop = topPoints[topPoints.length - 1];
    ctx.lineTo(lastTop.x, lastTop.y);
    for (let index = bottomPoints.length - 1; index >= 0; index -= 1) {
      ctx.lineTo(bottomPoints[index].x, bottomPoints[index].y);
    }
    ctx.closePath();

    const gradient = ctx.createLinearGradient(
      0,
      skyHeight - PromptSnowConfig.RidgeMaxHeight,
      0,
      skyHeight + 2,
    );
    gradient.addColorStop(0, palette.ridgeTop);
    gradient.addColorStop(0.72, palette.ridgeMid);
    gradient.addColorStop(1, palette.ridgeBottom);
    ctx.fillStyle = gradient;
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(bottomPoints[0].x, bottomPoints[0].y);
    for (let index = 1; index < bottomPoints.length; index += 1) {
      ctx.lineTo(bottomPoints[index].x, bottomPoints[index].y);
    }
    ctx.strokeStyle = palette.ridgeEdge;
    ctx.lineWidth = 1;
    ctx.stroke();
  };

  const drawFrame = (): void => {
    if (destroyed || width <= 0 || canvasWidth <= 0) return;
    const ctx = skyCtx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, skyCanvas.width, skyCanvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (flakeSprite) {
      for (const particle of particles) {
        const cardX = particle.x - PromptSnowConfig.SidePadding;
        const overCard = cardX >= 0 && cardX <= width;
        const limitY = overCard
          ? skyHeight + resolveCardTopOffsetAt(cardX, width, radius) - 1.5
          : skyHeight + height + 8;
        const fadeIn = clamp((particle.y + 6) / 34, 0, 1);
        const fadeOut = clamp((limitY - particle.y) / 30 + 0.08, 0, 1);
        const twinkle = 0.84 + 0.16 * Math.sin(elapsedSeconds * 1.7 + particle.twinklePhase);
        const alpha = particle.opacity * fadeIn * fadeOut * twinkle;
        if (alpha <= 0.01) continue;
        const size = particle.radius * 7;
        ctx.globalAlpha = alpha;
        ctx.drawImage(flakeSprite, particle.x - size / 2, particle.y - size / 2, size, size);
      }
      ctx.globalAlpha = 1;
    }

    for (const puff of dust) {
      const alpha = Math.max(0, puff.life / puff.maxLife) * puff.alpha;
      if (alpha <= 0.01) continue;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = `rgb(${palette.dust})`;
      ctx.beginPath();
      ctx.arc(puff.x, puff.y, puff.radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    drawRidge(ctx);
  };

  const spawnDust = (
    x: number,
    y: number,
    velocityX: number,
    velocityY: number,
    life: number,
    puffRadius: number,
    alpha: number,
  ): void => {
    dust.push({
      x,
      y,
      vx: velocityX,
      vy: velocityY,
      life,
      maxLife: life,
      radius: puffRadius,
      alpha,
    });
  };

  const updateScene = (deltaSeconds: number): void => {
    elapsedSeconds += deltaSeconds;
    relaxRidge(ridge, deltaSeconds, elapsedSeconds);

    for (const particle of particles) {
      advanceSnowParticle(particle, deltaSeconds, elapsedSeconds, canvasWidth);
      if (particle.y < skyHeight) continue;
      const cardX = particle.x - PromptSnowConfig.SidePadding;
      if (cardX >= 0 && cardX <= width) {
        const surfaceY = skyHeight + resolveCardTopOffsetAt(cardX, width, radius);
        if (particle.y >= surfaceY) {
          depositSnow(ridge, cardX, 1.05 + particle.layer * 0.85);
          const puffCount = 1 + Math.floor(random() * 2);
          for (let puffIndex = 0; puffIndex < puffCount; puffIndex += 1) {
            spawnDust(
              particle.x + (random() - 0.5) * 6,
              surfaceY - 0.5,
              (random() - 0.5) * (16 + particle.layer * 26),
              -4 - random() * 16,
              0.5 + random() * 0.45,
              0.45 + random() * 0.75,
              0.3 + random() * 0.35,
            );
          }
          respawnSnowParticle(particle, random, canvasWidth, skyHeight);
        }
      } else if (particle.y > skyHeight + height + 14) {
        respawnSnowParticle(particle, random, canvasWidth, skyHeight);
      }
    }

    for (let index = dust.length - 1; index >= 0; index -= 1) {
      const puff = dust[index];
      puff.life -= deltaSeconds;
      if (puff.life <= 0) {
        dust.splice(index, 1);
        continue;
      }
      puff.vy += 46 * deltaSeconds;
      puff.vx *= Math.max(0, 1 - deltaSeconds * 1.4);
      puff.x += puff.vx * deltaSeconds;
      puff.y += puff.vy * deltaSeconds;
    }

    if (frostLevel < PromptSnowConfig.FrostMaxLevel) {
      frostLevel = Math.min(
        PromptSnowConfig.FrostMaxLevel,
        frostLevel + deltaSeconds * PromptSnowConfig.FrostRecoverPerSecond,
      );
      syncFrostOpacity();
    }
  };

  const frame = (timestamp: number): void => {
    if (!running || destroyed) return;
    const deltaSeconds = Math.min(0.05, Math.max(0.001, (timestamp - lastFrameTime) / 1000));
    lastFrameTime = timestamp;
    updateScene(deltaSeconds);
    drawFrame();
    animationFrameId = window.requestAnimationFrame(frame);
  };

  const startLoop = (): void => {
    if (destroyed || reducedMotion || running) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    running = true;
    lastFrameTime = nowMs();
    animationFrameId = window.requestAnimationFrame(frame);
  };

  const stopLoop = (): void => {
    running = false;
    if (animationFrameId) {
      window.cancelAnimationFrame(animationFrameId);
      animationFrameId = 0;
    }
  };

  const handleVisibilityChange = (): void => {
    if (document.hidden) {
      stopLoop();
    } else {
      startLoop();
    }
  };

  const typing = (changedCharacters: number): void => {
    if (destroyed || width <= 0) return;
    const normalizedDelta = clamp(changedCharacters, 1, 80);
    const frostMelt = Math.min(0.82, 0.11 + normalizedDelta * 0.002);
    frostLevel = Math.max(PromptSnowConfig.FrostMinLevel, frostLevel * (1 - frostMelt));
    syncFrostOpacity();

    const now = nowMs();
    if (now - lastRidgeMeltAt >= PromptSnowConfig.TypingMeltIntervalMs) {
      lastRidgeMeltAt = now;
      thinRidge(ridge, 0.74);
      for (let index = 0; index < 3; index += 1) {
        const cardX = random() * width;
        const surfaceY = skyHeight
          + resolveCardTopOffsetAt(cardX, width, radius)
          - sampleRidgeHeight(ridge, cardX);
        spawnDust(
          PromptSnowConfig.SidePadding + cardX,
          surfaceY,
          (random() - 0.5) * 26,
          -4 - random() * 14,
          0.45 + random() * 0.35,
          0.5 + random() * 0.9,
          0.4 + random() * 0.35,
        );
      }
    }
    if (reducedMotion || !running) drawFrame();
  };

  const burst = (): void => {
    if (destroyed || width <= 0) return;
    thinRidge(ridge, 0.04);
    frostLevel = Math.max(PromptSnowConfig.FrostMinLevel, frostLevel * 0.55);
    syncFrostOpacity();

    const burstCount = clamp(Math.round(width / 26), 14, 34);
    for (let index = 0; index < burstCount; index += 1) {
      const cardX = random() * width;
      const surfaceY = skyHeight
        + resolveCardTopOffsetAt(cardX, width, radius)
        - sampleRidgeHeight(ridge, cardX) * random();
      spawnDust(
        PromptSnowConfig.SidePadding + cardX,
        surfaceY,
        (random() - 0.5) * 170,
        -22 - random() * 86,
        0.65 + random() * 0.9,
        0.7 + random() * 1.5,
        0.55 + random() * 0.4,
      );
    }
    for (const particle of particles) {
      particle.x += (random() - 0.5) * 10;
    }
    if (reducedMotion || !running) drawFrame();
  };

  const resize = (nextWidth: number, nextHeight: number, nextRadius: number): void => {
    if (destroyed) return;
    if (nextWidth <= 0 || nextHeight <= 0) return;
    const safeWidth = Math.round(nextWidth);
    const safeHeight = Math.round(nextHeight);
    const safeRadius = Math.max(0, Math.round(nextRadius));
    if (
      safeWidth === width
      && safeHeight === height
      && safeRadius === radius
      && canvasWidth > 0
    ) {
      return;
    }
    const previousWidth = width;
    width = safeWidth;
    height = safeHeight;
    radius = safeRadius;
    skyHeight = resolvePromptSnowSkyHeight(width);
    canvasWidth = width + PromptSnowConfig.SidePadding * 2;

    dpr = Math.min(
      PromptSnowConfig.MaxDevicePixelRatio,
      Math.max(1, window.devicePixelRatio || 1),
    );
    skyCanvas.width = Math.max(1, Math.round(canvasWidth * dpr));
    skyCanvas.height = Math.max(1, Math.round((skyHeight + height) * dpr));
    skyCanvas.style.left = `-${PromptSnowConfig.SidePadding}px`;
    skyCanvas.style.top = `-${skyHeight}px`;
    skyCanvas.style.width = `${canvasWidth}px`;
    skyCanvas.style.height = `${skyHeight + height}px`;

    frostCanvas.width = Math.max(1, Math.round(width * dpr));
    frostCanvas.height = Math.max(1, Math.round(height * dpr));
    frostCanvas.style.width = `${width}px`;
    frostCanvas.style.height = `${height}px`;

    if (ridge.heights.length <= 1 || previousWidth <= 0) {
      ridge = createSnowRidge(width, PromptSnowConfig.RidgeColumnWidth, PromptSnowConfig.DefaultSeed, elapsedSeconds);
    } else {
      ridge = resizeSnowRidge(ridge, width);
    }

    const targetParticleCount = resolvePromptSnowParticleCount(canvasWidth);
    if (particles.length === 0) {
      particles = Array.from(
        { length: targetParticleCount },
        () => createSnowParticle(random, canvasWidth, skyHeight),
      );
    } else {
      while (particles.length < targetParticleCount) {
        particles.push(createSnowParticle(random, canvasWidth, skyHeight, true));
      }
      if (particles.length > targetParticleCount) {
        particles.length = targetParticleCount;
      }
      for (const particle of particles) {
        particle.x = Math.min(particle.x, canvasWidth + 8);
      }
    }

    buildFlakeSprite();
    renderFrostLayer();
    syncFrostOpacity();
    drawFrame();
    startLoop();
  };

  const themeObserver = new MutationObserver(() => {
    const nextPalette = resolveSnowPalette();
    if (nextPalette.dark === palette.dark) return;
    palette = nextPalette;
    buildFlakeSprite();
    renderFrostLayer();
    drawFrame();
  });
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-theme'],
  });
  document.addEventListener('visibilitychange', handleVisibilityChange);

  const destroy = (): void => {
    destroyed = true;
    stopLoop();
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    themeObserver.disconnect();
  };

  return { resize, typing, burst, destroy };
};

export interface PromptSnowEffectProps {
  active: boolean;
  /** Length of the text currently in the prompt; changes drive the melt and burst reactions. */
  textLength: number;
  hostRef: React.RefObject<HTMLDivElement>;
}

const PromptSnowEffect: React.FC<PromptSnowEffectProps> = ({
  active,
  textLength,
  hostRef,
}) => {
  const skyCanvasRef = useRef<HTMLCanvasElement>(null);
  const frostCanvasRef = useRef<HTMLCanvasElement>(null);
  const controllerRef = useRef<SnowSceneController | null>(null);
  const previousTextLengthRef = useRef(textLength);

  useEffect(() => {
    if (!active) return undefined;
    const host = hostRef.current;
    const skyCanvas = skyCanvasRef.current;
    const frostCanvas = frostCanvasRef.current;
    if (!host || !skyCanvas || !frostCanvas) return undefined;

    const controller = createSnowScene(skyCanvas, frostCanvas);
    controllerRef.current = controller;
    const syncSize = (): void => {
      const computed = window.getComputedStyle(host);
      const parsedRadius = Number.parseFloat(computed.borderTopLeftRadius);
      controller.resize(
        host.clientWidth,
        host.clientHeight,
        Number.isFinite(parsedRadius) ? parsedRadius : 0,
      );
    };
    syncSize();
    const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(syncSize) : null;
    resizeObserver?.observe(host);
    window.addEventListener('resize', syncSize);
    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener('resize', syncSize);
      controller.destroy();
      controllerRef.current = null;
    };
  }, [active, hostRef]);

  useEffect(() => {
    const previousLength = previousTextLengthRef.current;
    previousTextLengthRef.current = textLength;
    if (!active || previousLength === textLength) return;
    const controller = controllerRef.current;
    if (!controller) return;
    if (textLength === 0 && previousLength > 0) {
      controller.burst();
      return;
    }
    controller.typing(Math.abs(textLength - previousLength));
  }, [active, textLength]);

  if (!active) return null;

  return (
    <>
      <canvas
        ref={frostCanvasRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
          zIndex: 12,
          borderRadius: 'inherit',
        }}
      />
      <canvas
        ref={skyCanvasRef}
        aria-hidden="true"
        className="pointer-events-none absolute"
        style={{ position: 'absolute', pointerEvents: 'none', zIndex: 13 }}
      />
    </>
  );
};

export default PromptSnowEffect;
