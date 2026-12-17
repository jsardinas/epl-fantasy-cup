import type { NeonQueryFunction } from "@neondatabase/serverless";
import { draftGet, LEAGUE_ID, type BootstrapStatic, type LeagueTrades } from "./draft-api.js";
import { SEASON_ID } from "./team-points.js";

// Players (names, clubs, positions) for the season, so trades can be shown by name.
const PLAYERS_SQL = `
  INSERT INTO players (season_id, id, web_name, first_name, second_name, club_short, position)
  SELECT $1, p.id, p.web_name, p.first_name, p.second_name, p.club_short, p.position
    FROM unnest($2::int[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[])
         AS p(id, web_name, first_name, second_name, club_short, position)
  ON CONFLICT (season_id, id) DO UPDATE
     SET web_name = EXCLUDED.web_name, first_name = EXCLUDED.first_name, second_name = EXCLUDED.second_name,
         club_short = EXCLUDED.club_short, position = EXCLUDED.position`;

const TRADES_SQL = `
  INSERT INTO trades (id, season_id, game_week, offered_entry, received_entry, offer_time, response_time, state)
  SELECT t.id, $1, t.game_week, t.offered_entry, t.received_entry, t.offer_time, t.response_time, t.state
    FROM unnest($2::int[], $3::int[], $4::int[], $5::int[], $6::timestamptz[], $7::timestamptz[], $8::text[])
         AS t(id, game_week, offered_entry, received_entry, offer_time, response_time, state)
  ON CONFLICT (id) DO UPDATE
     SET game_week = EXCLUDED.game_week, offered_entry = EXCLUDED.offered_entry,
         received_entry = EXCLUDED.received_entry, offer_time = EXCLUDED.offer_time,
         response_time = EXCLUDED.response_time, state = EXCLUDED.state`;

// Items are replaced per trade so a re-run always matches the API exactly.
const DELETE_ITEMS_SQL = `DELETE FROM trade_items WHERE trade_id = ANY($1::int[])`;
const ITEMS_SQL = `
  INSERT INTO trade_items (trade_id, element_in, element_out)
  SELECT * FROM unnest($1::int[], $2::int[], $3::int[])
  ON CONFLICT DO NOTHING`;

/**
 * Saves every trade in the league (2 API calls: trades + bootstrap-static) plus the
 * players list, in one transaction. Idempotent: re-running rewrites the same rows.
 */
export async function syncTrades(sql: NeonQueryFunction<false, false>) {
  const [{ trades }, boot] = await Promise.all([
    draftGet<LeagueTrades>(`/draft/league/${LEAGUE_ID}/trades`),
    draftGet<BootstrapStatic>("/bootstrap-static"),
  ]);

  const clubs = new Map(boot.teams.map((t) => [t.id, t.short_name]));
  const positions = new Map(boot.element_types.map((t) => [t.id, t.singular_name_short]));
  const players = boot.elements;

  const items = trades.flatMap((t) =>
    t.tradeitem_set.map((i) => ({ tradeId: t.id, elementIn: i.element_in, elementOut: i.element_out })),
  );

  const queries = [
    sql.query(PLAYERS_SQL, [
      SEASON_ID,
      players.map((p) => p.id),
      players.map((p) => p.web_name),
      players.map((p) => p.first_name),
      players.map((p) => p.second_name),
      players.map((p) => clubs.get(p.team) ?? null),
      players.map((p) => positions.get(p.element_type) ?? null),
    ]),
  ];
  if (trades.length > 0) {
    queries.push(
      sql.query(TRADES_SQL, [
        SEASON_ID,
        trades.map((t) => t.id),
        trades.map((t) => t.event),
        trades.map((t) => t.offered_entry),
        trades.map((t) => t.received_entry),
        trades.map((t) => t.offer_time),
        trades.map((t) => t.response_time),
        trades.map((t) => t.state),
      ]),
      sql.query(DELETE_ITEMS_SQL, [trades.map((t) => t.id)]),
      sql.query(ITEMS_SQL, [items.map((i) => i.tradeId), items.map((i) => i.elementIn), items.map((i) => i.elementOut)]),
    );
  }
  await sql.transaction(queries);

  return { trades: trades.length, items: items.length, players: players.length };
}
