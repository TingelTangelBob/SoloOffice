/**
 * Prüft, ob eine Firmenfarbe als Akzent taugt. Primär- und Sekundärfarben
 * färben Schaltflächen, Markierungen und Tönungen, dürfen aber den Hell- oder
 * Dunkelmodus nicht bestimmen. Sehr dunkle Farben wie Schiefergrau oder
 * Marineschwarz würden sonst die gesamte Oberfläche abdunkeln.
 *
 * Eine Farbe gilt nur als Akzent, wenn sie sowohl auf Weiß als auch auf der
 * dunklen Fläche des Dunkelmodus mindestens 3:1 Kontrast erreicht.
 */

const LIGHT_SURFACE = '#ffffff';
/** Dunkle Karte im Dunkelmodus; siehe `#app-shell[data-theme="dark"]` in index.css. */
const DARK_SURFACE = '#141416';
const MIN_ACCENT_CONTRAST = 3;

function parseHex(hex: string): [number, number, number] | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return null;
  const value = parseInt(match[1], 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function relativeLuminance(hex: string): number {
  const rgb = parseHex(hex);
  if (!rgb) return 0;
  const [r, g, b] = rgb.map(channel => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(foreground: string, background: string): number {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  const [light, dark] = a > b ? [a, b] : [b, a];
  return (light + 0.05) / (dark + 0.05);
}

export function isUsableAccentColor(hex: string): boolean {
  if (!parseHex(hex)) return false;
  return contrastRatio(hex, LIGHT_SURFACE) >= MIN_ACCENT_CONTRAST
    && contrastRatio(hex, DARK_SURFACE) >= MIN_ACCENT_CONTRAST;
}
