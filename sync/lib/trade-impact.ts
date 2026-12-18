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
 * Impact (extended) follows the same player, but when he leaves the team whoever replaced him
 * keeps adding to this trade (the replacement was made possible by it): the player picked up in
 * a waiver / free-agent swap takes over, and in a trade the chain is split evenly over the
 * players received. It covers every finished week since the trade, averaged the same way.
 * Stored in trade_player_impact.ext_* and trades.impact_ext_*.
 *
 * ROI and ROI (extended) divide each side's impact / impact (extended) by its track record per
 * week before the trade (trades.roi_*, trades.roi_ext_*), so track record must be scored first.
 *
 * A move with event g is first in effect in game week g (checked against squads). Moves in
 * the same week are ordered by their timestamps, so a player who arrives and leaves before
 * the same deadline gets an empty window (0 points).
 */

/** One squad change for one team: a trade (N-for-N) or an accepted waiver / free-agent swap (1-for-1). */
export interface Move { entry: number; gw: number; time: number; gives: number[]; gets: number[] }

/** A player received in a trade: his own spell (impact) and his chain (impact extended). */
export interface Arrival {
  tradeId: number;
  entry: number;
  player: number;
  fromGw: number;
  at: number;
  toGw: number | null; // last week of his own spell; null = still on the team
  /** Who carried the chain and when: weight 1 = the whole chain, 0.5 = half after an even split. */
  chain: { player: number; weight: number; fromGw: number; toGw: number | null }[];
}

const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) : 0);

/** Every squad change in the league, per team, oldest first. */
export function buildMoves(trades: LeagueTrades["trades"], transactions: LeagueTransactions["transactions"]): Move[] {
  const moves: Move[] = [];
  for (const t of trades) {
    const at = time(t.response_time ?? t.offer_time);
    const ins = t.tradeitem_set.map((i) => i.element_in); // go to the proposer
    const outs = t.tradeitem_set.map((i) => i.element_out); // go to the accepter
    moves.push({ entry: t.offered_entry, gw: t.event, time: at, gives: outs, gets: ins });
    moves.push({ entry: t.received_entry, gw: t.event, time: at, gives: ins, gets: outs });
  }
  for (const x of transactions) {
    if (x.result === "a") moves.push({ entry: x.entry, gw: x.event, time: time(x.added), gives: [x.element_out], gets: [x.element_in] });
  }
  return moves.sort((a, b) => a.time - b.time);
}

/**
 * Each player received in a trade, with his own spell and his chain. The chain starts as him
 * (weight 1); whenever a carrier leaves the team, his weight passes on from that week:
 * all of it to the player picked up in a waiver / free-agent swap, or split evenly over the
 * players received in a trade. Carriers still on the team run to the end (toGw null).
 */
export function buildArrivals(trades: LeagueTrades["trades"], moves: Move[]): Arrival[] {
  const nextExit = (entry: number, player: number, after: number) =>
    moves.find((m) => m.entry === entry && m.time > after && m.gives.includes(player));

  return trades.flatMap((t) => {
    const at = time(t.response_time ?? t.offer_time);
    const received = [
      ...t.tradeitem_set.map((i) => ({ entry: t.offered_entry, player: i.element_in })),
      ...t.tradeitem_set.map((i) => ({ entry: t.received_entry, player: i.element_out })),
    ];
    return received.map(({ entry, player }) => {
      const chain: Arrival["chain"] = [];
      const queue = [{ player, weight: 1, fromGw: t.event, since: at }];
      while (queue.length) {
        const c = queue.shift()!;
        const exit = nextExit(entry, c.player, c.since);
        chain.push({ player: c.player, weight: c.weight, fromGw: c.fromGw, toGw: exit ? exit.gw - 1 : null });
        if (exit) {
          for (const next of exit.gets) {
            queue.push({ player: next, weight: c.weight / exit.gets.length, fromGw: exit.gw, since: exit.time });
          }
        }
      }
      return { tradeId: t.id, entry, player, fromGw: t.event, at, toGw: chain[0].toGw, chain };
    });
  });
}

const LAST_FINISHED_SQL = `SELECT coalesce(max(game_week), 0)::int AS gw FROM player_gw_points WHERE season_id = $1`;
const POINTS_SQL = `SELECT player_id, game_week, points FROM player_gw_points WHERE season_id = $1`;
const DELETE_SQL = `DELETE FROM trade_player_impact WHERE trade_id = ANY($1::int[])`;
const INSERT_SQL = `
  INSERT INTO trade_player_impact (trade_id, entry, player_id, from_gw, to_gw, points, weeks, impact,
                                   ext_points, ext_weeks, ext_impact)
  SELECT * FROM unnest($1::int[], $2::int[], $3::int[], $4::smallint[], $5::smallint[], $6::int[],
                       $7::smallint[], $8::float8[], $9::float8[], $10::smallint[], $11::float8[])`;
