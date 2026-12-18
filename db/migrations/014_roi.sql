-- Fourth and fifth fairness scores: ROI and ROI (extended). Per side:
--   roi     = impact     / (track record / weeks before the trade)
--   roi_ext = impact_ext / (track record / weeks before the trade)
-- i.e. points per game week after the trade over points per game week before it (1.0 = the
-- players kept their level). Null when it can't be computed: GW1 trades (no weeks before) or a
-- side whose players had 0 points before the trade; the trade's score needs both sides.
-- Rounded to 2 decimals. Rebuilt every sync with impact (sync/lib/trade-impact.ts).
alter table trades
  add column if not exists roi_offered      double precision,
  add column if not exists roi_received     double precision,
  add column if not exists roi_score        double precision,
  add column if not exists roi_favors       text check (roi_favors in ('offered', 'received')),
  add column if not exists roi_ext_offered  double precision,
  add column if not exists roi_ext_received double precision,
  add column if not exists roi_ext_score    double precision,
  add column if not exists roi_ext_favors   text check (roi_ext_favors in ('offered', 'received'));
