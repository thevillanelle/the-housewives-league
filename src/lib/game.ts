import { supabase } from './supabase';
import { getCurrentUser } from '../auth';

// ── Slug <-> DB id lookups ───────────────────────────────────────────────
// Presentation content (name/tier/tagline/colors) stays in src/data/*.ts,
// keyed by string slug. Only game mechanics need the numeric DB row id.

let housewifeSlugById: Map<number, string> | null = null;

async function ensureHousewifeMap() {
  if (housewifeSlugById) return;
  const { data, error } = await supabase!.from('housewives').select('id, slug');
  if (error) throw error;
  housewifeSlugById = new Map((data ?? []).map(r => [r.id, r.slug]));
}

function requireUser() {
  const user = getCurrentUser();
  if (!user) throw new Error('You must be signed in to do that.');
  return user;
}

// ── Team / League ────────────────────────────────────────────────────────

export interface MyTeam {
  teamId: string;
  teamName: string;
  leagueId: string;
  leagueName: string;
  leagueSlug: string;
  rosterSize: number;
  maxTeams: number;
  isCommissioner: boolean;
}

/** Every league I'm in, newest first. */
export async function fetchMyLeagues(): Promise<MyTeam[]> {
  const rows = await call<any[]>('my_leagues', {});
  return rows.map(row => ({
    teamId: row.team_id,
    teamName: row.team_name,
    leagueId: row.league_id,
    leagueName: row.league_name,
    leagueSlug: row.code,
    rosterSize: row.roster_size,
    maxTeams: row.max_teams,
    isCommissioner: row.is_commissioner,
  }));
}

/** Runs a database function. Its error messages are written for managers, so they are shown as they are. */
async function call<T = void>(name: string, args: Record<string, unknown>): Promise<T> {
  requireUser();
  const { data, error } = await supabase!.rpc(name, args);
  if (error) throw new Error(error.message);
  return data as T;
}

/** Both answer with the league's id. */
export const createLeague = (leagueName: string, teamName: string, maxTeams: number) =>
  call<string>('create_league', { p_name: leagueName, p_team_name: teamName, p_max_teams: maxTeams });
export const joinLeague = (code: string, teamName: string) =>
  call<string>('join_league', { p_code: code, p_team_name: teamName });

export const renameTeam = (teamId: string, name: string) => call('rename_team', { p_team_id: teamId, p_name: name });
export const renameLeague = (leagueId: string, name: string) => call('rename_league', { p_league_id: leagueId, p_name: name });
export const leaveLeague = (leagueId: string) => call('leave_league', { p_league_id: leagueId });
export const removeTeam = (teamId: string) => call('remove_team', { p_team_id: teamId });

// ── Draft ────────────────────────────────────────────────────────────────

export interface DraftState {
  status: 'pending' | 'drafting' | 'active' | 'complete';
  isCommissioner: boolean;
  maxTeams: number;
  rosterSize: number;
  onTheClock: string | null; // team id
  teams: { id: string; name: string }[]; // in draft order once the draft starts
  picks: { number: number; teamId: string; slug: string; auto: boolean }[];
  owners: Record<string, string>; // Housewife slug -> team id, for the whole league
}

export async function fetchDraft(leagueId: string): Promise<DraftState> {
  const state = await call<DraftState | null>('draft_state', { p_league_id: leagueId });
  if (!state) throw new Error('You are not in that league.');
  return state;
}

export const startDraft = (leagueId: string) => call('start_draft', { p_league_id: leagueId });
export const draftPick = (leagueId: string, slug: string) => call('draft_pick', { p_league_id: leagueId, p_slug: slug });
export const autoPick = (leagueId: string, pickNumber: number) =>
  call('auto_pick', { p_league_id: leagueId, p_pick_number: pickNumber });
export const addFreeAgent = (teamId: string, slug: string) => call('add_free_agent', { p_team_id: teamId, p_slug: slug });
export const dropHousewife = (teamId: string, slug: string) => call('drop_housewife', { p_team_id: teamId, p_slug: slug });

export interface StandingsRow {
  teamId: string;
  name: string;
  points: number;
}

export async function fetchStandings(leagueId: string): Promise<StandingsRow[]> {
  const { data, error } = await supabase!.rpc('league_standings', { p_league_id: leagueId });
  if (error) throw error;
  return (data ?? []).map((row: any) => ({ teamId: row.team_id, name: row.name, points: Number(row.points) }));
}

