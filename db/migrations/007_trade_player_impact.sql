-- Trade impact, per player received in a trade. Rebuilt by epl-fantasy-function's sync
-- (lib/trade-impact.ts) every run, because impact keeps growing while players stay.
--   entry:   team that received the player in the trade
--   from_gw: the trade's game week (first week the player plays for that team)
--   to_gw:   last week before he left that team by any move (trade, waiver or free agent);
--            null = still on the team
--   points:  all his points from from_gw to to_gw (or to the last finished week if still there)
-- A trade side's impact is the sum over the players it received.
create table if not exists trade_player_impact (
  trade_id  integer  not null references trades(id) on delete cascade,
  entry     integer  not null,
  player_id integer  not null,
  from_gw   smallint not null,
  to_gw     smallint,
  points    integer  not null,
  primary key (trade_id, entry, player_id)
);
