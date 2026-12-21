import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import {
  type CoworkSelectedTextSnippet,
  CoworkSelectedTextSource,
} from '../../../shared/cowork/selectedText';
import { i18nService } from '../../services/i18n';
import SelectedTextReferenceCards from './SelectedTextReferenceCards';

const createSnippet = (
  text: string,
  overrides: Partial<CoworkSelectedTextSnippet> = {},
): CoworkSelectedTextSnippet => ({
  id: `snippet-${text.length}`,
  text,
  sourceMessageId: 'assistant-1',
  sourceMessageType: CoworkSelectedTextSource.AssistantMessage,
  createdAt: 1,
  ...overrides,
});

test('renders a codex-style reference card with the comment title and quoted preview', () => {
  const previousLanguage = i18nService.getLanguage();
  i18nService.setLanguage('zh', { persist: false });
  try {
    const html = renderToStaticMarkup(React.createElement(SelectedTextReferenceCards, {
      snippets: [
        createSnippet('已只给当前 Codex 安装 agy-fast MCP，Antigravity 插件未改动。', {
          id: 'reference-1',
          comment: '这个插件是什么',
        }),
      ],
      onUpdateComment: () => {},
      onRemove: () => {},
    }));

    expect(html).toContain('这个插件是什么');
    expect(html).toContain('“已只给当前 Codex 安装 agy-fast MCP，Antigravity 插件未改动。”');
    expect(html).toContain('aria-label="更多操作"');
    expect(html).not.toContain('<input');
  } finally {
    i18nService.setLanguage(previousLanguage, { persist: false });
  }
});

test('renders a fallback title when a reference has no comment', () => {
  const previousLanguage = i18nService.getLanguage();
  i18nService.setLanguage('zh', { persist: false });
  try {
    const html = renderToStaticMarkup(React.createElement(SelectedTextReferenceCards, {
      snippets: [
        createSnippet('quoted text', { id: 'reference-2' }),
        createSnippet('docs excerpt', {
          id: 'reference-3',
          sourceType: CoworkSelectedTextSource.ArtifactMarkdown,
          sourceId: 'artifact-1',
          artifactId: 'artifact-1',
          sourceTitle: 'README.md',
          createdAt: 2,
        }),
      ],
      onUpdateComment: () => {},
      onRemove: () => {},
    }));

    expect(html).toContain('已选文本');
    expect(html).toContain('README.md');
    expect(html).toContain('“quoted text”');
    expect(html).toContain('“docs excerpt”');
  } finally {
    i18nService.setLanguage(previousLanguage, { persist: false });
  }
});
