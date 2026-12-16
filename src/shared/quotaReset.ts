// Supabase Free monthly egress resets on the 21st of each month (UTC).
// Pure helper shared by the server 503 response and the Boot.tsx maintenance page.
const MONTHS_LONG = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

const MONTHS_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

export const QUOTA_RESET_DAY = 21;

export function nextQuotaResetLabels(now: Date = new Date()): { long: string; short: string } {
  const day = now.getUTCDate();
  let month = now.getUTCMonth();
  let year = now.getUTCFullYear();
  if (day >= QUOTA_RESET_DAY) {
    month += 1;
    if (month > 11) {
      month = 0;
      year += 1;
    }
  }
  return {
    long: `${MONTHS_LONG[month]} ${QUOTA_RESET_DAY}, ${year}`,
    short: `${MONTHS_SHORT[month]} ${QUOTA_RESET_DAY}, ${year}`,
  };
}
