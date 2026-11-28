export const taskCode = (id: number) => `TSK-${String(id).padStart(6, '0')}`;
export const instanceCode = (id: number) => `TI-${String(id).padStart(6, '0')}`;

/** Accepts "TI-000456", "ti-456", "TSK-12" or a bare number. Returns what kind of id it looked like. */
export function parseCode(q: string): { kind: 'instance' | 'task' | 'any'; id: number } | null {
  const m = /^\s*(TI|TSK)?[-\s]?0*(\d{1,9})\s*$/i.exec(q);
  if (!m) return null;
  const id = Number(m[2]);
  const p = (m[1] || '').toUpperCase();
  return { kind: p === 'TI' ? 'instance' : p === 'TSK' ? 'task' : 'any', id };
}