// Per-trade totals from the rows just inserted (same transaction), stored on trades.impact_* and
// trades.impact_ext_*. Summed as numeric and rounded to 1 decimal so there's no float noise.
const TOTALS_SQL = `
  WITH sides AS (
    SELECT t.id,
           round(coalesce(sum(i.impact::numeric)     FILTER (WHERE i.entry = t.offered_entry), 0), 1)  AS offered,
           round(coalesce(sum(i.impact::numeric)     FILTER (WHERE i.entry = t.received_entry), 0), 1) AS received,
           round(coalesce(sum(i.ext_impact::numeric) FILTER (WHERE i.entry = t.offered_entry), 0), 1)  AS ext_offered,
           round(coalesce(sum(i.ext_impact::numeric) FILTER (WHERE i.entry = t.received_entry), 0), 1) AS ext_received
      FROM trades t
      LEFT JOIN trade_player_impact i ON i.trade_id = t.id
     WHERE t.id = ANY($1::int[])
     GROUP BY t.id
  )
  UPDATE trades t
     SET impact_offered      = s.offered,
         impact_received     = s.received,
         impact_score        = abs(s.offered - s.received),
         impact_favors       = CASE WHEN s.offered > s.received THEN 'offered'
                                    WHEN s.offered < s.received THEN 'received' END,
         impact_ext_offered  = s.ext_offered,
         impact_ext_received = s.ext_received,
         impact_ext_score    = abs(s.ext_offered - s.ext_received),
         impact_ext_favors   = CASE WHEN s.ext_offered > s.ext_received THEN 'offered'
                                    WHEN s.ext_offered < s.ext_received THEN 'received' END,
         impact_through_gw   = $2
    FROM sides s
   WHERE t.id = s.id`;

// ROI and ROI (extended), from the impact totals just written (same transaction) and the stored
// track record: per side, impact / (track record / weeks before the trade), 2 decimals.
// Null for GW1 trades or a side with a 0 track record; the trade score needs both sides.
// Track record must be scored first (scoreTrackRecord runs before this in both endpoints).
const ROI_SQL = `
  WITH v AS (
    SELECT id,
           CASE WHEN game_week > 1 AND track_record_offered > 0
                THEN round((impact_offered * (game_week - 1) / track_record_offered)::numeric, 2) END      AS ro,
           CASE WHEN game_week > 1 AND track_record_received > 0
                THEN round((impact_received * (game_week - 1) / track_record_received)::numeric, 2) END    AS rr,
           CASE WHEN game_week > 1 AND track_record_offered > 0
                THEN round((impact_ext_offered * (game_week - 1) / track_record_offered)::numeric, 2) END  AS eo,
           CASE WHEN game_week > 1 AND track_record_received > 0
                THEN round((impact_ext_received * (game_week - 1) / track_record_received)::numeric, 2) END AS er
      FROM trades
     WHERE id = ANY($1::int[])
  )
  UPDATE trades t
     SET roi_offered      = v.ro,
         roi_received     = v.rr,
         roi_score        = abs(v.ro - v.rr),
         roi_favors       = CASE WHEN v.ro > v.rr THEN 'offered' WHEN v.ro < v.rr THEN 'received' END,
         roi_ext_offered  = v.eo,
         roi_ext_received = v.er,
         roi_ext_score    = abs(v.eo - v.er),
         roi_ext_favors   = CASE WHEN v.eo > v.er THEN 'offered' WHEN v.eo < v.er THEN 'received' END
    FROM v
   WHERE t.id = v.id`;

const round1 = (n: number) => Math.round(n * 10) / 10;

export async function computeTradeImpact(sql: NeonQueryFunction<false, false>) {
  const [{ trades }, { transactions }] = await Promise.all([
    draftGet<LeagueTrades>(`/draft/league/${LEAGUE_ID}/trades`),
    draftGet<LeagueTransactions>(`/draft/league/${LEAGUE_ID}/transactions`),
  ]);
  const done = trades.filter((t) => t.state === "p");
  const arrivals = buildArrivals(done, buildMoves(done, transactions));

  const [{ gw: lastFinished }] = (await sql.query(LAST_FINISHED_SQL, [SEASON_ID])) as { gw: number }[];
  const pointRows = (await sql.query(POINTS_SQL, [SEASON_ID])) as { player_id: number; game_week: number; points: number }[];
  const pts = new Map<number, Map<number, number>>();
  for (const r of pointRows) {
    if (!pts.has(r.player_id)) pts.set(r.player_id, new Map());
    pts.get(r.player_id)!.set(r.game_week, r.points);
  }
  // A player's points from week `from` to `to` (inclusive), finished weeks only.
  const pointsBetween = (player: number, from: number, to: number | null) => {
    let sum = 0;
    for (let gw = from; gw <= Math.min(to ?? lastFinished, lastFinished); gw++) sum += pts.get(player)?.get(gw) ?? 0;
    return sum;
  };

  const rows = arrivals.map((a) => {
    // Impact: his own spell, averaged over its finished weeks.
    const points = pointsBetween(a.player, a.fromGw, a.toGw);
    const weeks = Math.max(0, Math.min(a.toGw ?? lastFinished, lastFinished) - a.fromGw + 1);
    const impact = weeks > 0 ? round1(points / weeks) : 0;
    // Impact (extended): the whole chain, averaged over every finished week since the trade.
    const extPoints = a.chain.reduce((s, c) => s + c.weight * pointsBetween(c.player, c.fromGw, c.toGw), 0);
    const extWeeks = Math.max(0, lastFinished - a.fromGw + 1);
    const extImpact = extWeeks > 0 ? round1(extPoints / extWeeks) : 0;
    return { ...a, points, weeks, impact, extPoints: round1(extPoints), extWeeks, extImpact };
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
        rows.map((r) => r.extPoints),
        rows.map((r) => r.extWeeks),
        rows.map((r) => r.extImpact),
      ]),
      sql.query(TOTALS_SQL, [done.map((t) => t.id), lastFinished]),
      sql.query(ROI_SQL, [done.map((t) => t.id)]),
    ]);
  }
  return {
    players: rows.length,
    stillOnTeam: rows.filter((r) => r.toGw === null).length,
    chainLinks: rows.reduce((s, r) => s + r.chain.length, 0),
    throughGameWeek: lastFinished,
  };
}
