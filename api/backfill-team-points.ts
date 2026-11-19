import { neon } from "@neondatabase/serverless";
import { isAuthorized, unauthorized } from "../lib/auth.js";
import { draftGet, type EntryHistory, type GameStatus } from "../lib/draft-api.js";
import { getLinkedTeams, SEASON_ID, upsertTeamPointsQuery, type WeekPoints } from "../lib/team-points.js";

/**
 * Backfills team_points with every finished gameweek of the current season,
 * using /entry/{epl_id}/history for each linked team.
 */
async function handle(request: Request): Promise<Response> {
  if (!isAuthorized(request)) return unauthorized();

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    return Response.json({ error: "DATABASE_URL is not set" }, { status: 500 });
  }

  try {
    const sql = neon(databaseUrl);

    const game = await draftGet<GameStatus>("/game");
    // Only store weeks whose points are final.
    const throughWeek = game.current_event_finished ? game.current_event : game.current_event - 1;
    if (throughWeek < 1) {
      return Response.json({ message: "No finished gameweeks yet", throughWeek });
    }

    const { linked: teams, notLinked } = await getLinkedTeams(sql);

    // ~12 small requests; fetch in parallel. Any failure aborts before writing anything.
    const histories = await Promise.all(
      teams.map((t) => draftGet<EntryHistory>(`/entry/${t.epl_id}/history`)),
    );

    const rows: WeekPoints[] = [];
    const perTeam = teams.map((team, i) => {
      const weeks = histories[i].history.filter((h) => h.event >= 1 && h.event <= throughWeek);
      for (const h of weeks) rows.push({ teamId: team.id, gameWeek: h.event, points: h.points });
      return { team_id: team.id, team: team.name, weeks: weeks.length };
    });

    if (rows.length > 0) await upsertTeamPointsQuery(sql, rows);

    return Response.json({
      seasonId: SEASON_ID,
      throughWeek,
      rowsUpserted: rows.length,
      incomplete: perTeam.filter((t) => t.weeks !== throughWeek),
      notLinked,
    });
  } catch (err) {
    console.error("backfill-team-points failed:", err);
    return Response.json({ error: "Backfill failed, see function logs" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
