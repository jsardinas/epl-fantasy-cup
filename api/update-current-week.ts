import { neon } from "@neondatabase/serverless";
import { isAuthorized, unauthorized } from "../lib/auth.js";
import { draftGet, LEAGUE_ID, type GameStatus, type LeagueDetails } from "../lib/draft-api.js";
import { getLinkedTeams, SEASON_ID, upsertTeamPointsQuery, type WeekPoints } from "../lib/team-points.js";

const TOTALS_SQL = `
  UPDATE teams
     SET test_points = s.total
    FROM unnest($1::int[], $2::int[]) AS s(team_id, total)
   WHERE teams.id = s.team_id`;

/**
 * Saves the current gameweek's points (finished or in progress) for every team,
 * from a single /league/{id}/details call, and refreshes teams.test_points.
 * Meant to be run after each match day; re-running just overwrites the week.
 */
async function handle(request: Request): Promise<Response> {
  if (!isAuthorized(request)) return unauthorized();

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    return Response.json({ error: "DATABASE_URL is not set" }, { status: 500 });
  }

  try {
    const sql = neon(databaseUrl);

    const [game, details, { linked, notLinked }] = await Promise.all([
      draftGet<GameStatus>("/game"),
      draftGet<LeagueDetails>(`/league/${LEAGUE_ID}/details`),
      getLinkedTeams(sql),
    ]);

    const gameWeek = game.current_event;
    if (!gameWeek || gameWeek < 1) {
      return Response.json({ message: "Season has not started yet", gameWeek });
    }

    const entryIdByLeagueEntry = new Map(details.league_entries.map((e) => [e.id, e.entry_id]));
    const teamByEplId = new Map(linked.map((t) => [t.epl_id, t]));

    const weekRows: WeekPoints[] = [];
    const totals: { teamId: number; total: number }[] = [];
    const updated: { team_id: number; team: string; points: number; total: number }[] = [];
    const unmatchedEntries: number[] = [];

    for (const s of details.standings) {
      const eplId = entryIdByLeagueEntry.get(s.league_entry);
      const team = eplId !== undefined ? teamByEplId.get(eplId) : undefined;
      if (!team) {
        unmatchedEntries.push(eplId ?? s.league_entry);
        continue;
      }
      weekRows.push({ teamId: team.id, gameWeek, points: s.event_total });
      totals.push({ teamId: team.id, total: s.total });
      updated.push({ team_id: team.id, team: team.name, points: s.event_total, total: s.total });
    }

    if (weekRows.length > 0) {
      await sql.transaction([
        upsertTeamPointsQuery(sql, weekRows),
        sql.query(TOTALS_SQL, [totals.map((t) => t.teamId), totals.map((t) => t.total)]),
      ]);
    }

    return Response.json({
      seasonId: SEASON_ID,
      gameWeek,
      gameWeekFinished: game.current_event_finished,
      updated,
      unmatchedEntries,
      notLinked,
    });
  } catch (err) {
    console.error("update-current-week failed:", err);
    return Response.json({ error: "Update failed, see function logs" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
