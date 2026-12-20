import './skinPresentation.css';

import React from 'react';

import { resolveSkinBackdropVisibility } from '../../../shared/skin/presentation';
import { useSkin } from '../../providers/SkinProvider';
import { buildSkinPresentationStyle } from '../../services/skinPresentationStyle';

interface SkinPresentationScopeProps extends React.HTMLAttributes<HTMLDivElement> {
  enabled: boolean;
}

const SkinPresentationScope: React.FC<SkinPresentationScopeProps> = ({
  children,
  enabled,
  style,
  ...props
}) => {
  const { activeSkin } = useSkin();
  const presentation = enabled ? activeSkin?.presentation : undefined;

  return (
    <div
      {...props}
      data-skin-presentation={presentation?.mode}
      data-skin-software-compositing={presentation ? activeSkin?.softwareCompositing : undefined}
      data-skin-static-particles={presentation ? activeSkin?.staticParticles : undefined}
      data-skin-backdrop-visibility={presentation ? resolveSkinBackdropVisibility(presentation) : undefined}
      style={presentation ? { ...style, ...buildSkinPresentationStyle(presentation) } : style}
    >
      {children}
    </div>
  );
};

export default SkinPresentationScope;
