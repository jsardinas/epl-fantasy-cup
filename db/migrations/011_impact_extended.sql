-- Third fairness score: impact (extended). Like impact, but when a player received in a trade
-- leaves the team, whoever replaced him keeps adding to the original trade's chain:
--   - waiver / free-agent swap: the player picked up takes over the chain from that week
--   - trade: the chain is split evenly across the players received (A + X for B + C: B and C
--     each carry half of A's chain)
-- and so on down the line. A chain covers every finished week from the original trade on.
-- Rebuilt every sync by sync/lib/trade-impact.ts, together with impact.
--   trade_player_impact.ext_points: chain points (weighted by the splits), ext_weeks: weeks
--     from the trade to the last finished week, ext_impact: ext_points / ext_weeks (1 decimal)
--   trades.impact_ext_*: side sums of ext_impact, the gap and the favoured side
--     (last week counted = impact_through_gw)
alter table trade_player_impact
  add column if not exists ext_points double precision not null default 0,
  add column if not exists ext_weeks  smallint         not null default 0,
  add column if not exists ext_impact double precision not null default 0;

alter table trades
  add column if not exists impact_ext_offered  double precision,
  add column if not exists impact_ext_received double precision,
  add column if not exists impact_ext_score    double precision,
  add column if not exists impact_ext_favors   text check (impact_ext_favors in ('offered', 'received'));
