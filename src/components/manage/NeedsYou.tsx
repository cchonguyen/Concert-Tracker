import React from 'react';
import type { NeedsYouCounts } from '../../services/needsYou';
import { AdminInbox } from '../AdminInbox';
import { SameArtistPanel } from '../SameArtistPanel';
import { Button } from '../ui/Button';
import { Equalizer } from '../ui/Equalizer';
import { PosterHeading } from '../ui/PosterHeading';
import { PostIt } from '../ui/PostIt';

interface NeedsYouProps {
  counts: NeedsYouCounts | null;
  onGo: (chipId: 'health' | 'lookups') => void;
  onChanged: () => void;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

// Manage > Needs you: what is waiting for the owner, one section per list that has anything in it.
export const NeedsYou: React.FC<NeedsYouProps> = ({ counts, onGo, onChanged }) => {
  if (!counts) {
    return (
      <span role="status" aria-label="Loading" className="inline-flex items-center text-text-muted">
        <Equalizer />
      </span>
    );
  }

  if (counts.total === 0) {
    return (
      <PostIt tilt={-1} title="All clear">
        Nothing is waiting for you. New lineups to check, look-alike names and lookups that need a look will show up here.
      </PostIt>
    );
  }

  return (
    <div className="space-y-6">
      {counts.inbox > 0 && (
        <section className="space-y-3" aria-label="To check">
          <PosterHeading as={2} size="md">To check</PosterHeading>
          <AdminInbox embedded />
        </section>
      )}

      {counts.sameArtist > 0 && (
        <section className="space-y-3" aria-label="Same artist?">
          <PosterHeading as={2} size="md">Same artist?</PosterHeading>
          <SameArtistPanel onChanged={onChanged} />
        </section>
      )}

      {counts.lookups > 0 && (
        <section className="space-y-3" aria-label="Lookups waiting">
          <PosterHeading as={2} size="md">Lookups waiting</PosterHeading>
          <p className="text-sm text-text">
            {counts.lookups} lineup {plural(counts.lookups, 'lookup', 'lookups')} {plural(counts.lookups, 'needs', 'need')} a look.
          </p>
          <Button variant="primary" onClick={() => onGo('lookups')}>
            Open lookups
          </Button>
        </section>
      )}

      {counts.health > 0 && (
        <section className="space-y-3" aria-label="Data health">
          <PosterHeading as={2} size="md">Data health</PosterHeading>
          <p className="text-sm text-text">
            {counts.health} {plural(counts.health, 'thing', 'things')} in your records {plural(counts.health, 'needs', 'need')} a look.
          </p>
          <Button variant="primary" onClick={() => onGo('health')}>
            Open Data health
          </Button>
        </section>
      )}
    </div>
  );
};
