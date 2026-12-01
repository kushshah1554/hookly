export const formatTime = (iso: string) => new Date(iso).toLocaleString();
export const formatPercent = (value: number | null) =>
  value === null ? '–' : `${(value * 100).toFixed(1)}%`;
export const shortId = (id: string) => id.slice(0, 8);
