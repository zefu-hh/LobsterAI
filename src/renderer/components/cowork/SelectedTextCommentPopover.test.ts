import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import { i18nService } from '../../services/i18n';
import SelectedTextCommentPopover from './SelectedTextCommentPopover';

test('renders the floating optional comment input with a confirm button', () => {
  const previousLanguage = i18nService.getLanguage();
  i18nService.setLanguage('zh', { persist: false });
  try {
    const html = renderToStaticMarkup(React.createElement(SelectedTextCommentPopover, {
      left: 120,
      top: 80,
      value: '',
      maxLength: 500,
      onChange: () => {},
      onSubmit: () => {},
      onCancel: () => {},
    }));

    expect(html).toContain('data-cowork-selected-text-action');
    expect(html).toContain('添加可选评论…');
    expect(html).toContain('aria-label="确认引用"');
    expect(html.match(/<button/g)).toHaveLength(1);
  } finally {
    i18nService.setLanguage(previousLanguage, { persist: false });
  }
});
