import type { NeonQueryFunction } from "@neondatabase/serverless";
import { draftGet, type EventLive, type GameStatus } from "./draft-api.js";
import { SEASON_ID } from "./team-points.js";

const EXISTING_WEEKS_SQL = `SELECT DISTINCT game_week FROM player_gw_points WHERE season_id = $1`;

const UPSERT_SQL = `
  INSERT INTO player_gw_points (season_id, game_week, player_id, points)
  SELECT $1, $2, p.player_id, p.points
    FROM unnest($3::int[], $4::int[]) AS p(player_id, points)
  ON CONFLICT (season_id, player_id, game_week) DO UPDATE SET points = EXCLUDED.points`;

/**
 * Saves every player's points for each finished game week (one /event/{gw}/live call per week).
 * Weeks already stored are skipped, except the latest finished one, which is always refreshed
 * to pick up late corrections. The first run backfills the whole season.
 */
export async function syncPlayerPoints(sql: NeonQueryFunction<false, false>) {
  const game = await draftGet<GameStatus>("/game");
  const lastFinished = game.current_event_finished ? game.current_event : game.current_event - 1;
  if (lastFinished < 1) return { lastFinished, weeks: [] as number[], rows: 0 };

  const existing = new Set(
    ((await sql.query(EXISTING_WEEKS_SQL, [SEASON_ID])) as { game_week: number }[]).map((r) => r.game_week),
  );
  const weeks: number[] = [];
  for (let gw = 1; gw <= lastFinished; gw++) {
    if (!existing.has(gw) || gw === lastFinished) weeks.push(gw);
  }

  // One week at a time: a full-season backfill in parallel trips the API's connection limits.
  const lives: EventLive[] = [];
  for (const gw of weeks) lives.push(await draftGet<EventLive>(`/event/${gw}/live`));
  let rows = 0;
  const queries = weeks.map((gw, i) => {
    const entries = Object.entries(lives[i].elements);
    rows += entries.length;
    return sql.query(UPSERT_SQL, [
      SEASON_ID,
      gw,
      entries.map(([id]) => Number(id)),
      entries.map(([, e]) => e.stats.total_points),
    ]);
  });
  if (queries.length > 0) await sql.transaction(queries);

  return { lastFinished, weeks, rows };
}
