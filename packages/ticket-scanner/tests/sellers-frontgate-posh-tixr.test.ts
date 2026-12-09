import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readRawEmails } from '../src/scan.ts';
import type { RawEmailMessage } from '../src/types.ts';

// Shaped like real 2026 receipts (one table cell or <br> per line), with
// made-up people, orders and amounts.
const mail = (from: string, subject: string, cells: string[], sentAt = '2026-11-27T08:29:39.000Z'): RawEmailMessage => ({
  id: subject.replace(/\W+/g, '-'),
  link: `https://mail.google.com/mail/u/0/#all/${subject.replace(/\W+/g, '-')}`,
  from,
  subject,
  sentAt,
  text: '',
  html: `<table>${cells.map((c) => `<tr><td>${c}</td></tr>`).join('')}</table>`,
});

const FG = 'EDC Las Vegas <order-support@frontgatetickets.com>';
const fgItem = (item: string, venue: string[], ticket: string, qty: string, price: string) => [
  item,
  `at ${venue[0]}<br>${venue.slice(1).join('<br>')}`,
  'Ages 18+ Only',
  'Ticket</td><td>Quantity</td><td>Price',
  `${ticket}</td><td>${qty}</td><td>${price}`,
  `Event Subtotal: ${price}`,
];
const LVMS = ['Las Vegas Motor Speedway', '7000 North Las Vegas Boulevard', 'Las Vegas, NV - 89115'];
const head = (store: string) => [`Order #100000001 Your ${store} order has been successfully processed.`, 'Your information', 'Billing Address Sam Lee 1 Main St LOS ANGELES, CA 90001'];

test('Front Gate: a layaway receipt with the days only in the item name is read (EDC)', () => {
  const ps = readRawEmails([
    mail(FG, 'Your EDC Las Vegas Receipt - Order #100000001', [
      ...head('EDC Las Vegas'),
      ...fgItem('2027 EDC Las Vegas - EDC Dawn Second Weekend Passes (May 21-23)', LVMS, '3-Day GA (Future Owl)', '3', '$1199.97'),
      ...fgItem('2027 EDC Las Vegas - EDC Dawn Second Weekend Passes (May 21-23)', LVMS, '3D Collectible Magnet Add-On', '1', '$10.00'),
      'Total: $1209.97',
    ]),
  ]);
  assert.equal(ps.length, 1);
  const [p] = ps;
  assert.equal(p.status, 'new');
  assert.equal(p.name?.value, '2027 EDC Las Vegas');
  assert.equal(p.date?.value, '2027-05-21');
  assert.equal(p.endDate?.value, '2027-05-23');
  assert.equal(p.date?.quote, '2027 EDC Las Vegas - EDC Dawn Second Weekend Passes (May 21-23)');
  assert.equal(p.venue?.value, 'Las Vegas Motor Speedway');
  assert.equal(p.city?.value, 'Las Vegas, NV');
  assert.equal(p.ticketPrice, undefined, 'two items: no per-ticket price');
});

test('Front Gate: a receipt for shuttles alone is not a ticket', () => {
  const ps = readRawEmails([
    mail(FG, 'Your EDC Las Vegas Receipt - Order #100000002', [
      ...head('EDC Las Vegas'),
      ...fgItem('2027 EDC Las Vegas - EDC Dawn - Premier Shuttles: Rio', LVMS, 'Rio: Depart: 8:30PM / Return: 6:00AM (DAWN)', '3', '$1064.97'),
    ]),
  ]);
  assert.deepEqual(ps, []);
});

test('Front Gate: a pass-only item takes the show from the subject; a CA$ total stays in Canadian dollars (VELD)', () => {
  const [p] = readRawEmails([
    mail('2027 VELD <order-support@frontgatetickets.com>', 'Your 2027 VELD Receipt - Order #100000003', [
      ...head('2027 VELD'),
      '3-Day General Admission Festival Pass',
      'Friday 30 July 2027 - Sunday 1 August 2027',
      'at Downsview Park<br>35 Carl Hall Road<br>Toronto, ON - M3K 2B6',
      'All Ages',
      'Ticket</td><td>Quantity</td><td>Price',
      'General Admission Festival Pass</td><td>2</td><td>CA$848.00',
      'Event Subtotal: CA$848.00',
    ]),
  ]);
  assert.equal(p.status, 'new');
  assert.equal(p.name?.value, '2027 VELD');
  assert.equal(p.date?.value, '2027-07-30');
  assert.equal(p.endDate?.value, '2027-08-01');
  assert.equal(p.venue?.value, 'Downsview Park');
  assert.equal(p.city?.value, 'Toronto, ON');
  assert.deepEqual([p.ticketPrice?.amount, p.ticketPrice?.currency, p.ticketPrice?.quote], [424, 'CAD', 'CA$848.00 for 2 tickets']);
});

const POSH = 'Posh <no-reply@receipts.posh.vip>';

test('Posh: "Your Ticket for" receipts give the date, venue and city', () => {
  const name = 'Example Rave (Round Two) @ Example Club';
  const [p] = readRawEmails([
    mail(POSH, `Your Ticket for ${name}`, [
      'Sam, you\'re in...',
      name,
      '1x Tickets Order total: $0',
      'May 28th 2026, 9:00 PM PDT - May 29th 2026, 2:00 AM PDT',
      'Example Club 8911 Santa Monica Blvd, West Hollywood, CA 90069, USA View on map',
      'Order 20000001 - May 13th 2026, 12:46 AM',
    ], '2026-05-13T00:46:17.000Z'),
  ]);
  assert.equal(p.status, 'new');
  assert.equal(p.name?.value, name);
  assert.equal(p.date?.value, '2026-05-28');
  assert.equal(p.endDate, undefined, 'a night that ends the next morning is one day');
  assert.equal(p.venue?.value, 'Example Club');
  assert.equal(p.city?.value, 'West Hollywood, CA');
  assert.equal(p.ticketPrice?.amount, 0);
});

test('Posh: a note in the venue spot is not a venue; the address still gives the city', () => {
  const [p] = readRawEmails([
    mail(POSH, 'Your Tickets for EXAMPLE NIGHT', [
      'EXAMPLE NIGHT',
      '2x Tickets Order total: $40',
      'June 13th 2026, 11:00 PM PDT - June 14th 2026, 6:00 AM PDT',
      'SUBSCRIBE TO SMS FOR ADDRESS AND FOLLOW @EXAMPLE ON IG! 2233 Jesse St, Los Angeles, CA 90023, USA',
    ], '2026-06-14T00:10:19.000Z'),
  ]);
  assert.equal(p.status, 'new');
  assert.equal(p.date?.value, '2026-06-13');
  assert.equal(p.venue, undefined);
  assert.equal(p.city?.value, 'Los Angeles, CA');
  assert.equal(p.ticketPrice?.amount, 20);
});

test('Tixr: a card with no date stays unreadable and says why', () => {
  const [p] = readRawEmails([
    mail('Tixr <no-reply@tixr.com>', 'Order Confirmation: Example Festival at Pride', [
      'Order Confirmation',
      'Example Festival at Pride',
      'West Hollywood Park',
      '1 Items',
      'Total Including Fees: $ 0.00',
    ], '2025-05-16T17:52:23.000Z'),
  ]);
  assert.equal(p.status, 'unreadable');
  assert.match(p.unreadableReason ?? '', /PDF/);
});
