-- Draft league trades and the players they involve. Written by epl-fantasy-function's
-- trade sync from /draft/league/{id}/trades and /bootstrap-static.

-- Premier League players per season (draft API element ids).
create table if not exists players (
  season_id   integer not null,
  id          integer not null,           -- draft API element id
  web_name    text    not null,
  first_name  text,
  second_name text,
  club_short  text,                       -- e.g. ARS
  position    text,                       -- GKP / DEF / MID / FWD
  primary key (season_id, id)
);

-- One row per trade. Entries are draft entry ids (teams.epl_id).
create table if not exists trades (
  id             integer primary key,     -- draft API trade id
  season_id      integer not null,
  game_week      integer not null,
  offered_entry  integer not null,        -- team that proposed the trade
  received_entry integer not null,        -- team that accepted it
  offer_time     timestamptz,
  response_time  timestamptz,
  state          text    not null         -- 'p' = processed (completed)
);

-- Players swapped in a trade: element_in goes to offered_entry, element_out to received_entry.
create table if not exists trade_items (
  trade_id    integer not null references trades(id) on delete cascade,
  element_in  integer not null,
  element_out integer not null,
  primary key (trade_id, element_in, element_out)
);
