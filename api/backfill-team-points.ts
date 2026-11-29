import { neon } from "@neondatabase/serverless";
import { isAuthorized, unauthorized } from "../lib/auth.js";
import { draftGet, type GameStatus } from "../lib/draft-api.js";
import { getLinkedTeams, SEASON_ID, upsertTeamPointsQuery, type WeekPoints } from "../lib/team-points.js";
import { fetchWeekPoints } from "../lib/week-score.js";
import { updateCupPlaces } from "../lib/cup-places.js";

/**
 * Backfills team_points (points + bonus) for finished gameweeks of the current season,
 * computed from each team's picks + automatic subs and the live player stats.
 * Optional ?from=&to= limit the range (default: every finished week).
 * Costs 1 + teams requests per week, fetched one week at a time.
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

    const params = new URL(request.url).searchParams;
    const from = Math.max(1, Number(params.get("from")) || 1);
    const to = Math.min(throughWeek, Number(params.get("to")) || throughWeek);
    if (from > to) {
      return Response.json({ error: `Empty range: from=${from} to=${to} (finished through ${throughWeek})` }, { status: 400 });
    }

    const { linked: teams, notLinked } = await getLinkedTeams(sql);

    // One week at a time keeps concurrency to ~13 requests. Any failure aborts before writing.
    const rows: WeekPoints[] = [];
    for (let gw = from; gw <= to; gw++) rows.push(...(await fetchWeekPoints(teams, gw)));

    if (rows.length > 0) await upsertTeamPointsQuery(sql, rows);

    // Points may have changed for finished weeks, so refresh the stored group places too.
    const placesWritten = await updateCupPlaces(sql, throughWeek);

    return Response.json({
      seasonId: SEASON_ID,
      from,
      to,
      throughWeek,
      rowsUpserted: rows.length,
      placesWritten,
      notLinked,
    });
  } catch (err) {
    console.error("backfill-team-points failed:", err);
    return Response.json({ error: "Backfill failed, see function logs" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