// ── Opponents / Trades ───────────────────────────────────────────────────

export interface OpponentTeam {
  teamId: string;
  name: string;
  roster: string[];
}

export async function fetchOpponentTeams(leagueId: string, excludeTeamId: string): Promise<OpponentTeam[]> {
  await ensureHousewifeMap();
  const { data: teams, error: teamsError } = await supabase!
    .from('fantasy_teams')
    .select('id, name')
    .eq('league_id', leagueId)
    .neq('id', excludeTeamId);
  if (teamsError) throw teamsError;
  if (!teams || teams.length === 0) return [];

  const teamIds = teams.map(t => t.id);
  const { data: slots, error: slotsError } = await supabase!
    .from('roster_slots')
    .select('team_id, housewife_id')
    .in('team_id', teamIds);
  if (slotsError) throw slotsError;

  return teams.map(team => ({
    teamId: team.id,
    name: team.name,
    roster: (slots ?? [])
      .filter(s => s.team_id === team.id)
      .map(s => housewifeSlugById!.get(s.housewife_id))
      .filter((s): s is string => !!s),
  }));
}

export interface PendingTrade {
  id: string;
  fromTeamId: string;
  fromTeamName: string;
  offeredSlug: string;
  requestedSlug: string;
  createdAt: string;
}

export const proposeTrade = (fromTeamId: string, toTeamId: string, offeredSlug: string, requestedSlug: string) =>
  call('propose_trade', { p_from_team: fromTeamId, p_to_team: toTeamId, p_offered: offeredSlug, p_requested: requestedSlug });

export async function fetchPendingTrades(teamId: string): Promise<PendingTrade[]> {
  await ensureHousewifeMap();
  const { data, error } = await supabase!
    .from('trade_offers')
    .select('id, from_team_id, offered_housewife_id, requested_housewife_id, created_at, fantasy_teams!trade_offers_from_team_id_fkey(name)')
    .eq('to_team_id', teamId)
    .eq('status', 'pending')
    .order('created_at', { ascending: false });
  if (error) throw error;

  return (data ?? []).map((row: any) => ({
    id: row.id,
    fromTeamId: row.from_team_id,
    fromTeamName: Array.isArray(row.fantasy_teams) ? row.fantasy_teams[0]?.name : row.fantasy_teams?.name,
    offeredSlug: housewifeSlugById!.get(row.offered_housewife_id) ?? '',
    requestedSlug: housewifeSlugById!.get(row.requested_housewife_id) ?? '',
    createdAt: row.created_at,
  }));
}

export const respondToTrade = (tradeId: string, accept: boolean) =>
  call(accept ? 'accept_trade' : 'reject_trade', { trade_id: tradeId });

export interface TradeHistoryEntry {
  id: string;
  otherTeamName: string;
  offeredSlug: string;
  requestedSlug: string;
  status: string;
  isIncoming: boolean;
}

export async function fetchTeamTradeHistory(teamId: string): Promise<TradeHistoryEntry[]> {
  await ensureHousewifeMap();
  const { data, error } = await supabase!
    .from('trade_offers')
    .select(`
      id, from_team_id, to_team_id, offered_housewife_id, requested_housewife_id, status,
      from_team:fantasy_teams!trade_offers_from_team_id_fkey(name),
      to_team:fantasy_teams!trade_offers_to_team_id_fkey(name)
    `)
    .or(`from_team_id.eq.${teamId},to_team_id.eq.${teamId}`)
    .order('created_at', { ascending: false })
    .limit(25);
  if (error) throw error;

  return (data ?? []).map((row: any) => {
    const isIncoming = row.to_team_id === teamId;
    const otherTeam = isIncoming ? row.from_team : row.to_team;
    return {
      id: row.id,
      otherTeamName: Array.isArray(otherTeam) ? otherTeam[0]?.name : otherTeam?.name,
      offeredSlug: housewifeSlugById!.get(row.offered_housewife_id) ?? '',
      requestedSlug: housewifeSlugById!.get(row.requested_housewife_id) ?? '',
      status: row.status,
      isIncoming,
    };
  });
}

// ── Voting / Scoring ─────────────────────────────────────────────────────
// The browser only sends votes. Counting and awarding happen in the database
// (supabase/migrations/20261225_fair_scoring.sql).

