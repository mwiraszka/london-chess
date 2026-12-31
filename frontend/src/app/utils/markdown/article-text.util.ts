import removeMd from 'remove-markdown';

import { Article } from '@app/models';

const DESCRIPTION_LENGTH = 200;

// Keeps bullet points as <br> and a dot, for a preview shown as HTML
export function stripArticleMarkdown(markdown: string): string {
  return removeMd(
    markdown
      .replace(/^#{1,6}\s+.+$/gm, '')
      .replace(/^[ \t]*[-*]\s+/gm, '\uE001')
      .replace(/{{{[^}]+}}}(?:\(\(\([^)]+\)\)\))?(?:<<<.*?>>>)?/gs, ''),
  )
    .replace(/\|--/g, '')
    .replace(/\|/g, '')
    .replace(/&#39;/g, "'")
    .replace(/\n/g, ' ')
    .replace(/\s*\uE001/g, '<br>\u2022 ')
    .replace(/^<br>/, '')
    .trim();
}

// The opening of an article as plain text, or its title when it holds only headings and
// tables
export function articleDescription({
  body,
  title,
}: Pick<Article, 'body' | 'title'>): string {
  const text = stripArticleMarkdown(body.replace(/^\s*\|.*$/gm, ''))
    .replace(/<br>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) {
    return title;
  }
  return text.length > DESCRIPTION_LENGTH
    ? `${text.slice(0, DESCRIPTION_LENGTH - 3).trimEnd()}...`
    : text;
}
