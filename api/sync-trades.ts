import { neon } from "@neondatabase/serverless";
import { isAuthorized, unauthorized } from "../lib/auth.js";
import { SEASON_ID } from "../lib/team-points.js";
import { syncTrades } from "../lib/trades.js";
import { syncPlayerPoints } from "../lib/player-points.js";
import { scoreTrades } from "../lib/trade-fairness.js";

/**
 * Saves all league trades (and the season's players), plus each player's points per finished
 * game week, then scores the fairness of any trade not scored yet.
 * Also run nightly by update-current-week; this endpoint is for running it on demand.
 */
async function handle(request: Request): Promise<Response> {
  if (!isAuthorized(request)) return unauthorized();

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    return Response.json({ error: "DATABASE_URL is not set" }, { status: 500 });
  }

  try {
    const sql = neon(databaseUrl);
    const [synced, playerPoints] = await Promise.all([syncTrades(sql), syncPlayerPoints(sql)]);
    const fairness = await scoreTrades(sql); // needs both of the above saved first
    return Response.json({ seasonId: SEASON_ID, ...synced, playerPoints, fairness });
  } catch (err) {
    console.error("sync-trades failed:", err);
    return Response.json({ error: "Trade sync failed, see function logs" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
