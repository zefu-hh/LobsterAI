import {
  type CoworkSelectedTextSnippet,
  CoworkSelectedTextSource,
} from '../../../shared/cowork/selectedText';
import { i18nService } from '../../services/i18n';

export const getSelectedTextSnippetSourceLabel = (snippet: CoworkSelectedTextSnippet): string => {
  if (snippet.sourceTitle?.trim()) return snippet.sourceTitle.trim();
  const sourceType = snippet.sourceType ?? snippet.sourceMessageType;
  if (sourceType === CoworkSelectedTextSource.ArtifactMarkdown) {
    return i18nService.t('coworkSelectedTextArtifactMarkdownSource');
  }
  if (sourceType === CoworkSelectedTextSource.ArtifactText) {
    return i18nService.t('coworkSelectedTextArtifactTextSource');
  }
  return '';
};

/** Title line for a reference card: the user's comment, then where the excerpt came from. */
export const getSelectedTextSnippetTitle = (snippet: CoworkSelectedTextSnippet): string => {
  const comment = snippet.comment?.trim();
  if (comment) return comment;
  return getSelectedTextSnippetSourceLabel(snippet) || i18nService.t('coworkSelectedTextReference');
};

/** Single-line preview wrapped in typographic quotes, matching the Codex reference card. */
export const getSelectedTextQuotedPreview = (text: string): string => {
  const singleLine = text.replace(/\s*\r?\n\s*/g, ' ').trim();
  return `“${singleLine}”`;
};

export const updateSelectedTextSnippetComment = (
  snippets: CoworkSelectedTextSnippet[],
  snippetId: string,
  comment: string,
): CoworkSelectedTextSnippet[] => {
  const trimmed = comment.trim();
  return snippets.map((snippet) => {
    if (snippet.id !== snippetId) return snippet;
    const next = { ...snippet };
    if (trimmed) next.comment = trimmed;
    else delete next.comment;
    return next;
  });
};
