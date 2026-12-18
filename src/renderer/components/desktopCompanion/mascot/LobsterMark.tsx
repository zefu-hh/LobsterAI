import { useId } from 'react';

/** The Beam-L glyph of the app icon (build/icons), centered on a 100×100 dark disc; keep the two in step. */
const GLYPH_PATH = 'M26.58 23.14L44.2 23.14L36.9 64.39L76.43 57.09L76.43 74.71L26.58 74.71Z';

interface LobsterMarkProps {
  size: number;
  className?: string;
}

/** The default companion: the app icon's Beam-L on a round badge, the same at every mood. */
export default function LobsterMark({ size, className }: LobsterMarkProps) {
  const id = useId().replace(/:/g, '');
  return (
    <svg className={`lobster-mark ${className ?? ''}`} viewBox="0 0 100 100" width={size} height={size} aria-hidden="true">
      <defs>
        <linearGradient id={`${id}-disc`} x1=".15" y1=".05" x2=".85" y2=".95">
          <stop offset="0" stopColor="#2B2B33" />
          <stop offset=".5" stopColor="#16161C" />
          <stop offset="1" stopColor="#0A0A0C" />
        </linearGradient>
        <linearGradient id={`${id}-rim`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity=".38" />
          <stop offset=".5" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={`${id}-glyph`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#FCFAF5" />
          <stop offset="1" stopColor="#EFEADD" />
        </linearGradient>
      </defs>
      <circle cx="50" cy="50" r="50" fill={`url(#${id}-disc)`} />
      <circle cx="50" cy="50" r="49.25" fill="none" stroke={`url(#${id}-rim)`} strokeWidth="1.5" />
      <path d={GLYPH_PATH} fill={`url(#${id}-glyph)`} />
    </svg>
  );
}
