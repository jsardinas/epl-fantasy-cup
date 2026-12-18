import type { NeonQueryFunction } from "@neondatabase/serverless";
import { SEASON_ID } from "./team-points.js";

/*
 * Track record, one of the trade fairness scores. Computed once per trade and stored in the
 * trades.track_record_* columns. For both sides, add up the points the players it received
 * had scored from GW1 to the week before the trade; the score is the difference, and the
 * side whose new players scored more is favoured (equal = even, which includes every GW1 trade).
 *
 * Only trades not scored yet are touched, and only once player_gw_points holds every week
 * before the trade (otherwise the totals would be short and the score wrong for good).
 */
const SCORE_SQL = `
  WITH ready AS (
    SELECT t.id, t.season_id, t.game_week
      FROM trades t
     WHERE t.season_id = $1
       AND t.track_record_score IS NULL
       AND (SELECT count(DISTINCT g.game_week) FROM player_gw_points g
             WHERE g.season_id = t.season_id AND g.game_week < t.game_week) = t.game_week - 1
  ),
  sides AS (
    SELECT r.id,
           coalesce(sum(CASE WHEN g.player_id = i.element_in  THEN g.points END), 0)::int AS offered,
           coalesce(sum(CASE WHEN g.player_id = i.element_out THEN g.points END), 0)::int AS received
      FROM ready r
      JOIN trade_items i ON i.trade_id = r.id
      LEFT JOIN player_gw_points g
        ON g.season_id = r.season_id AND g.game_week < r.game_week
       AND g.player_id IN (i.element_in, i.element_out)
     GROUP BY r.id
  )
  UPDATE trades t
     SET track_record_offered  = s.offered,
         track_record_received = s.received,
         track_record_score    = abs(s.offered - s.received),
         track_record_favors   = CASE WHEN s.offered > s.received THEN 'offered'
                                    WHEN s.offered < s.received THEN 'received' END
    FROM sides s
   WHERE t.id = s.id
  RETURNING t.id`;

/** Run after syncTrades and syncPlayerPoints. Returns how many trades were scored now. */
export async function scoreTrackRecord(sql: NeonQueryFunction<false, false>) {
  const rows = (await sql.query(SCORE_SQL, [SEASON_ID])) as { id: number }[];
  return { scored: rows.length };
}
