const PALETTE = [
  "#e11d48",
  "#d97706",
  "#16a34a",
  "#0891b2",
  "#2563eb",
  "#7c3aed",
  "#c026d3",
  "#ea580c",
] as const;

export interface CursorColor {
  color: string;
  light: string;
}

export function colorForUser(userId: string): CursorColor {
  let hash = 0;
  for (let i = 0; i < userId.length; i += 1) {
    hash = (hash * 31 + userId.charCodeAt(i)) >>> 0;
  }
  const color = PALETTE[hash % PALETTE.length] ?? PALETTE[0];
  return { color, light: `${color}33` };
}
