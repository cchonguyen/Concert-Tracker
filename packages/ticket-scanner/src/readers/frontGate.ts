import { fromDomain } from '../text.ts';
import { cityFrom, cityFromAddress, dateFields, money, quoted, venueFrom, withoutTicketType } from '../read.ts';
import type { EmailReader, ReadEmail } from '../readerTypes.ts';
import { UnreadableEmail } from '../readerTypes.ts';

// Front Gate sells for promoters (Insomniac, EDC, Lost In Dreams), so the
// subject names the store, not the show; the show is in the body.
// - "Your <store> Receipt - Order #N": sent again after each layaway
//   payment. Per item: its name, its full date (none on some passes),
//   "at <venue>", the street, then "City, ST". When the item is only a pass
//   type ("3-Day General Admission Festival Pass"), the store in the
//   subject ("2027 VELD") is the show. A pass sold without a date line may
//   carry its days in the item name: "2027 EDC Las Vegas - ... (May 21-23)".
//   An undated receipt for shuttles or parking alone is not read.
// - "Your <store> Digital Tickets : Order #N": "Order Details", then per
//   ticket the item name, the date, "Show Time", the venue and its address.
// Shipping notices, payment reminders and account mail are not read.

const SUBJECT = /^Your (.+?) (Receipt - Order|Digital Tickets\s*:\s*Order) #(\d+)$/i;
const ADD_ON = /\b(shuttles?|parking|depart|return)\b/i;

export const frontGate: EmailReader = {
  seller: 'Front Gate',
  domain: 'frontgatetickets.com',
  matches: (from) => fromDomain(from, 'frontgatetickets.com'),
  read(email, lines) {
    const m = email.subject.replace(/\s+/g, ' ').trim().match(SUBJECT);
    if (!m) return null;
    const [, store, kind, orderId] = m;
    if (/receipt/i.test(kind)) {
      const read = receipt(lines, email.sentAt, store, email.subject);
      return read && { kind: 'order', orderId, ...read };
    }
    return { kind: 'order', orderId, ...tickets(lines, email.sentAt) };
  },
};

function named(line: string): ReadEmail['name'] {
  return quoted(withoutTicketType(line), line);
}

// An item named only by its pass type, with no show in it.
const PASS_ONLY = /\b(pass(?:es)?|admission|ga|vip|tickets?|wristbands?)\b/i;
const passOnly = (item: string) => !/\s[-–]\s/.test(item) && PASS_ONLY.test(item);

const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const DAYS_IN_NAME = new RegExp(`\\(${MONTH}\\s+(\\d{1,2})(?:\\s*[-–]\\s*(?:${MONTH}\\s+)?(\\d{1,2}))?\\)`, 'i');

function isoDay(year: number, month: number, day: number): string | undefined {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? d.toISOString().slice(0, 10) : undefined;
}

// "2027 EDC Las Vegas - EDC Dawn Second Weekend Passes (May 21-23)": the
// year and the days are both in the item name, which is the quote.
function daysInName(item: string): Pick<ReadEmail, 'startDate' | 'endDate'> {
  const year = Number(item.match(/^((?:19|20)\d{2})\b/)?.[1]);
  const m = item.match(DAYS_IN_NAME);
  if (!year || !m) return {};
  const month = MONTH_NAMES.indexOf(m[1].slice(0, 3).toLowerCase()) + 1;
  const endMonth = m[3] ? MONTH_NAMES.indexOf(m[3].slice(0, 3).toLowerCase()) + 1 : month;
  const start = isoDay(year, month, Number(m[2]));
  const end = m[4] ? isoDay(endMonth < month ? year + 1 : year, endMonth, Number(m[4])) : undefined;
  if (!start) return {};
  return { startDate: quoted(start, item), endDate: end && end > start ? quoted(end, item) : undefined };
}

function receipt(lines: string[], sentAt: string, store: string, subject: string): Omit<ReadEmail, 'kind'> | null {
  const items = lines.flatMap((l, i) => (/^Quantity$/i.test(l) && /^Price$/i.test(lines[i + 1] ?? '') ? [lines[i + 2] ?? ''] : []));
  // The item, its date, then "at <venue>"; some passes have no date line.
  const venueAt = lines.findIndex((l, i) => i > 0 && /^at\s/i.test(l));
  if (venueAt < 0) throw new UnreadableEmail('No event on the receipt.');
  const dated = Boolean(dateFields(lines[venueAt - 1], sentAt).startDate);
  const nameAt = dated ? venueAt - 2 : venueAt - 1;
  if (nameAt < 0) throw new UnreadableEmail('No event on the receipt.');
  const item = lines[nameAt];
  // Shuttles or parking alone, with no day: nothing to place on a show.
  if (!dated && (items.length ? items.every((i) => ADD_ON.test(i)) : ADD_ON.test(item))) return null;
  return {
    name: passOnly(item) ? quoted(store, subject) : named(item),
    ...(dated ? dateFields(lines[venueAt - 1], sentAt) : daysInName(item)),
    venue: venueFrom(lines[venueAt].replace(/^at\s+/i, '')),
    city: lines
      .slice(venueAt + 1, venueAt + 4)
      .map((l) => cityFrom(l))
      .find(Boolean),
    ...onlyItem(lines),
  };
}

// "Quantity" / "Price" / the item / "2" / "$130.26" ... "Event Subtotal:
// $130.26" (fees in). Read only when the receipt sells one item that is
// not a shuttle or parking, so the count is the tickets the total paid for.
function onlyItem(lines: string[]): Pick<ReadEmail, 'tickets' | 'total'> {
  const heads = lines.flatMap((l, i) => (/^Quantity$/i.test(l) && /^Price$/i.test(lines[i + 1] ?? '') ? [i] : []));
  if (heads.length !== 1 || lines.filter((l) => /^Event Subtotal:/i.test(l)).length !== 1) return {};
  const [item, qty] = [lines[heads[0] + 2], lines[heads[0] + 3]];
  if (!item || !/^\d+$/.test(qty ?? '') || /\b(shuttle|parking|depart|return)\b/i.test(item)) return {};
  return { tickets: Number(qty), total: money(lines.find((l) => /^Event Subtotal:/i.test(l))) };
}

function tickets(lines: string[], sentAt: string): Omit<ReadEmail, 'kind'> {
  const at = lines.findIndex((l) => /^order details$/i.test(l));
  if (at < 0) throw new UnreadableEmail('The ticket card was not found.');
  const d = lines.slice(at + 2, at + 6).findIndex((l) => dateFields(l, sentAt).startDate);
  if (d < 0) throw new UnreadableEmail('No event date on the ticket.');
  const dateAt = at + 2 + d;
  const v = /^show time/i.test(lines[dateAt + 1] ?? '') ? dateAt + 2 : dateAt + 1;
  const of = lines.map((l) => l.match(/^\d+ of (\d+)$/)?.[1]).filter(Boolean);
  return {
    name: named(lines[at + 1]),
    ...dateFields(lines[dateAt], sentAt),
    venue: cityFromAddress(lines[v]) ? undefined : venueFrom(lines[v]),
    city: lines
      .slice(v, v + 3)
      .map((l) => cityFromAddress(l))
      .find(Boolean),
    tickets: of.length ? Number(of[of.length - 1]) : undefined,
  };
}
