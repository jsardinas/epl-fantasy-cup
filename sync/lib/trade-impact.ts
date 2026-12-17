import type { NeonQueryFunction } from "@neondatabase/serverless";
import { draftGet, LEAGUE_ID, type LeagueTrades, type LeagueTransactions } from "./draft-api.js";
import { SEASON_ID } from "./team-points.js";

/*
 * Impact, one of the trade fairness scores. Stored per player in trade_player_impact and per
 * trade in trades.impact_* (side totals, gap, favoured side, last week counted).
 *
 * For every player a team received in a trade, his spell runs from the trade's game week until
 * the week before he left that team by ANY move (another trade, a waiver or a free-agent swap).
 * If he later comes back to the team, that new spell belongs to whatever brought him back, not
 * to this trade. Players still on the team count up to the last finished week, so the whole
 * table is rebuilt on every run.
 *
 * His impact is the AVERAGE per finished week of the spell (points / weeks, 1 decimal; 0 with
 * no finished weeks), so keeping a player longer doesn't by itself make a trade look better
 * than trading him on. A side's impact is the sum of its players' impact.
 *
 * A move with event g is first in effect in game week g (checked against squads). Moves in
 * the same week are ordered by their timestamps, so a player who arrives and leaves before
 * the same deadline gets an empty window (0 points).
 */

interface Departure { entry: number; player: number; gw: number; time: number }

const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) : 0);

const LAST_FINISHED_SQL = `SELECT coalesce(max(game_week), 0)::int AS gw FROM player_gw_points WHERE season_id = $1`;
const POINTS_SQL = `
  SELECT player_id, game_week, points FROM player_gw_points
   WHERE season_id = $1 AND player_id = ANY($2::int[])`;
const DELETE_SQL = `DELETE FROM trade_player_impact WHERE trade_id = ANY($1::int[])`;
const INSERT_SQL = `
  INSERT INTO trade_player_impact (trade_id, entry, player_id, from_gw, to_gw, points, weeks, impact)
  SELECT * FROM unnest($1::int[], $2::int[], $3::int[], $4::smallint[], $5::smallint[], $6::int[],
                       $7::smallint[], $8::float8[])`;
// Per-trade totals from the rows just inserted (same transaction), stored on trades.impact_*.
// Summed as numeric and rounded to 1 decimal so the totals carry no floating-point noise.
const TOTALS_SQL = `
  WITH sides AS (
    SELECT t.id,
           round(coalesce(sum(i.impact::numeric) FILTER (WHERE i.entry = t.offered_entry), 0), 1)  AS offered,
           round(coalesce(sum(i.impact::numeric) FILTER (WHERE i.entry = t.received_entry), 0), 1) AS received
      FROM trades t
      LEFT JOIN trade_player_impact i ON i.trade_id = t.id
     WHERE t.id = ANY($1::int[])
     GROUP BY t.id
  )
  UPDATE trades t
     SET impact_offered    = s.offered,
         impact_received   = s.received,
         impact_score      = abs(s.offered - s.received),
         impact_favors     = CASE WHEN s.offered > s.received THEN 'offered'
                                  WHEN s.offered < s.received THEN 'received' END,
         impact_through_gw = $2
    FROM sides s
   WHERE t.id = s.id`;

export async function computeTradeImpact(sql: NeonQueryFunction<false, false>) {
  const [{ trades }, { transactions }] = await Promise.all([
    draftGet<LeagueTrades>(`/draft/league/${LEAGUE_ID}/trades`),
    draftGet<LeagueTransactions>(`/draft/league/${LEAGUE_ID}/transactions`),
  ]);
  const done = trades.filter((t) => t.state === "p");

  // Every way a player leaves a team: given away in a trade, or dropped in an accepted
  // waiver / free-agent swap.
  const departures: Departure[] = [];
  for (const t of done) {
    const at = time(t.response_time ?? t.offer_time);
    for (const i of t.tradeitem_set) {
      departures.push({ entry: t.offered_entry, player: i.element_out, gw: t.event, time: at }); // proposer gives "out"
      departures.push({ entry: t.received_entry, player: i.element_in, gw: t.event, time: at }); // accepter gives "in"
    }
  }
  for (const x of transactions) {
    if (x.result === "a") departures.push({ entry: x.entry, player: x.element_out, gw: x.event, time: time(x.added) });
  }
  departures.sort((a, b) => a.time - b.time);

  // Each arrival by trade, with the first departure of that player from that team after it.
  const arrivals = done.flatMap((t) => {
    const at = time(t.response_time ?? t.offer_time);
    return t.tradeitem_set.flatMap((i) => [
      { tradeId: t.id, entry: t.offered_entry, player: i.element_in, fromGw: t.event, at },
      { tradeId: t.id, entry: t.received_entry, player: i.element_out, fromGw: t.event, at },
    ]);
  }).map((a) => {
    const left = departures.find((d) => d.entry === a.entry && d.player === a.player && d.time > a.at);
    return { ...a, toGw: left ? left.gw - 1 : null };
  });

  const [{ gw: lastFinished }] = (await sql.query(LAST_FINISHED_SQL, [SEASON_ID])) as { gw: number }[];
  const players = [...new Set(arrivals.map((a) => a.player))];
  const pointRows = (await sql.query(POINTS_SQL, [SEASON_ID, players])) as { player_id: number; game_week: number; points: number }[];
  const pts = new Map<number, Map<number, number>>();
  for (const r of pointRows) {
    if (!pts.has(r.player_id)) pts.set(r.player_id, new Map());
    pts.get(r.player_id)!.set(r.game_week, r.points);
  }

  const rows = arrivals.map((a) => {
    const end = Math.min(a.toGw ?? lastFinished, lastFinished);
    let points = 0;
    for (let gw = a.fromGw; gw <= end; gw++) points += pts.get(a.player)?.get(gw) ?? 0;
    const weeks = Math.max(0, end - a.fromGw + 1);
    const impact = weeks > 0 ? Math.round((points / weeks) * 10) / 10 : 0;
    return { ...a, points, weeks, impact };
  });

  if (done.length > 0) {
    await sql.transaction([
      sql.query(DELETE_SQL, [done.map((t) => t.id)]),
      sql.query(INSERT_SQL, [
        rows.map((r) => r.tradeId),
        rows.map((r) => r.entry),
        rows.map((r) => r.player),
        rows.map((r) => r.fromGw),
        rows.map((r) => r.toGw),
        rows.map((r) => r.points),
        rows.map((r) => r.weeks),
        rows.map((r) => r.impact),
      ]),
      sql.query(TOTALS_SQL, [done.map((t) => t.id), lastFinished]),
    ]);
  }
  return { players: rows.length, stillOnTeam: rows.filter((r) => r.toGw === null).length, throughGameWeek: lastFinished };
}
