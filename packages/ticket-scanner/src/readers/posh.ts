import { fromDomain } from '../text.ts';
import { cityFromAddress, dateFields, money, quoted, same, subjectAfter, venueFrom, withoutTicketType } from '../read.ts';
import { labeledReader } from './labeled.ts';
import type { EmailReader } from '../readerTypes.ts';
import { UnreadableEmail } from '../readerTypes.ts';

// Posh (posh.vip, sent from receipts.posh.vip): "Your Ticket for <event>" or
// "Your Tickets for <event>". The body repeats the event name, then
// "1x Tickets Order total: $0", the date range ("June 13th 2026, 11:00 PM
// PDT - June 14th 2026, 6:00 AM PDT"), and the venue with its address
// ("Beaches Tropicana 8911 Santa Monica Blvd, West Hollywood, CA 90069,
// USA"), on one line or split. Written from real receipts.
const SUBJECT = /^Your Tickets? for (.+)$/i;
// Subjects from Posh's help pages, kept for mail in that form.
const older = labeledReader({ seller: 'Posh', domains: ['posh.vip'], order: [/^Your order for (.+)$/i, /^You're going to (.+?)!?$/i] });
const STREET = /\s(\d+\s+\S.*)$/; // "Beaches Tropicana" | "8911 Santa Monica Blvd, ..."

export const posh: EmailReader = {
  seller: 'Posh',
  domain: 'posh.vip',
  matches: (from) => fromDomain(from, 'posh.vip'),
  read(email, lines) {
    const event = subjectAfter(email.subject, SUBJECT);
    if (!event) return older.read(email, lines);
    const at = lines.findIndex((l) => same(l, event));
    const from = at < 0 ? 0 : at + 1;
    const dateAt = lines.findIndex((l, i) => i >= from && i < from + 6 && Boolean(dateFields(l, email.sentAt).startDate));
    if (dateAt < 0) throw new UnreadableEmail('No event date under the event name.');
    const ticketsLine = lines.slice(from, dateAt + 1).find((l) => /\b\d+x Tickets?\b/i.test(l));
    const totalLine = lines.slice(from, dateAt + 1).find((l) => /Order total:/i.test(l));
    // The venue: the line after the date, up to its street number; or that
    // line alone when the address follows on the next. A note in its place
    // ("SUBSCRIBE TO SMS FOR ADDRESS ...") is not a venue.
    const clean = (l: string | undefined) => l?.replace(/\s*View on map$/i, '');
    const next = clean(lines[dateAt + 1]);
    const after = clean(lines[dateAt + 2]);
    const city = cityFromAddress(next) ?? cityFromAddress(after);
    const candidate = cityFromAddress(next) ? next!.replace(STREET, '').trim() : city ? next : undefined;
    const venue = (candidate && candidate !== next?.trim()) || (city && !cityFromAddress(next)) ? candidate : undefined;
    const plausible = venue && !/[!@]/.test(venue) && venue.split(/\s+/).length <= 6 ? venue : undefined;
    return {
      kind: 'order',
      name: quoted(withoutTicketType(event), email.subject),
      ...dateFields(lines[dateAt], email.sentAt),
      venue: venueFrom(plausible),
      city,
      orderId: lines.map((l) => l.match(/^Order (\d{5,})\b/)?.[1]).find(Boolean),
      tickets: Number(ticketsLine?.match(/\b(\d+)x Tickets?\b/i)?.[1]) || undefined,
      total: money(totalLine?.replace(/^.*Order total:/i, '')),
    };
  },
};
