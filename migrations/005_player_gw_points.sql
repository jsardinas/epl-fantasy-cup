-- Points each player scored in each finished game week (from the draft API's /event/{gw}/live,
-- stats.total_points). Filled by epl-fantasy-function's trade sync; used for trade fairness.
create table if not exists player_gw_points (
  season_id integer  not null,
  game_week smallint not null check (game_week between 1 and 38),
  player_id integer  not null,
  points    smallint not null,
  primary key (season_id, player_id, game_week)
);
