const IST = 'Asia/Kolkata';

/** Ensures the ISO string is treated as UTC (adds Z if missing). */
const toUTC = (iso: string) => iso.endsWith('Z') ? iso : iso + 'Z';

/** Format a UTC ISO string as IST time only: "11:21 AM" */
export const fmtTimeIST = (iso?: string | null): string => {
  if (!iso) return '';
  return new Date(toUTC(iso)).toLocaleTimeString('en-IN', {
    timeZone: IST, hour: '2-digit', minute: '2-digit', hour12: true,
  });
};

/** Format a UTC ISO string as full IST date+time: "23 Nov 2026, 11:21 AM" */
export const fmtDateTimeIST = (iso?: string | null): string => {
  if (!iso) return '—';
  return new Date(toUTC(iso)).toLocaleString('en-IN', {
    timeZone: IST, day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: true,
  });
};

/** Format a UTC ISO string as IST date only: "23 Nov 2026" */
export const fmtDateIST = (iso?: string | null): string => {
  if (!iso) return '—';
  return new Date(toUTC(iso)).toLocaleDateString('en-IN', {
    timeZone: IST, day: 'numeric', month: 'short', year: 'numeric',
  });
};

/** "X min ago / X h ago" using IST clock, falls back to full date+time */
export const fmtRelativeIST = (iso?: string | null): string => {
  if (!iso) return '';
  const d = new Date(toUTC(iso));
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)} h ago`;
  return fmtDateTimeIST(iso);
};

/** Current IST time as "HH:MM AM/PM" (for scan history etc.) */
export const nowTimeIST = (): string =>
  new Date().toLocaleTimeString('en-IN', { timeZone: IST, hour: '2-digit', minute: '2-digit', hour12: true });

/** Today's date as shown under the page titles, e.g. "9 Dec, 2026" (same as the admin dashboard). */
export const todayLabel = (): string => {
  const d = new Date();
  return `${d.getDate()} ${d.toLocaleDateString('en-GB', { month: 'short' })}, ${d.getFullYear()}`;
};
