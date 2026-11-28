/** Maps overall scroll progress (0..1) onto the active feature and its local progress (0..1). */
export function featureProgress(progress: number, count: number): { index: number; local: number } {
  const p = Math.min(1, Math.max(0, progress));
  const scaled = p * count;
  const index = Math.min(count - 1, Math.floor(scaled));
  return { index, local: Math.min(1, scaled - index) };
}
