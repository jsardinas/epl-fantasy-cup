import type { NeonQueryFunction } from "@neondatabase/serverless";
import { SEASON_ID } from "./team-points.js";

// cup_groups has one column per qualifier week; only these names are ever interpolated.
const PLACE_COLUMNS = ["week_1_place", "week_2_place", "week_3_place"] as const;

/**
 * Ranks every group of a cup using qualifier weeks qualifier_start..throughGameWeek and stores
 * each team's place in the given column. Same order as the cup page: total points, then
 * highest single week, then bonus, then seed.
 */
const placesSql = (column: (typeof PLACE_COLUMNS)[number]) => `
  WITH ranked AS (
    SELECT g.team_id,
           row_number() OVER (
             PARTITION BY g.group_name
             ORDER BY coalesce(sum(p.points), 0) DESC,
                      coalesce(max(p.points), 0) DESC,
                      coalesce(sum(p.bonus), 0) DESC,
                      g.seed
           ) AS place
      FROM cup_groups g
      LEFT JOIN team_points p
        ON p.team_id = g.team_id
       AND p.season_id = $2
       AND p.game_week BETWEEN $3 AND $4
     WHERE g.cup_id = $1
     GROUP BY g.team_id, g.group_name, g.seed
  )
  UPDATE cup_groups c
     SET ${column} = ranked.place
    FROM ranked
   WHERE c.cup_id = $1 AND c.team_id = ranked.team_id`;

interface CupWindow {
  id: number;
  qualifier_start: number;
  qualifier_legs: number;
}

/**
 * Stores group places for every qualifier week that has finished (game week <= lastFinished),
 * for each cup of the current season. Only final results are stored, never a week in progress,
 * so the page always compares the live place with the previous week's final place.
 * Idempotent: re-running rewrites the same values, so a missed run catches up next time.
 */
export async function updateCupPlaces(sql: NeonQueryFunction<false, false>, lastFinished: number) {
  const cups = (await sql.query(
    "SELECT id, qualifier_start, qualifier_legs FROM cups WHERE season_id = $1",
    [SEASON_ID],
  )) as CupWindow[];

  const written: { cup_id: number; week: number; game_week: number }[] = [];
  const queries = [];
  for (const cup of cups) {
    const weeks = Math.min(cup.qualifier_legs, PLACE_COLUMNS.length);
    for (let week = 1; week <= weeks; week++) {
      const gameWeek = cup.qualifier_start + week - 1;
      if (gameWeek > lastFinished) break;
      queries.push(sql.query(placesSql(PLACE_COLUMNS[week - 1]), [cup.id, SEASON_ID, cup.qualifier_start, gameWeek]));
      written.push({ cup_id: cup.id, week, game_week: gameWeek });
    }
  }
  if (queries.length > 0) await sql.transaction(queries);
  return written;
}
