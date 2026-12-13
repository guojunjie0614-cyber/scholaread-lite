export { collapseOverprints } from '@shared/pdf-overprints';

/** Large central diagonal overlays can span several unrelated text rows.
 * A candidate is only excluded if the document repeats its text and placement. */
export function diagonalOverlayKey(text: string, tx: number[], width: number, height: number): string | null {
  const [a, b, , , x, y] = tx;
  if (!b || !a || text.length > 96 || Math.abs(a / b) < .5 || Math.abs(a / b) > 2 ||
      Math.hypot(a, b) < Math.min(width, height) * .08 ||
      x < width * .15 || x > width * .85 || y < height * .15 || y > height * .85) return null;
  return [width, height, ...tx].map(n => Math.round(n * 10)).join(':') + ':' + text;
}
