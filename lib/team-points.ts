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
}

// One parameterized statement for all rows: the arrays are zipped by unnest().
// Re-running is safe: existing (season, team, week) rows get their points overwritten.
const UPSERT_SQL = `
  INSERT INTO team_points (season_id, team_id, game_week, points)
  SELECT $1, t.team_id, t.game_week, t.points
    FROM unnest($2::int[], $3::int[], $4::int[]) AS t(team_id, game_week, points)
  ON CONFLICT (season_id, team_id, game_week)
  DO UPDATE SET points = EXCLUDED.points`;

export function upsertTeamPointsQuery(sql: NeonQueryFunction<false, false>, rows: WeekPoints[]) {
  return sql.query(UPSERT_SQL, [
    SEASON_ID,
    rows.map((r) => r.teamId),
    rows.map((r) => r.gameWeek),
    rows.map((r) => r.points),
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
