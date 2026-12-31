import { articleDescription } from './article-text.util';

describe('articleDescription', () => {
  it('should describe an article in plain text, without its headings', () => {
    const body =
      '## A tense finish\n\nThe **final** round.\n\n- Five rounds\n- Six players';

    const description = articleDescription({ body, title: 'Final round' });

    expect(description).toBe('The final round. \u2022 Five rounds \u2022 Six players');
  });

  it('should cut a long article short', () => {
    const description = articleDescription({ body: 'a'.repeat(300), title: 'Long' });

    expect(description).toBe(`${'a'.repeat(197)}...`);
  });

  it('should fall back to the title of an article that is only a table', () => {
    const body = '## Open\n\n| # | Name |\n|--|--|\n| 1 | One |';

    const description = articleDescription({ body, title: 'Blitz results' });

    expect(description).toBe('Blitz results');
  });
});
