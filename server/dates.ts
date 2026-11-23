/**
 * Business calendar. Sales days, due dates, report ranges and document codes
 * (DH-/PN-/CS-…) are Vietnamese calendar days — NOT UTC days. Without this an
 * order placed at 06:30 in Hà Nội (23:30 UTC the day before) was counted in
 * yesterday's revenue and got yesterday's order code.
 *
 *   APP_TIMEZONE  IANA zone (default Asia/Ho_Chi_Minh)
 *
 * Importing this module also pins the process time zone (unless TZ is already
 * set), so plain `getHours()` / `getDate()` elsewhere follow the same calendar.
 */
export const APP_TIMEZONE = process.env.APP_TIMEZONE || 'Asia/Ho_Chi_Minh';
if (!process.env.TZ) process.env.TZ = APP_TIMEZONE;

const DAY_MS = 86_400_000;
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: APP_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' });

/**
 * Calendar day (YYYY-MM-DD) in the business time zone of a Date, epoch ms, ISO
 * timestamp or "YYYY-MM-DD HH:mm" string. A bare YYYY-MM-DD is returned as-is.
 */
export function dayOf(v: string | number | Date = new Date()): string {
  if (typeof v === 'string') {
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
    if (!v) return '';
  }
  const d = v instanceof Date ? v : new Date(typeof v === 'string' && !v.includes('T') ? v.replace(' ', 'T') : v);
  if (Number.isNaN(d.getTime())) return '';
  return fmt.format(d);
}

/** Today in the business time zone. */
export const todayYmd = (now = new Date()) => dayOf(now);

/** Pure calendar arithmetic on a day (or timestamp → its business day). */
export function addDaysYmd(day: string | Date, days: number): string {
  return new Date(Date.parse(`${dayOf(day)}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Whole calendar days from `from` to `to` (positive when `to` is later). */
export function daysBetweenYmd(from: string | Date, to: string | Date = new Date()): number {
  return Math.round((Date.parse(`${dayOf(to)}T00:00:00Z`) - Date.parse(`${dayOf(from)}T00:00:00Z`)) / DAY_MS);
}

/** "YYMMDD" of the business day — the date part of document codes. */
export const codeDay = (now = new Date()) => dayOf(now).slice(2).replace(/-/g, '');
