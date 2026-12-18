import { neon } from "@neondatabase/serverless";
import { isAuthorized, unauthorized } from "../lib/auth.js";
import { draftGet, LEAGUE_ID, type GameStatus, type LeagueDetails } from "../lib/draft-api.js";
import { getLinkedTeams, SEASON_ID, upsertTeamPointsQuery } from "../lib/team-points.js";
import { fetchWeekPoints } from "../lib/week-score.js";
import { updateCupPlaces } from "../lib/cup-places.js";
import { syncTrades } from "../lib/trades.js";
import { syncPlayerPoints } from "../lib/player-points.js";
import { scoreTrackRecord } from "../lib/trade-track-record.js";
import { computeTradeImpact } from "../lib/trade-impact.js";

const TOTALS_SQL = `
  UPDATE teams
     SET test_points = s.total
    FROM unnest($1::int[], $2::int[]) AS s(team_id, total)
   WHERE teams.id = s.team_id`;

/**
 * Saves the current gameweek's points and bonus (finished or in progress) for every team,
 * computed from each team's picks + automatic subs and the gameweek's live player stats,
 * and refreshes teams.test_points from /league/{id}/details.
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

    // Week points + bonus from picks, auto subs and live stats (1 live call + 1 per team).
    const weekRows = await fetchWeekPoints(linked, gameWeek);
    const weekByTeam = new Map(weekRows.map((r) => [r.teamId, r]));

    const totals: { teamId: number; total: number }[] = [];
    const updated: { team_id: number; team: string; points: number; bonus: number; total: number }[] = [];
    // Teams whose computed points differ from the league's event_total (should stay empty).
    const mismatches: { team_id: number; team: string; computed: number; event_total: number }[] = [];
    const unmatchedEntries: number[] = [];

    for (const s of details.standings) {
      const eplId = entryIdByLeagueEntry.get(s.league_entry);
      const team = eplId !== undefined ? teamByEplId.get(eplId) : undefined;
      if (!team) {
        unmatchedEntries.push(eplId ?? s.league_entry);
        continue;
      }
      const week = weekByTeam.get(team.id)!;
      totals.push({ teamId: team.id, total: s.total });
      updated.push({ team_id: team.id, team: team.name, points: week.points, bonus: week.bonus, total: s.total });
      if (week.points !== s.event_total) {
        mismatches.push({ team_id: team.id, team: team.name, computed: week.points, event_total: s.event_total });
      }
    }

    if (weekRows.length > 0) {
      await sql.transaction([
        upsertTeamPointsQuery(sql, weekRows),
        sql.query(TOTALS_SQL, [totals.map((t) => t.teamId), totals.map((t) => t.total)]),
      ]);
    }

    // After the points are saved: store group places for every finished qualifier week.
    const lastFinished = game.current_event_finished ? gameWeek : gameWeek - 1;
    const placesWritten = await updateCupPlaces(sql, lastFinished);

    // Trades ride along with the nightly run. A failure here is reported but doesn't
    // undo the points, which are already saved.
    let trades: Awaited<ReturnType<typeof syncTrades>> | { error: string };
    try {
      trades = await syncTrades(sql);
    } catch (err) {
      console.error("trade sync (nightly) failed:", err);
      trades = { error: "Trade sync failed, see function logs" };
    }
    // Per-player week points, for the trade fairness scores. Same rule: report, don't fail the run.
    let playerPoints: Awaited<ReturnType<typeof syncPlayerPoints>> | { error: string };
    try {
      playerPoints = await syncPlayerPoints(sql);
    } catch (err) {
      console.error("player points sync (nightly) failed:", err);
      playerPoints = { error: "Player points sync failed, see function logs" };
    }
    // Score new trades once both of the above are saved (skips trades it can't score yet).
    let trackRecord: Awaited<ReturnType<typeof scoreTrackRecord>> | { error: string };
    try {
      trackRecord = await scoreTrackRecord(sql);
    } catch (err) {
      console.error("trade track record (nightly) failed:", err);
      trackRecord = { error: "Trade track record failed, see function logs" };
    }
    // Trade impact grows every week a received player stays, so it's rebuilt every run. It also
    // writes ROI, which needs the track record scored just above.
    let impact: Awaited<ReturnType<typeof computeTradeImpact>> | { error: string };
    try {
      impact = await computeTradeImpact(sql);
    } catch (err) {
      console.error("trade impact (nightly) failed:", err);
      impact = { error: "Trade impact failed, see function logs" };
    }

    return Response.json({
      seasonId: SEASON_ID,
      gameWeek,
      gameWeekFinished: game.current_event_finished,
      placesWritten,
      trades,
      playerPoints,
      trackRecord,
      impact,
      updated,
      mismatches,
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
