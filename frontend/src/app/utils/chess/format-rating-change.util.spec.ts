import { formatRatingChange } from './format-rating-change.util';

describe('formatRatingChange', () => {
  it('should sign a rise and a fall, and leave no change unsigned', () => {
    const labels = [120, -45, 0].map(formatRatingChange);

    expect(labels).toEqual(['+120', '\u221245', '0']);
  });
});
