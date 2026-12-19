import { ModelThinkingLevel } from '@shared/providers/modelThinking';

export interface ThinkingSliderAccent {
  /** Colour the filled track takes at its left end. */
  from: string;
  /** Colour the filled track takes where it meets the thumb. */
  color: string;
  /** Translucent halo under the thumb, so the gear colour reads at a glance. */
  glow: string;
}

interface ThinkingLevelHues {
  from: string;
  color: string;
}

/**
 * One hue per thinking gear, cool to hot, so the slider itself shows how hard
 * the model is allowed to think: off and minimal stay calm, low turns green,
 * the middle gears warm into amber and orange, and the top gears turn red and
 * violet.
 */
const THINKING_LEVEL_HUES: Record<ModelThinkingLevel, ThinkingLevelHues> = {
  [ModelThinkingLevel.Off]: { from: '#CBD5E1', color: '#94A3B8' },
  [ModelThinkingLevel.Minimal]: { from: '#7DD3FC', color: '#38BDF8' },
  [ModelThinkingLevel.Low]: { from: '#6EE7B7', color: '#10B981' },
  [ModelThinkingLevel.Medium]: { from: '#FCD34D', color: '#F59E0B' },
  [ModelThinkingLevel.High]: { from: '#FDBA74', color: '#F97316' },
  [ModelThinkingLevel.XHigh]: { from: '#FDA4AF', color: '#F43F5E' },
  [ModelThinkingLevel.Max]: { from: '#D8B4FE', color: '#A855F7' },
};

const FALLBACK_LEVEL: ModelThinkingLevel = ModelThinkingLevel.Medium;

/**
 * The track is a long strip, not a pill: a rectangle whose four corners are
 * only slightly rounded, so the ends read as square.
 */
export const THINKING_TRACK_HEIGHT = 16;
export const THINKING_TRACK_RADIUS = 5;

/**
 * The thumb is a slim vertical rectangle with rounded corners. It is only a
 * hair taller than the track, so its top and bottom sit almost flush with the
 * strip instead of standing proud of it.
 */
export const THINKING_THUMB_WIDTH = 6;
export const THINKING_THUMB_HEIGHT = 18;
export const THINKING_THUMB_RADIUS = 2;

/** Half a thumb, so the first and last gear never overhang the track's ends. */
export const THINKING_TRACK_INSET = THINKING_THUMB_WIDTH / 2;

const parseHex = (hex: string): [number, number, number] => {
  const value = hex.replace('#', '');
  return [
    Number.parseInt(value.slice(0, 2), 16),
    Number.parseInt(value.slice(2, 4), 16),
    Number.parseInt(value.slice(4, 6), 16),
  ];
};

export const hexToRgba = (hex: string, alpha: number): string => {
  const [red, green, blue] = parseHex(hex);
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
};

/** Colours for the gear the slider currently sits on; unknown gears use the middle hue. */
export const thinkingLevelAccent = (level: ModelThinkingLevel | undefined): ThinkingSliderAccent => {
  const hues = (level && THINKING_LEVEL_HUES[level]) || THINKING_LEVEL_HUES[FALLBACK_LEVEL];
  return { ...hues, glow: hexToRgba(hues.color, 0.38) };
};

/** The filled part of the track: dimmer where it leaves the previous gear, full strength under the thumb. */
export const thinkingSliderFill = (accent: ThinkingSliderAccent): string => (
  `linear-gradient(90deg, ${accent.from} 0%, ${accent.color} 100%)`
);

/** Where a gear sits along the track, 0 at the first gear and 1 at the last. */
export const thinkingGearPosition = (index: number, count: number): number => (
  count <= 1 ? 0.5 : index / (count - 1)
);

/**
 * The CSS offset of a gear's centre, inset by half a thumb at both ends so no
 * thumb overhangs the track. The same expression sizes the coloured fill, which
 * reaches from the track's left edge to the thumb's centre: at the lowest gear
 * that leaves a coloured sliver under the thumb, so the first gear reads as
 * chosen rather than as an empty track.
 */
export const thinkingGearOffset = (position: number): string => (
  `calc(${THINKING_TRACK_INSET}px + (100% - ${THINKING_TRACK_INSET * 2}px) * ${position})`
);
