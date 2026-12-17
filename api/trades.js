// GET /api/trades?season=2
// League trades, newest first, with team and player names. Filled by epl-fantasy-function's
// trade sync. Each item's element_in goes to the team that offered the trade, element_out
// to the team that received (accepted) it.
import { neon } from "@neondatabase/serverless";

export default async function handler(req, res) {
  if (!process.env.DATABASE_URL) {
    return res.status(500).json({ error: "DATABASE_URL is not configured" });
  }
  const seasonParam = req.query?.season;
  const season = seasonParam == null ? null : Number.parseInt(seasonParam, 10);
  if (seasonParam != null && (!Number.isInteger(season) || season < 1)) {
    return res.status(400).json({ error: "Invalid season" });
  }

  try {
    const sql = neon(process.env.DATABASE_URL);

    // Default to the latest season that has trades.
    const [{ seasonId }] = season != null
      ? [{ seasonId: season }]
      : await sql`select max(season_id) as "seasonId" from trades`;
    if (seasonId == null) {
      return res.status(200).json({ seasonId: null, teams: [], trades: [] });
    }

    // Every league team (incl. ones with no trades), for the advantage ranking.
    const teamsQuery = sql`select epl_id as entry, name from teams where epl_id is not null order by name`;
    const rowsQuery = sql`
      select t.id, t.game_week, t.offer_time, t.response_time, t.state,
             t.offered_entry, t.received_entry,
             a.name as offered_name,
             b.name as received_name,
             i.element_in, i.element_out,
             pin.web_name as in_name, pin.club_short as in_club, pin.position as in_pos,
             pout.web_name as out_name, pout.club_short as out_club, pout.position as out_pos,
             t.offered_points, t.received_points, t.fairness_score, t.favors
        from trades t
        join trade_items i on i.trade_id = t.id
        left join teams a on a.epl_id = t.offered_entry
        left join teams b on b.epl_id = t.received_entry
        left join players pin on pin.season_id = t.season_id and pin.id = i.element_in
        left join players pout on pout.season_id = t.season_id and pout.id = i.element_out
       where t.season_id = ${seasonId}
       order by t.response_time desc nulls last, t.id desc, i.element_in`;
    const [teams, rows] = await Promise.all([teamsQuery, rowsQuery]);

    const player = (id, name, club, pos) => ({ id, name: name ?? `Player ${id}`, club, position: pos });
    const byId = new Map();
    for (const r of rows) {
      let t = byId.get(r.id);
      if (!t) {
        t = {
          id: r.id,
          gameWeek: r.game_week,
          offerTime: r.offer_time,
          time: r.response_time ?? r.offer_time,
          state: r.state,
          offered: { entry: r.offered_entry, name: r.offered_name ?? `Entry ${r.offered_entry}` },
          received: { entry: r.received_entry, name: r.received_name ?? `Entry ${r.received_entry}` },
          offeredGets: [], // players the proposing team receives
          receivedGets: [], // players the accepting team receives
          // Stored once by the sync (see migrations/006). Null until the trade is scored.
          fairness: r.fairness_score == null ? null : {
            score: r.fairness_score,
            favors: r.favors, // "offered" | "received" | null (fair)
            offeredPoints: r.offered_points,
            receivedPoints: r.received_points,
            throughGameWeek: r.game_week - 1, // points counted from GW1 to here
          },
        };
        byId.set(r.id, t);
      }
      t.offeredGets.push(player(r.element_in, r.in_name, r.in_club, r.in_pos));
      t.receivedGets.push(player(r.element_out, r.out_name, r.out_club, r.out_pos));
    }
    const trades = [...byId.values()];

    res.setHeader("Cache-Control", "public, max-age=0, s-maxage=60");
    return res.status(200).json({ seasonId, teams, trades });
  } catch (err) {
    console.error("trades query failed", err);
    return res.status(500).json({ error: "Could not load trades" });
  }
}
