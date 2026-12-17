-- Trades now carry several fairness scores, each stored as <score>_offered / _received /
-- _score / _favors (favors: 'offered' | 'received' | null when even):
--   face_value_*: points the players each side received had scored BEFORE the trade's week.
--                 Computed once (lib/trade-face-value.ts). Replaces offered_points,
--                 received_points, fairness_score and favors from migration 006.
--   impact_*:     points the players each side received scored FOR that team, from the trade
--                 until they left it. Rebuilt every sync (lib/trade-impact.ts) together with
--                 trade_player_impact; impact_through_gw = last finished week counted.
-- The old 006 columns are copied here and dropped by 009 once both projects use these.
alter table trades
  add column if not exists face_value_offered  integer,
  add column if not exists face_value_received integer,
  add column if not exists face_value_score    integer,
  add column if not exists face_value_favors   text check (face_value_favors in ('offered', 'received')),
  add column if not exists impact_offered      integer,
  add column if not exists impact_received     integer,
  add column if not exists impact_score        integer,
  add column if not exists impact_favors       text check (impact_favors in ('offered', 'received')),
  add column if not exists impact_through_gw   smallint;

update trades
   set face_value_offered = offered_points,
       face_value_received = received_points,
       face_value_score = fairness_score,
       face_value_favors = favors
 where fairness_score is not null and face_value_score is null;
