import { neon } from "@neondatabase/serverless";
import { isAuthorized, unauthorized } from "../lib/auth.js";
import { SEASON_ID } from "../lib/team-points.js";
import { syncTrades } from "../lib/trades.js";
import { syncPlayerPoints } from "../lib/player-points.js";
import { scoreTrackRecord } from "../lib/trade-track-record.js";
import { computeTradeImpact } from "../lib/trade-impact.js";

/**
 * Saves all league trades (and the season's players), plus each player's points per finished
 * game week, then computes the trade fairness scores: track record (once per trade) and impact (rebuilt).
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
    // Both need trades and player points saved first; impact (which also writes ROI) needs
    // track record, so they run in this order.
    const trackRecord = await scoreTrackRecord(sql);
    const impact = await computeTradeImpact(sql);
    return Response.json({ seasonId: SEASON_ID, ...synced, playerPoints, trackRecord, impact });
  } catch (err) {
    console.error("sync-trades failed:", err);
    return Response.json({ error: "Trade sync failed, see function logs" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
