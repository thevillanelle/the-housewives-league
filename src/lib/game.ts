import { supabase } from './supabase';
import { getCurrentUser } from '../auth';

// ── Slug <-> DB id lookups ───────────────────────────────────────────────
// Presentation content (name/tier/tagline/colors) stays in src/data/*.ts,
// keyed by string slug. Only game mechanics need the numeric DB row id.

let housewifeIdBySlug: Map<string, number> | null = null;
let housewifeSlugById: Map<number, string> | null = null;

async function ensureHousewifeMaps() {
  if (housewifeIdBySlug) return;
  const { data, error } = await supabase!.from('housewives').select('id, slug');
  if (error) throw error;
  housewifeIdBySlug = new Map((data ?? []).map(r => [r.slug, r.id]));
  housewifeSlugById = new Map((data ?? []).map(r => [r.id, r.slug]));
}

async function housewifeIdFor(slug: string): Promise<number> {
  await ensureHousewifeMaps();
  const id = housewifeIdBySlug!.get(slug);
  if (id === undefined) throw new Error(`Unknown housewife slug: ${slug}`);
  return id;
}

function requireUser() {
  const user = getCurrentUser();
  if (!user) throw new Error('You must be signed in to do that.');
  return user;
}

function slugify(name: string): string {
  return name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'league';
}

function randomSuffix(): string {
  return Math.random().toString(36).slice(2, 6);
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
}

export async function getMyTeam(): Promise<MyTeam | null> {
  const user = requireUser();
  const { data, error } = await supabase!
    .from('fantasy_teams')
    .select('id, name, leagues!inner(id, name, slug, roster_size, max_teams)')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const league = Array.isArray(data.leagues) ? data.leagues[0] : data.leagues;
  return {
    teamId: data.id,
    teamName: data.name,
    leagueId: league.id,
    leagueName: league.name,
    leagueSlug: league.slug,
    rosterSize: league.roster_size,
    maxTeams: league.max_teams,
  };
}

export async function createLeague(leagueName: string, teamName: string, maxTeams: number): Promise<MyTeam> {
  const user = requireUser();
  const slug = `${slugify(leagueName)}-${randomSuffix()}`;

  const { data: league, error: leagueError } = await supabase!
    .from('leagues')
    // is_public gates the leagues SELECT RLS policy — anyone with the invite code
    // needs to be able to look the league up by slug to join it, not just the commissioner.
    .insert({ name: leagueName, slug, commissioner_id: user.id, max_teams: maxTeams, roster_size: 10, is_public: true })
    .select()
    .single();
  if (leagueError) throw leagueError;

  const { data: team, error: teamError } = await supabase!
    .from('fantasy_teams')
    .insert({ league_id: league.id, user_id: user.id, name: teamName })
    .select()
    .single();
  if (teamError) throw teamError;

  return {
    teamId: team.id,
    teamName: team.name,
    leagueId: league.id,
    leagueName: league.name,
    leagueSlug: league.slug,
    rosterSize: league.roster_size,
    maxTeams: league.max_teams,
  };
}

export async function joinLeague(code: string, teamName: string): Promise<MyTeam> {
  const user = requireUser();
  const { data: league, error: leagueError } = await supabase!
    .from('leagues')
    .select('id, name, slug, roster_size, max_teams')
    .eq('slug', code.trim())
    .maybeSingle();
  if (leagueError) throw leagueError;
  if (!league) throw new Error('No league found with that code.');

  const { count, error: countError } = await supabase!
    .from('fantasy_teams')
    .select('id', { count: 'exact', head: true })
    .eq('league_id', league.id);
  if (countError) throw countError;
  if ((count ?? 0) >= league.max_teams) throw new Error('That league is already full.');

  const { data: team, error: teamError } = await supabase!
    .from('fantasy_teams')
    .insert({ league_id: league.id, user_id: user.id, name: teamName })
    .select()
    .single();
  if (teamError) throw teamError;

  return {
    teamId: team.id,
    teamName: team.name,
    leagueId: league.id,
    leagueName: league.name,
    leagueSlug: league.slug,
    rosterSize: league.roster_size,
    maxTeams: league.max_teams,
  };
}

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

// ── Roster ───────────────────────────────────────────────────────────────

export async function fetchRoster(teamId: string): Promise<string[]> {
  await ensureHousewifeMaps();
  const { data, error } = await supabase!.from('roster_slots').select('housewife_id').eq('team_id', teamId);
  if (error) throw error;
  return (data ?? []).map(r => housewifeSlugById!.get(r.housewife_id)).filter((s): s is string => !!s);
}

export async function draftHousewife(teamId: string, slug: string): Promise<void> {
  const housewifeId = await housewifeIdFor(slug);
  const { error } = await supabase!.from('roster_slots').insert({ team_id: teamId, housewife_id: housewifeId, acquired_via: 'draft' });
  if (error) throw error;
}

export async function dropHousewife(teamId: string, slug: string): Promise<void> {
  const housewifeId = await housewifeIdFor(slug);
  const { error } = await supabase!.from('roster_slots').delete().eq('team_id', teamId).eq('housewife_id', housewifeId);
  if (error) throw error;
}

// ── Opponents / Trades ───────────────────────────────────────────────────

export interface OpponentTeam {
  teamId: string;
  name: string;
  roster: string[];
}

export async function fetchOpponentTeams(leagueId: string, excludeTeamId: string): Promise<OpponentTeam[]> {
  await ensureHousewifeMaps();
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

export async function proposeTrade(
  leagueId: string,
  fromTeamId: string,
  toTeamId: string,
  offeredSlug: string,
  requestedSlug: string
): Promise<void> {
  const [offeredId, requestedId] = await Promise.all([housewifeIdFor(offeredSlug), housewifeIdFor(requestedSlug)]);
  const { error } = await supabase!.from('trade_offers').insert({
    league_id: leagueId,
    from_team_id: fromTeamId,
    to_team_id: toTeamId,
    offered_housewife_id: offeredId,
    requested_housewife_id: requestedId,
  });
  if (error) throw error;
}

export async function fetchPendingTrades(teamId: string): Promise<PendingTrade[]> {
  await ensureHousewifeMaps();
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

export async function respondToTrade(tradeId: string, accept: boolean): Promise<void> {
  const { error } = await supabase!.rpc(accept ? 'accept_trade' : 'reject_trade', { trade_id: tradeId });
  if (error) throw error;
}

export interface TradeHistoryEntry {
  id: string;
  otherTeamName: string;
  offeredSlug: string;
  requestedSlug: string;
  status: string;
  isIncoming: boolean;
}

export async function fetchTeamTradeHistory(teamId: string): Promise<TradeHistoryEntry[]> {
  await ensureHousewifeMaps();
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
  await ensureHousewifeMaps();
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
  requireUser();
  const { error } = await supabase!.rpc('cast_votes', { p_episode_id: episodeId, p_picks: picks });
  if (error) throw new Error(error.message);
}

export interface HousewifePoints { slug: string; points: number }

/** Points each woman has earned for this team, while she was on its roster. */
export async function fetchTeamLeaders(teamId: string): Promise<HousewifePoints[]> {
  await ensureHousewifeMaps();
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
  await ensureHousewifeMaps();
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
