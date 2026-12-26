/**
 * Minimal cron next-run calculator for 5-field cron expressions.
 * Supports: * (wildcard), values, lists (1,15), ranges (1-5) and steps (*\/15, 8-18/2).
 * Fields: minute hour day-of-month month day-of-week (0–7, Sunday is 0 and 7)
 */

/** Null when any part of the field is not understood: half a schedule is worse than a refusal. */
function parseCronField(field: string, min: number, max: number): Set<number> | null {
  const result = new Set<number>();
  for (const part of field.split(",")) {
    const match = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!match) return null;
    const [, first, last, stepText] = match;
    const step = stepText ? Number(stepText) : 1;
    const from = first === undefined ? min : Number(first);
    // "5" is only 5, but "5/10" runs from 5 to the end.
    const to = last !== undefined ? Number(last) : first !== undefined && !stepText ? from : max;
    if (step < 1 || from < min || to > max || from > to) return null;
    for (let value = from; value <= to; value += step) result.add(value);
  }
  return result;
}

const MINUTE = 60_000;
// Far enough for 29 February, even across 2100, which has none.
const SEARCH_YEARS = 9;

export function nextCronRun(expression: string, after: Date): Date | null {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) return null;

  const [minuteField = "", hourField = "", domField = "", monthField = "", dowField = ""] = parts;

  const minutes = parseCronField(minuteField, 0, 59);
  const hours = parseCronField(hourField, 0, 23);
  const doms = parseCronField(domField, 1, 31);
  const months = parseCronField(monthField, 1, 12);
  const dows = parseCronField(dowField, 0, 7);
  if (!minutes || !hours || !doms || !months || !dows) return null;
  if (dows.has(7)) dows.add(0);

  // Minutes and hours advance in real time, not on the clock face: when the
  // clocks go back, 02:10 read as a local time is the first 02:10, in the past,
  // and the task would run again every minute for an hour.
  let candidate = new Date(Math.floor(after.getTime() / MINUTE) * MINUTE + MINUTE);
  const limit = candidate.getFullYear() + SEARCH_YEARS;
  while (candidate.getFullYear() < limit) {
    if (!months.has(candidate.getMonth() + 1) || !doms.has(candidate.getDate()) || !dows.has(candidate.getDay())) {
      candidate.setHours(24, 0, 0, 0);
    } else if (!hours.has(candidate.getHours())) {
      candidate = new Date(candidate.getTime() + (60 - candidate.getMinutes()) * MINUTE);
    } else if (!minutes.has(candidate.getMinutes())) {
      candidate = new Date(candidate.getTime() + MINUTE);
    } else {
      return candidate;
    }
  }

  return null;
}
