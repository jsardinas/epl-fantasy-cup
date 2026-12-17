import { neon } from "@neondatabase/serverless";
import { isAuthorized, unauthorized } from "../lib/auth.js";
import { SEASON_ID } from "../lib/team-points.js";
import { syncTrades } from "../lib/trades.js";

/**
 * Saves all league trades (and the season's players) to the database.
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
    const synced = await syncTrades(sql);
    return Response.json({ seasonId: SEASON_ID, ...synced });
  } catch (err) {
    console.error("sync-trades failed:", err);
    return Response.json({ error: "Trade sync failed, see function logs" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
