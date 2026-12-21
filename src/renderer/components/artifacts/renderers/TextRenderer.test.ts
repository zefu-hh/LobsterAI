import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import { type Artifact, ArtifactTypeValue } from '@/types/artifact';

import TextRenderer from './TextRenderer';

const createArtifact = (content: string, fileName: string): Artifact => ({
  id: 'artifact-text',
  messageId: 'message-1',
  sessionId: 'session-1',
  type: ArtifactTypeValue.Text,
  title: fileName,
  content,
  fileName,
  createdAt: 1,
});

test('plain text preview uses theme surface and text tokens instead of fixed colors', () => {
  const html = renderToStaticMarkup(React.createElement(TextRenderer, {
    artifact: createArtifact('第一行\n第二行', 'notes.txt'),
  }));

  expect(html).toContain('bg-background text-foreground');
  expect(html).not.toContain('#282c34');
  expect(html).not.toContain('#abb2bf');
  expect(html).not.toContain('#f0f2f5');
  expect(html).not.toContain('#383a42');
});

test('csv preview default text view uses theme tokens instead of fixed colors', () => {
  const html = renderToStaticMarkup(React.createElement(TextRenderer, {
    artifact: createArtifact('name,value\nalpha,1', 'data.csv'),
  }));

  expect(html).toContain('bg-background text-foreground');
  expect(html).not.toContain('#282c34');
  expect(html).not.toContain('#f0f2f5');
});
