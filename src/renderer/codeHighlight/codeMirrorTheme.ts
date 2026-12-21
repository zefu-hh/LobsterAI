import { HighlightStyle } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';

/**
 * Shared CodeMirror highlighting for chat snippets, artifact previews and
 * fullscreen readers. Colors are CSS variables so skins and every built-in
 * theme recolor existing editors without re-creating their extensions.
 */
export const themeCodeHighlightStyle = HighlightStyle.define([
  { tag: t.keyword, color: 'var(--code-keyword)' },
  { tag: [t.name, t.character, t.propertyName, t.macroName], color: 'var(--code-name)' },
  { tag: [t.function(t.variableName), t.labelName], color: 'var(--code-function)' },
  { tag: [t.color, t.constant(t.name), t.standard(t.name)], color: 'var(--code-constant)' },
  { tag: [t.definition(t.name), t.separator], color: 'var(--code-fg)' },
  { tag: [t.typeName, t.className, t.number, t.changed, t.annotation, t.modifier, t.self, t.namespace], color: 'var(--code-type)' },
  { tag: [t.operator, t.operatorKeyword, t.url, t.escape, t.regexp, t.special(t.string)], color: 'var(--code-operator)' },
  { tag: [t.meta, t.comment], color: 'var(--code-comment)' },
  { tag: t.strong, fontWeight: 'bold' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.link, color: 'var(--code-link)', textDecoration: 'underline' },
  { tag: t.heading, fontWeight: 'bold', color: 'var(--code-heading)' },
  { tag: [t.atom, t.bool, t.special(t.variableName)], color: 'var(--code-constant)' },
  { tag: [t.processingInstruction, t.string, t.inserted], color: 'var(--code-string)' },
  { tag: t.deleted, color: 'var(--code-invalid)' },
  { tag: t.invalid, color: 'var(--code-invalid)' },
]);
