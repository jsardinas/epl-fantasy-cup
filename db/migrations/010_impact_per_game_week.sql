-- Impact becomes an average per game week, so a team that keeps a player longer isn't favoured
-- over one that traded him on. Rebuilt by epl-fantasy-function (lib/trade-impact.ts).
--   trade_player_impact.points: total points for the team in the spell (unchanged)
--   trade_player_impact.weeks:  finished game weeks in the spell (0 = none yet / left at once)
--   trade_player_impact.impact: points / weeks, rounded to 1 decimal (0 when weeks = 0)
--   trades.impact_offered / _received: sum of the side's players' impact; impact_score: the gap
-- double precision (values are rounded to 1 decimal when written) so the database driver
-- returns plain numbers.
alter table trade_player_impact
  add column if not exists weeks  smallint not null default 0,
  add column if not exists impact double precision not null default 0;

alter table trades
  alter column impact_offered  type double precision,
  alter column impact_received type double precision,
  alter column impact_score    type double precision;
