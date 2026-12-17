import type { NeonQueryFunction } from "@neondatabase/serverless";

export const SEASON_ID = 2; // current season in our DB

export interface TeamRow {
  id: number;
  name: string;
  epl_id: number;
}

export interface WeekPoints {
  teamId: number; // teams.id
  gameWeek: number;
  points: number;
  bonus: number; // sum of stats.bonus over the final lineup (starting 11 + auto subs)
}

// One parameterized statement for all rows: the arrays are zipped by unnest().
// Re-running is safe: existing (season, team, week) rows get points and bonus overwritten.
const UPSERT_SQL = `
  INSERT INTO team_points (season_id, team_id, game_week, points, bonus)
  SELECT $1, t.team_id, t.game_week, t.points, t.bonus
    FROM unnest($2::int[], $3::int[], $4::int[], $5::int[]) AS t(team_id, game_week, points, bonus)
  ON CONFLICT (season_id, team_id, game_week)
  DO UPDATE SET points = EXCLUDED.points, bonus = EXCLUDED.bonus`;

export function upsertTeamPointsQuery(sql: NeonQueryFunction<false, false>, rows: WeekPoints[]) {
  return sql.query(UPSERT_SQL, [
    SEASON_ID,
    rows.map((r) => r.teamId),
    rows.map((r) => r.gameWeek),
    rows.map((r) => r.points),
    rows.map((r) => r.bonus),
  ]);
}

export async function getLinkedTeams(sql: NeonQueryFunction<false, false>) {
  const linked = (await sql.query(
    "SELECT id, name, epl_id FROM teams WHERE epl_id IS NOT NULL ORDER BY id",
  )) as TeamRow[];
  const notLinked = (await sql.query("SELECT id, name FROM teams WHERE epl_id IS NULL")) as {
    id: number;
    name: string;
  }[];
  return { linked, notLinked };
}
