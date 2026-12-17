-- Trade fairness, computed once by epl-fantasy-function's sync (lib/trade-fairness.ts) when every
-- game week before the trade has player points stored. Null = not scored yet.
--   offered_points / received_points: points the players each side received had scored from GW1
--     to the week before the trade (0 for GW1 trades)
--   fairness_score: |offered_points - received_points|
--   favors: side whose new players scored more; null when equal (a fair trade)
alter table trades
  add column if not exists offered_points  integer,
  add column if not exists received_points integer,
  add column if not exists fairness_score  integer,
  add column if not exists favors          text check (favors in ('offered', 'received'));
