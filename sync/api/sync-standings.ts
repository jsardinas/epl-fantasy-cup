import { neon } from "@neondatabase/serverless";
import { isAuthorized, unauthorized } from "../lib/auth.js";
import { draftGet, LEAGUE_ID, type LeagueDetails } from "../lib/draft-api.js";

// Normalization must match the SQL expression below: trim, collapse whitespace, lowercase.
const normalize = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

// Link a team row to its EPL entry_id by team name or manager name.
// Only touches rows not yet linked, and never assigns an epl_id that is already in use.
const LINK_SQL = `
  UPDATE teams
     SET epl_id = $1
   WHERE epl_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM teams t2 WHERE t2.epl_id = $1)
     AND (lower(regexp_replace(btrim(name),    '\\s+', ' ', 'g')) = $2
       OR lower(regexp_replace(btrim(manager), '\\s+', ' ', 'g')) = $3)
  RETURNING epl_id`;

const POINTS_SQL = `
  UPDATE teams
     SET test_points = $1
   WHERE epl_id = $2
  RETURNING epl_id`;

async function handle(request: Request): Promise<Response> {
  if (!isAuthorized(request)) return unauthorized();

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    return Response.json({ error: "DATABASE_URL is not set" }, { status: 500 });
  }

  try {
    const details = await draftGet<LeagueDetails>(`/league/${LEAGUE_ID}/details`);
    const sql = neon(databaseUrl);

    const entriesById = new Map(details.league_entries.map((e) => [e.id, e]));

    const linkQueries = details.league_entries.map((e) =>
      sql.query(LINK_SQL, [
        e.entry_id,
        normalize(e.entry_name),
        normalize(`${e.player_first_name} ${e.player_last_name}`),
      ]),
    );

    const standingsWithEntry = details.standings.flatMap((s) => {
      const entry = entriesById.get(s.league_entry);
      return entry ? [{ standing: s, entry }] : [];
    });

    const pointsQueries = standingsWithEntry.map(({ standing, entry }) =>
      sql.query(POINTS_SQL, [standing.total, entry.entry_id]),
    );

    // Single transaction: links are applied first, so the points updates see them.
    const results = (await sql.transaction([...linkQueries, ...pointsQueries])) as unknown as Record<
      string,
      unknown
    >[][];

    const linkResults = results.slice(0, linkQueries.length);
    const pointsResults = results.slice(linkQueries.length);

    const newlyLinked = details.league_entries
      .filter((_, i) => linkResults[i].length > 0)
      .map((e) => ({ epl_id: e.entry_id, team: e.entry_name }));

    const updated: { epl_id: number; team: string; points: number }[] = [];
    const unmatched: { epl_id: number; team: string; manager: string }[] = [];
    standingsWithEntry.forEach(({ standing, entry }, i) => {
      if (pointsResults[i].length > 0) {
        updated.push({ epl_id: entry.entry_id, team: entry.entry_name, points: standing.total });
      } else {
        unmatched.push({
          epl_id: entry.entry_id,
          team: entry.entry_name,
          manager: `${entry.player_first_name} ${entry.player_last_name}`,
        });
      }
    });

    return Response.json({ newlyLinked, updated, unmatched });
  } catch (err) {
    console.error("sync-standings failed:", err);
    return Response.json({ error: "Sync failed, see function logs" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
