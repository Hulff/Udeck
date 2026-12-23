export function normalizeScorePercent(score: number | null | undefined): number | null {
  if (typeof score !== "number" || !Number.isFinite(score)) {
    return null;
  }
  const scaled = score <= 1 && score >= 0 ? score * 100 : score;
  return Math.min(100, Math.max(0, Math.round(scaled)));
}

export function formatScorePercent(score: number | null | undefined): string | null {
  const pct = normalizeScorePercent(score);
  return pct === null ? null : `${pct}%`;
}
