/** Padding, das ein Eingabefeld braucht, damit die Zahl nicht unter die Einheit läuft. */
export const unitPaddingClass = (unit: string) => (unit.length >= 4 ? 'pr-14' : unit.length === 3 ? 'pr-11' : unit.length === 2 ? 'pr-9' : 'pr-8');
