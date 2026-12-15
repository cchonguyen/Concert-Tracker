// Surprise guests the shared lineup knows for each act (docs/specs/surprise-guests.md). A linked event offers them
// as one-tap additions to your own act; nothing is added to your event until you tap.
import type { Edition } from '../server/lineup/types';

export interface GuestOffer {
  key: string;
  name: string;
}

// Verified guests per host artist key, from acts that were not cancelled. Members' candidates are not offered.
export function editionGuests(edition: Edition | null | undefined): Map<string, GuestOffer[]> {
  const out = new Map<string, GuestOffer[]>();
  for (const p of edition?.performances ?? []) {
    if (p.status === 'cancelled') continue;
    for (const g of p.guests ?? []) {
      if (g.verification !== 'verified' || g.artistKey === p.artistKey) continue;
      const list = out.get(p.artistKey) ?? [];
      if (!list.some((x) => x.key === g.artistKey)) list.push({ key: g.artistKey, name: g.name });
      out.set(p.artistKey, list);
    }
  }
  return out;
}

// The offers for one of your acts: the lineup's guests you have not added yourself.
export function guestOffers(offers: Map<string, GuestOffer[]>, act: { key: string; guests?: Array<{ key: string }> }): GuestOffer[] {
  return (offers.get(act.key) ?? []).filter((g) => !act.guests?.some((x) => x.key === g.key));
}
