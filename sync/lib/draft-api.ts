const BASE_URL = "https://draft.premierleague.com/api";

export const LEAGUE_ID = 2808;

export async function draftGet<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE_URL}${path}`, {
    headers: { Accept: "application/json", "User-Agent": "league-sync/1.0" },
  });
  if (!res.ok) {
    throw new Error(`Draft API ${path} responded ${res.status} ${res.statusText}`);
  }
  return (await res.json()) as T;
}

export interface LeagueEntry {
  id: number; // league-entry id, referenced by standings[].league_entry
  entry_id: number; // team id used by other endpoints -> stored as teams.epl_id
  entry_name: string;
  player_first_name: string;
  player_last_name: string;
}

export interface Standing {
  league_entry: number;
  event_total: number; // points in the current gameweek
  total: number; // season total
  rank: number;
}

export interface LeagueDetails {
  league_entries: LeagueEntry[];
  standings: Standing[];
}

export interface GameStatus {
  current_event: number;
  current_event_finished: boolean;
  next_event: number;
}

/** /entry/{entry_id}/event/{gw}: the team's 15 picks and the automatic subs. */
export interface EntryEvent {
  picks: { element: number; position: number; multiplier: number }[]; // positions 1-11 start, 12-15 bench
  subs: { element_in: number; element_out: number; event: number }[];
}

/** /event/{gw}/live: per-player stats for the gameweek, keyed by element id. */
export interface EventLive {
  elements: Record<string, { stats: { total_points: number; bonus: number } }>;
}

/** /draft/league/{id}/trades: trades in the league (the public list holds processed ones). */
export interface LeagueTrades {
  trades: {
    id: number;
    event: number;
    offered_entry: number; // entry id of the team that proposed it
    received_entry: number; // entry id of the team that accepted it
    offer_time: string | null;
    response_time: string | null;
    state: string; // "p" = processed
    tradeitem_set: { element_in: number; element_out: number }[]; // in -> offered_entry, out -> received_entry
  }[];
}

/** /draft/league/{id}/transactions: waiver ("w") and free-agent ("f") moves; result "a" = accepted. */
export interface LeagueTransactions {
  transactions: {
    id: number;
    entry: number;
    element_in: number;
    element_out: number;
    event: number; // first game week the move is in effect
    added: string; // when it was made
    kind: string;
    result: string;
  }[];
}

/** /bootstrap-static: players, clubs and positions for the season. */
export interface BootstrapStatic {
  elements: { id: number; web_name: string; first_name: string; second_name: string; team: number; element_type: number }[];
  teams: { id: number; short_name: string }[];
  element_types: { id: number; singular_name_short: string }[];
}

export interface EntryHistory {
  history: { event: number; points: number; total_points: number }[];
}