export type VoteCategory =
  | 'mvp' | 'best_confessional' | 'best_read' | 'best_moment' | 'drama_impact'
  | 'best_confrontation_winner' | 'best_confrontation_loser';

/** The women picked in each category. Only Best Moment takes more than one. */
export type VotePicks = Partial<Record<VoteCategory, string[]>>;

export interface OpenEpisode {
  id: number;
  franchiseSlug: string;
  seasonNumber: number;
  episodeNumber: number;
  title: string | null;
  closesAt: Date;
}

/** Awards any episode whose voting has closed since someone last opened the app. */
export async function scoreClosedEpisodes(): Promise<void> {
  const { error } = await supabase!.rpc('score_closed_episodes');
  if (error) throw error;
}

export async function fetchOpenEpisodes(): Promise<OpenEpisode[]> {
  const { data, error } = await supabase!.rpc('open_episodes');
  if (error) throw error;
  return (data ?? []).map((row: any) => ({
    id: row.id,
    franchiseSlug: row.franchise_slug,
    seasonNumber: row.season_number,
    episodeNumber: row.episode_number,
    title: row.title,
    closesAt: new Date(row.closes_at),
  }));
}

export async function fetchScoringRules(): Promise<Map<string, number>> {
  const { data, error } = await supabase!.from('scoring_rules').select('key, value');
  if (error) throw error;
  return new Map((data ?? []).map(r => [r.key, r.value]));
}

/** My saved picks, by episode id. */
export async function fetchMyVotes(episodeIds: number[]): Promise<Map<number, VotePicks>> {
  const user = requireUser();
  await ensureHousewifeMap();
  const byEpisode = new Map<number, VotePicks>();
  if (!episodeIds.length) return byEpisode;
  const { data, error } = await supabase!
    .from('votes').select('episode_id, category, housewife_id').eq('user_id', user.id).in('episode_id', episodeIds);
  if (error) throw error;
  for (const row of data ?? []) {
    const picks = byEpisode.get(row.episode_id) ?? {};
    const slug = housewifeSlugById!.get(row.housewife_id);
    if (slug) (picks[row.category as VoteCategory] ??= []).push(slug);
    byEpisode.set(row.episode_id, picks);
  }
  return byEpisode;
}

/** Saves picks for one episode. An empty list clears that category. */
export async function castVotes(episodeId: number, picks: VotePicks): Promise<void> {
  await call('cast_votes', { p_episode_id: episodeId, p_picks: picks });
}

export interface HousewifePoints { slug: string; points: number }

/** Points each woman has earned for this team, while she was on its roster. */
export async function fetchTeamLeaders(teamId: string): Promise<HousewifePoints[]> {
  await ensureHousewifeMap();
  const { data, error } = await supabase!.rpc('team_scores', { p_team_id: teamId });
  if (error) throw error;
  const totals = new Map<string, number>();
  for (const row of data ?? []) {
    const slug = housewifeSlugById!.get(row.housewife_id);
    if (slug) totals.set(slug, (totals.get(slug) ?? 0) + row.points);
  }
  return [...totals].map(([slug, points]) => ({ slug, points })).sort((a, b) => b.points - a.points);
}

export interface EpisodeAward { slug: string; category: string; points: number; reason: string }

export interface EpisodeResult {
  episodeId: number;
  franchiseSlug: string;
  seasonNumber: number;
  episodeNumber: number;
  title: string | null;
  awards: EpisodeAward[];
}

/** The most recent episodes that were voted on, with every award given. */
export async function fetchEpisodeResults(limit = 12): Promise<EpisodeResult[]> {
  await ensureHousewifeMap();
  const { data, error } = await supabase!
    .from('episodes')
    .select(`
      id, episode_number, title,
      seasons!inner(season_number, franchises!inner(slug)),
      fantasy_scores!inner(housewife_id, category, points, reason)
    `)
    .not('scored_at', 'is', null)
    .order('air_date', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []).map((row: any) => ({
    episodeId: row.id,
    franchiseSlug: row.seasons.franchises.slug,
    seasonNumber: row.seasons.season_number,
    episodeNumber: row.episode_number,
    title: row.title,
    awards: row.fantasy_scores
      .map((s: any) => ({
        slug: housewifeSlugById!.get(s.housewife_id) ?? '', category: s.category, points: s.points, reason: s.reason ?? '',
      }))
      .filter((a: EpisodeAward) => a.slug),
  }));
}
