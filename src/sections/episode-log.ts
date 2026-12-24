import { HOUSEWIVES, TIER_COLORS } from '../data/housewives';
import { FRANCHISES } from '../data/franchises';
import { getCurrentUser } from '../auth';
import { lockedPanel, wireLockButtons } from './fantasy';
import { escapeHtml } from '../lib/html';
import { fetchEpisodeResults, fetchTeamLeaders, type EpisodeResult, type HousewifePoints } from '../lib/game';

const AWARD_LABELS: [category: string, label: string][] = [
  ['mvp_1st', 'Episode MVP'],
  ['mvp_2nd', 'MVP second place'],
  ['mvp_3rd', 'MVP third place'],
  ['best_confessional', 'Best Confessional'],
  ['best_read', 'Best Read'],
  ['best_moment', 'Best Moment'],
  ['drama_impact', 'Drama Impact'],
  ['best_confrontation_winner', 'Confrontation win'],
  ['best_confrontation_loser', 'Confrontation loss'],
  ['fan_momentum', 'Landslide bonus'],
];
const AWARD_ORDER = new Map(AWARD_LABELS.map(([category], i) => [category, i]));
const AWARD_NAME = new Map(AWARD_LABELS);

const nameOf = (slug: string) => HOUSEWIVES.find(h => h.id === slug)?.name ?? slug;

function empty(title: string, sub: string): string {
  return `
    <div class="elog-empty">
      <div class="elog-empty-icon">◇</div>
      <div class="elog-empty-msg">${title}</div>
      <div class="elog-empty-sub">${sub}</div>
    </div>`;
}

function leaderRow({ slug, points }: HousewifePoints, i: number): string {
  const h = HOUSEWIVES.find(hw => hw.id === slug);
  if (!h) return '';
  const color = FRANCHISES.find(f => f.id === h.primaryFranchise)?.color ?? '#7a5c68';
  const initials = h.name.split(' ').map(p => p[0]).join('').slice(0, 2).toUpperCase();
  return `
    <div class="elog-ldr-row">
      <div class="elr-rank">${i + 1}</div>
      <div class="elr-avatar" style="border-color:${color}">${initials}</div>
      <div class="elr-name">${h.name}</div>
      <div class="elr-pts" style="color:${TIER_COLORS[h.tier]}">+${points} pts</div>
    </div>`;
}

function resultCard(result: EpisodeResult, roster: string[]): string {
  const abbr = FRANCHISES.find(f => f.id === result.franchiseSlug)?.abbr ?? result.franchiseSlug.toUpperCase();
  const awards = [...result.awards].sort((a, b) =>
    (AWARD_ORDER.get(a.category) ?? 99) - (AWARD_ORDER.get(b.category) ?? 99));
  return `
    <div class="elog-session">
      <div class="els-header">
        <span class="els-ep">${abbr} S${result.seasonNumber} E${result.episodeNumber}</span>
        <span class="els-date">${escapeHtml(result.title ?? '')}</span>
      </div>
      ${awards.map(a => `
        <div class="els-row">
          <span class="els-name">${AWARD_NAME.get(a.category) ?? a.category}: ${nameOf(a.slug)}${roster.includes(a.slug) ? ' ★' : ''}</span>
          <span style="color:var(--gold)" title="${escapeHtml(a.reason)}">+${a.points}</span>
        </div>`).join('')}
    </div>`;
}

export async function renderEpisodeLog(teamId: string | null, roster: string[]) {
  const panel = document.getElementById('episode-log-panel');
  if (!panel) return;
  if (!getCurrentUser()) { panel.innerHTML = lockedPanel('see your episode log'); wireLockButtons(panel); return; }

  panel.innerHTML = '<div class="elog-empty-sub">Loading…</div>';
  let leaders: HousewifePoints[];
  let results: EpisodeResult[];
  try {
    [leaders, results] = await Promise.all([teamId ? fetchTeamLeaders(teamId) : [], fetchEpisodeResults()]);
  } catch (err) {
    console.error('Could not load the episode log', err);
    panel.innerHTML = empty('The log could not load', 'Open this tab again to retry.');
    return;
  }

  if (results.length === 0) {
    panel.innerHTML = empty('No results yet', 'Winners show up here when voting on an episode closes, a week after it airs.');
    return;
  }

  panel.innerHTML = `
    <div class="elog-layout">
      <div class="elog-col">
        <div class="elog-col-header">
          <span class="elog-col-label">Your Top Scorers</span>
          <span class="elog-col-hint">Points earned on your team</span>
        </div>
        <div class="elog-leaderboard">${leaders.map(leaderRow).join('') ||
          '<div style="padding:16px;color:var(--muted);font-size:11px">Nobody has scored for your team yet. A woman earns you points for episodes that air while she is on your roster.</div>'}</div>
      </div>
      <div class="elog-col">
        <div class="elog-col-header">
          <span class="elog-col-label">Episode Results</span>
          <span class="elog-col-hint">★ on your roster</span>
        </div>
        <div class="elog-sessions">${results.map(r => resultCard(r, roster)).join('')}</div>
      </div>
    </div>`;
}
