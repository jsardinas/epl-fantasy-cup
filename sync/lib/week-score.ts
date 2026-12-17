import { draftGet, type EntryEvent, type EventLive } from "./draft-api.js";
import type { TeamRow, WeekPoints } from "./team-points.js";

/**
 * Final lineup for a gameweek: the starting 11 (positions 1-11) with the
 * automatic subs applied (each element_out replaced by its element_in).
 */
export function finalLineup(entry: EntryEvent): number[] {
  let lineup = entry.picks.filter((p) => p.position <= 11).map((p) => p.element);
  for (const s of entry.subs ?? []) {
    lineup = lineup.map((el) => (el === s.element_out ? s.element_in : el));
  }
  return lineup;
}

/** Points and bonus for one team's gameweek, from its picks and the live player stats. */
export function scoreEntry(entry: EntryEvent, live: EventLive): { points: number; bonus: number } {
  let points = 0;
  let bonus = 0;
  for (const el of finalLineup(entry)) {
    const stats = live.elements[String(el)]?.stats;
    points += stats?.total_points ?? 0;
    bonus += stats?.bonus ?? 0;
  }
  return { points, bonus };
}

/**
 * Fetches one gameweek for all teams: 1 live call + 1 picks call per team.
 * Any failed request rejects, so callers write nothing for a partial week.
 */
export async function fetchWeekPoints(teams: TeamRow[], gameWeek: number): Promise<WeekPoints[]> {
  const [live, entries] = await Promise.all([
    draftGet<EventLive>(`/event/${gameWeek}/live`),
    Promise.all(teams.map((t) => draftGet<EntryEvent>(`/entry/${t.epl_id}/event/${gameWeek}`))),
  ]);
  return teams.map((team, i) => ({ teamId: team.id, gameWeek, ...scoreEntry(entries[i], live) }));
}
