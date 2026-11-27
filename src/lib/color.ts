/** Pick a readable foreground color for text/icons on top of an accent hex. */
export function accentForeground(accent: string): string {
  const hex = accent.replace("#", "");
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return "#E6EBF3";
  const r = parseInt(hex.slice(0, 2), 16) / 255;
  const g = parseInt(hex.slice(2, 4), 16) / 255;
  const b = parseInt(hex.slice(4, 6), 16) / 255;
  const toLinear = (c: number) =>
    c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  const luminance = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
  return luminance > 0.42 ? "#14100a" : "#E6EBF3";
}
