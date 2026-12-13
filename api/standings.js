// GET /api/standings?cup=1
// Group-phase totals per team for a cup, computed from team_points over the
// qualifier window: game weeks qualifier_start .. qualifier_start + qualifier_legs - 1.
import { neon } from "@neondatabase/serverless";

// Last finished game week, from the draft API's /game status. team_points also holds weeks
// still being played, so "has data" doesn't mean "finished". Returns null if the API is
// unreachable; the caller then treats the latest week with data as unfinished.
async function lastFinishedGameWeek() {
  try {
    const r = await fetch("https://draft.premierleague.com/api/game", {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) return null;
    const g = await r.json();
    if (!Number.isInteger(g.current_event)) return null;
    return g.current_event_finished ? g.current_event : g.current_event - 1;
  } catch {
    return null;
  }
}

export default async function handler(req, res) {
  const cupId = Number.parseInt(req.query?.cup ?? "1", 10);
  if (!Number.isInteger(cupId) || cupId < 1) {
    return res.status(400).json({ error: "Invalid cup id" });
  }
  if (!process.env.DATABASE_URL) {
    return res.status(500).json({ error: "DATABASE_URL is not configured" });
  }

  try {
    const sql = neon(process.env.DATABASE_URL);
    const finishedFromApi = lastFinishedGameWeek(); // runs alongside the DB queries

    const [cup] = await sql`
      select id, btrim(name, E' \t\r\n') as name, season_id, qualifier_start, qualifier_legs,
             quarter_final_start, quarter_final_legs, semi_final_start, semi_final_legs,
             final_start, final_legs
      from cups where id = ${cupId}`;
    if (!cup) return res.status(404).json({ error: `Cup ${cupId} not found` });

    const gwFrom = cup.qualifier_start;
    const gwTo = cup.qualifier_start + cup.qualifier_legs - 1;

    // Knockout rounds: each covers game weeks start .. start + legs - 1.
    const round = (start, legs) => {
      const s = Number(start), n = Math.max(0, Number(legs) || 0);
      return Number.isInteger(s) ? { start: s, legs: n, gameWeeks: Array.from({ length: n }, (_, i) => s + i) } : null;
    };
    const rounds = {
      qf: round(cup.quarter_final_start, cup.quarter_final_legs),
      sf: round(cup.semi_final_start, cup.semi_final_legs),
      final: round(cup.final_start, cup.final_legs),
    };
    const koWeeks = [...new Set(Object.values(rounds).flatMap(r => (r ? r.gameWeeks : [])))];

    // Group membership for this cup, in seed order: { A: [teamId, ...], ... }.
    const groupRows = await sql`
      select group_name, team_id, week_1_place, week_2_place, week_3_place from cup_groups
      where cup_id = ${cupId} order by group_name, seed`;
    if (!groupRows.length) {
      return res.status(409).json({ error: `Cup ${cupId} has no groups configured` });
    }
    const groups = {};
    for (const r of groupRows) (groups[r.group_name] ||= []).push(r.team_id);
    const teamIds = groupRows.map(r => r.team_id);

    // Only this cup's teams. Left join so teams with no rows yet still appear with zeros.
    // Bonus = sum of team_points.bonus (lineup bonus, written by the sync) over the window.
    const teams = await sql`
      select t.id, t.name, t.manager,
             coalesce(t.cups, 0)::int as cups,
             coalesce(t.leagues, 0)::int as leagues,
             coalesce(t.pachangas, 0)::int as pachangas,
             coalesce(sum(p.points), 0)::int as points,
             coalesce(max(p.points), 0)::int as high,
             coalesce(sum(p.bonus), 0)::int as bonus,
             count(p.game_week)::int as weeks
      from cup_groups g
      join teams t on t.id = g.team_id
      left join team_points p
        on p.team_id = t.id
       and p.season_id = ${cup.season_id}
       and p.game_week between ${gwFrom} and ${gwTo}
      where g.cup_id = ${cupId}
      group by t.id, t.name, t.manager, t.cups, t.leagues, t.pachangas
      order by t.id`;

    // Movement: the current qualifier week is the latest one with any data (finished or in
    // progress). Each team's live place is compared on the page with its stored final place
    // from the week before (week_N_place, written by the sync once week N finishes).
    const [{ latest }] = await sql`
      select max(game_week) as latest from team_points
      where season_id = ${cup.season_id}
        and game_week between ${gwFrom} and ${gwTo}
        and team_id = any(${teamIds})`;
    const currentWeek = latest == null ? null : latest - gwFrom + 1;
    const prevWeek = currentWeek != null && currentWeek >= 2 && currentWeek <= 4 ? currentWeek - 1 : null;
    const prevPlace = new Map(groupRows.map(r => [r.team_id, prevWeek ? r[`week_${prevWeek}_place`] : null]));
    for (const t of teams) t.prevPlace = prevPlace.get(t.id) ?? null;

    // Per-week qualifier points for the hover hint: { gw: points } per team.
    const weekRows = await sql`
      select team_id, game_week, points from team_points
      where season_id = ${cup.season_id}
        and game_week between ${gwFrom} and ${gwTo}
        and team_id = any(${teamIds})`;
    const weekPoints = {};
    for (const r of weekRows) (weekPoints[r.team_id] ||= {})[r.game_week] = r.points;
    for (const t of teams) t.weekPoints = weekPoints[t.id] || {};

    // Per-team, per-game-week points for every knockout game week: { teamId: { gw: points } }.
    const koRows = koWeeks.length
      ? await sql`
          select team_id, game_week, points, bonus from team_points
          where season_id = ${cup.season_id}
            and game_week = any(${koWeeks})
            and team_id = any(${teamIds})`
      : [];
    const koPoints = {}, koBonus = {};
    for (const r of koRows) {
      (koPoints[r.team_id] ||= {})[r.game_week] = r.points;
      (koBonus[r.team_id] ||= {})[r.game_week] = r.bonus;
    }

    // Which game weeks are final. If the draft API can't be reached, be conservative:
    // the newest week with any data is assumed to still be in progress.
    let lastFinished = await finishedFromApi;
    if (lastFinished == null) {
      const [{ maxgw }] = await sql`select max(game_week) as maxgw from team_points where season_id = ${cup.season_id}`;
      lastFinished = maxgw == null ? 0 : maxgw - 1;
    }

    // Short edge cache only: DB edits (e.g. cups settings) show up within a minute.
    res.setHeader("Cache-Control", "public, max-age=0, s-maxage=60");
    return res.status(200).json({
      cup: {
        id: cup.id, name: cup.name, seasonId: cup.season_id, gwFrom, gwTo, legs: cup.qualifier_legs,
        currentGameWeek: latest ?? null, // latest qualifier game week with data
        prevGameWeek: prevWeek ? gwFrom + prevWeek - 1 : null, // week the stored places come from
        lastFinishedGameWeek: lastFinished, // weeks after this are still in progress or not started
      },
      groups,
      teams,
      knockout: { rounds, points: koPoints, bonus: koBonus },
    });
  } catch (err) {
    console.error("standings query failed", err);
    return res.status(500).json({ error: "Could not load standings" });
  }
}
