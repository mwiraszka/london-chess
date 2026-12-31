// Signed with a true minus, which is as wide as a plus
export function formatRatingChange(change: number): string {
  if (change === 0) {
    return '0';
  }
  return `${change > 0 ? '+' : '\u2212'}${Math.abs(change)}`;
}
