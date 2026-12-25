import { useEffect, useState } from 'react';

export const PALETTES = [
  { id: 'onetask', name: 'OneTask', swatch: ['#1463b4', '#7fcaf5', '#ff9a3d'] },
  { id: 'mac', name: 'macOS', swatch: ['#1c1c1e', '#0a84ff', '#64d2ff'] },
  { id: 'ocean', name: 'Ocean', swatch: ['#0f2f4f', '#38bdf8', '#7cc8ff'] },
  { id: 'graphite', name: 'Graphite gold', swatch: ['#22252b', '#d4af37', '#e7c873'] },
  { id: 'champagne', name: 'Champagne', swatch: ['#1c1a17', '#e7c98c', '#ead3a2'] },
  { id: 'rosegold', name: 'Rosé gold', swatch: ['#35262b', '#e8a898', '#f2c1b5'] },
  { id: 'sapphire', name: 'Sapphire gold', swatch: ['#132a5e', '#eab308', '#f3d58a'] },
  { id: 'pearl', name: 'Pearl', swatch: ['#37342f', '#f5eee1', '#efe6d6'] },
  { id: 'arctic', name: 'Arctic', swatch: ['#26394a', '#67e8f9', '#a5f3fc'] },
  { id: 'mocha', name: 'Mocha', swatch: ['#33251d', '#d97706', '#e8c39e'] },
  { id: 'mono', name: 'Monochrome', swatch: ['#2a2a2d', '#a1a1aa', '#f4f4f5'] },
] as const;
const IDS: string[] = PALETTES.map((p) => p.id);
export type PaletteId = (typeof PALETTES)[number]['id'];

const read = (): PaletteId => { try { const v = localStorage.getItem('tf-palette') ?? ''; return (IDS.includes(v) ? v : 'onetask') as PaletteId; } catch { return 'onetask'; } };
const listeners = new Set<(p: PaletteId) => void>();

export function setPalette(p: PaletteId) {
  document.documentElement.setAttribute('data-palette', p);
  try { localStorage.setItem('tf-palette', p); } catch { /* private mode */ }
  listeners.forEach((l) => l(p));
}

/** Current colour palette, kept in sync across every picker on the page. */
export function usePalette(): [PaletteId, (p: PaletteId) => void] {
  const [p, setP] = useState<PaletteId>(read);
  useEffect(() => { listeners.add(setP); return () => { listeners.delete(setP); }; }, []);
  return [p, setPalette];
}
