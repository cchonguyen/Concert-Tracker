-- 0075: remove 9 junk lineup rows (approved by Charlie 2026-12-07, docs/specs/artist-data-hygiene.md follow-up).
-- Each row says an artist played b2b with itself (or with "secret guest", which is not an artist), and each sits
-- next to an identical plain row for the same artist, edition, days and stages, which stays. No member's seen list
-- points at these slots (checked 2026-12-08). A copy of the rows is in backup.performances_junk_20261208.

delete from public.performances
where id in (
  'c3fedb05-67f2-4f29-baeb-cfb67a2b47d8', -- Alves, 2025 EDC Las Vegas
  '4e413875-a697-4aa5-8b67-370637abad3e', -- Bullet Tooth, 2026 EDC Las Vegas
  'fc5a539b-bcc8-4112-85bf-e9f2ff823f4e', -- Doozie, 2025 EDC Las Vegas
  '32a3bc03-d1b7-4a3e-949a-e9a08ae21e92', -- Mcr-T, 2026 EDC Las Vegas
  '22f87e5c-3b84-42ce-aa00-5776c7f570d4', -- Red Axes, 2026 EDC Las Vegas
  '46699890-3666-4190-81a5-40286d43fb9a', -- Sam Binga, 2025 EDC Las Vegas
  'e8ad90b3-70a5-475a-a186-7a4cf173e021', -- Simas, 2026 EDC Las Vegas
  '58c735f9-9562-4d2c-aa83-1958c5917c0b', -- ØTTA (b2b with its own old key), 2025 EDC Las Vegas
  '24f8f331-67ae-4c98-b0a9-7ff1d765a165'  -- Ookay b2b "secret guest", Dim Mak Takeover
);
