// GET /api/trades?season=2
// League trades, newest first, with team and player names. Filled by the trade sync
// (sync/ in this repo). Each item's element_in goes to the team that offered the trade, element_out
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
             t.track_record_offered, t.track_record_received, t.track_record_score, t.track_record_favors,
             t.impact_offered, t.impact_received, t.impact_score, t.impact_favors, t.impact_through_gw,
             t.impact_ext_offered, t.impact_ext_received, t.impact_ext_score, t.impact_ext_favors,
             t.roi_offered, t.roi_received, t.roi_score, t.roi_favors,
             t.roi_ext_offered, t.roi_ext_received, t.roi_ext_score, t.roi_ext_favors,
             ii.impact as in_impact, ii.points as in_points, ii.weeks as in_weeks, ii.from_gw as in_from, ii.to_gw as in_to,
             ii.ext_impact as in_ext, ii.ext_points as in_ext_points,
             io.impact as out_impact, io.points as out_points, io.weeks as out_weeks, io.from_gw as out_from, io.to_gw as out_to,
             io.ext_impact as out_ext, io.ext_points as out_ext_points
        from trades t
        join trade_items i on i.trade_id = t.id
        -- Impact of each received player for the team that received him (migration 007)
        left join trade_player_impact ii on ii.trade_id = t.id and ii.entry = t.offered_entry and ii.player_id = i.element_in
        left join trade_player_impact io on io.trade_id = t.id and io.entry = t.received_entry and io.player_id = i.element_out
        left join teams a on a.epl_id = t.offered_entry
        left join teams b on b.epl_id = t.received_entry
        left join players pin on pin.season_id = t.season_id and pin.id = i.element_in
        left join players pout on pout.season_id = t.season_id and pout.id = i.element_out
       where t.season_id = ${seasonId}
       order by t.response_time desc nulls last, t.id desc, i.element_in`;
    const [teams, rows] = await Promise.all([teamsQuery, rowsQuery]);

    // Fairness scores, all stored by the sync (migration 008); null until computed.
    // Same shape for each: { score, favors: "offered" | "received" | null (even), offeredPoints,
    // receivedPoints, throughGameWeek: last week counted }.
    const score = (s, favors, offered, received, through) => s == null ? null : {
      score: s, favors, offeredPoints: offered, receivedPoints: received, throughGameWeek: through,
    };

    // Per-player impact (for the per-player numbers on the cards). toGw null = still on the team.
    const player = (id, name, club, pos, impact, points, weeks, fromGw, toGw, ext, extPoints) => ({
      id, name: name ?? `Player ${id}`, club, position: pos,
      impact: impact == null ? null : { value: impact, points, weeks, fromGw, toGw },
      // Impact (extended): this player plus everyone who replaced him later (chain, weighted).
      impactExt: ext == null ? null : { value: ext, points: extPoints },
    });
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
          // Points the received players had scored before the trade (GW1 to the week before).
          trackRecord: score(r.track_record_score, r.track_record_favors, r.track_record_offered, r.track_record_received, r.game_week - 1),
          // Average points per game week the received players scored for their new team until
          // they left it (sum over the side's players, 1 decimal).
          impact: score(r.impact_score, r.impact_favors, r.impact_offered, r.impact_received, r.impact_through_gw),
          // Same, but following each player's replacements after he left (by trade, waiver or
          // free agent), averaged over every week since the trade.
          impactExt: score(r.impact_ext_score, r.impact_ext_favors, r.impact_ext_offered, r.impact_ext_received, r.impact_through_gw),
          // Impact (or impact extended) per side divided by its track record per week before the
          // trade (1.0 = the players kept their level); null for GW1 trades or a 0 track record.
          roi: score(r.roi_score, r.roi_favors, r.roi_offered, r.roi_received, r.impact_through_gw),
          roiExt: score(r.roi_ext_score, r.roi_ext_favors, r.roi_ext_offered, r.roi_ext_received, r.impact_through_gw),
        };
        byId.set(r.id, t);
      }
      t.offeredGets.push(player(r.element_in, r.in_name, r.in_club, r.in_pos, r.in_impact, r.in_points, r.in_weeks, r.in_from, r.in_to, r.in_ext, r.in_ext_points));
      t.receivedGets.push(player(r.element_out, r.out_name, r.out_club, r.out_pos, r.out_impact, r.out_points, r.out_weeks, r.out_from, r.out_to, r.out_ext, r.out_ext_points));
    }
    const trades = [...byId.values()];

    res.setHeader("Cache-Control", "public, max-age=0, s-maxage=60");
    return res.status(200).json({ seasonId, teams, trades });
  } catch (err) {
    console.error("trades query failed", err);
    return res.status(500).json({ error: "Could not load trades" });
  }
}
