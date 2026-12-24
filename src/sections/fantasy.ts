import * as d3 from 'd3';
import { HOUSEWIVES, TIER_COLORS, TIER_LABELS } from '../data/housewives';
import { FRANCHISES } from '../data/franchises';
import { renderTrades } from './trades';
import { initDraft, renderDraft } from './draft';
import { renderLeaguePanel } from './league';
import { loadVoting, renderVoting } from './voting';
import { renderEpisodeLog } from './episode-log';
import { escapeHtml } from '../lib/html';
import { getCurrentUser, onAuthChange, openAuthModal } from '../auth';
import {
  fetchMyLeagues, dropHousewife, fetchDraft,
  fetchStandings, scoreClosedEpisodes,
  type DraftState, type MyTeam, type StandingsRow,
} from '../lib/game';

// ── State ────────────────────────────────────────────────────────────────

const LEAGUE_KEY = 'thl:league'; // the league this browser last looked at

let leagues: MyTeam[] = [];
export let myTeam: MyTeam | null = null;
export let rosterSlugs: string[] = [];
let draft: DraftState | null = null;
let loadError = '';
let standings: StandingsRow[] = [];
let loading = false;

export function getMyRosterSlugs(): string[] { return rosterSlugs; }

function applyDraft(next: DraftState | null) {
  draft = next;
  rosterSlugs = next && myTeam
    ? Object.entries(next.owners).filter(([, teamId]) => teamId === myTeam!.teamId).map(([slug]) => slug)
    : [];
}

/** Re-reads rosters and the draft. Redraws only when something moved, so it is safe to call on a timer. */
export async function reloadDraft() {
  if (!myTeam) return;
  const teamId = myTeam.teamId;
  const next = await fetchDraft(myTeam.leagueId);
  if (myTeam?.teamId !== teamId || JSON.stringify(next) === JSON.stringify(draft)) return;
  applyDraft(next);
  refresh();
}

function getFranchise(id: string) { return FRANCHISES.find(f => f.id === id); }
function getFranchiseColor(id: string) { return getFranchise(id)?.color ?? '#7a5c68'; }
function getFranchiseAbbr(id: string) { return getFranchise(id)?.abbr ?? id.toUpperCase(); }
function getInitials(name: string) { return name.split(' ').map(p => p[0]).join('').slice(0, 2).toUpperCase(); }

/** Remembers which league to show. Reloads it too, unless the caller is about to. */
export function selectLeague(leagueId: string, reload = true) {
  localStorage.setItem(LEAGUE_KEY, leagueId);
  if (reload) loadState();
}

export async function loadState() {
  const user = getCurrentUser();
  if (!user) {
    leagues = [];
    myTeam = null;
    applyDraft(null);
    standings = [];
    refresh();
    return;
  }

  loading = true;
  loadError = '';
  refresh();
  loadVoting();
  try {
    // Standings still load if this fails; the next visit counts the votes instead.
    await scoreClosedEpisodes().catch(err => console.error('Could not count closed episodes', err));
    leagues = await fetchMyLeagues();
    myTeam = leagues.find(l => l.leagueId === localStorage.getItem(LEAGUE_KEY)) ?? leagues[0] ?? null;
    if (myTeam) {
      const [nextDraft, nextStandings] = await Promise.all([fetchDraft(myTeam.leagueId), fetchStandings(myTeam.leagueId)]);
      applyDraft(nextDraft);
      standings = nextStandings;
    } else {
      applyDraft(null);
      standings = [];
    }
  } catch (err) {
    console.error('Could not load your league', err);
    loadError = 'Your league could not load. Check your connection and try again.';
  } finally {
    loading = false;
    refresh();
  }
}

export function lockedPanel(action: string): string {
  return `
    <div class="league-setup">
      <div class="ls-prompt">Sign in to ${action}</div>
      <div class="ls-btns">
        <button class="ls-btn" id="lock-sign-in">Sign In</button>
      </div>
    </div>`;
}

export function wireLockButtons(root: HTMLElement) {
  root.querySelectorAll<HTMLElement>('#lock-sign-in').forEach(btn => {
    btn.addEventListener('click', openAuthModal);
  });
}

// ── Roster ─────────────────────────────────────────────────────────────────

function updateRosterHeader() {
  const el = document.getElementById('roster-count');
  if (el) el.textContent = myTeam ? `${rosterSlugs.length} / ${myTeam.rosterSize} Players Drafted` : '0 / 10 Players Drafted';
}

function updateRosterValue() {
  const el = document.getElementById('roster-value');
  if (!el) return;
  const total = HOUSEWIVES.filter(h => rosterSlugs.includes(h.id)).reduce((s, h) => s + h.fantasyValue, 0);
  el.textContent = total.toLocaleString();
}

function renderRosterGrid() {
  const grid = document.getElementById('roster-grid');
  if (!grid) return;

  if (!getCurrentUser()) { grid.innerHTML = lockedPanel('draft players'); wireLockButtons(grid); return; }
  if (!myTeam) { grid.innerHTML = '<div class="elog-empty-sub">Set up your league to start drafting.</div>'; return; }

  const drafted = HOUSEWIVES.filter(h => rosterSlugs.includes(h.id));
  const empty = myTeam.rosterSize - drafted.length;

  const draftedHTML = drafted.map(h => {
    const fc = getFranchiseColor(h.primaryFranchise);
    const abbr = getFranchiseAbbr(h.primaryFranchise);
    const tc = TIER_COLORS[h.tier];
    return `
      <div class="roster-slot filled" style="--fc:${fc}">
        <div class="rs-stripe"></div>
        <div class="rs-content">
          <div class="rs-avatar" style="border-color:${fc}">${getInitials(h.name)}</div>
          <div class="rs-info">
            <div class="rs-name">${h.name}</div>
            <div class="rs-meta"><span style="color:${fc}">${abbr}</span><span style="color:${tc};margin-left:6px">${TIER_LABELS[h.tier]}</span></div>
          </div>
          <div class="rs-value">${h.fantasyValue.toLocaleString()}</div>
          ${draft?.status === 'active' ? `<button class="rs-remove" data-id="${h.id}" aria-label="Drop ${h.name}">✕</button>` : ''}
        </div>
      </div>`;
  }).join('');

  const emptyHTML = Array.from({ length: Math.max(empty, 0) }, (_, i) => `
    <div class="roster-slot empty">
      <div class="rs-icon">◇</div>
      <div class="rs-label">Open Slot ${drafted.length + i + 1}</div>
    </div>`).join('');

  grid.innerHTML = draftedHTML + emptyHTML;
  grid.querySelectorAll<HTMLElement>('.rs-remove').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      if (!myTeam) return;
      (btn as HTMLButtonElement).disabled = true;
      await dropHousewife(myTeam.teamId, btn.dataset.id!).catch(err => console.error('Could not drop her', err));
      await reloadDraft();
    });
  });
}

function refresh() {
  renderRosterGrid();
  renderDraft(myTeam, draft, rosterSlugs);
  updateRosterHeader();
  updateRosterValue();
  renderVoting();
  renderLeaguePanel({ leagues, current: myTeam, draft, standings, loading, loadError, reload: loadState });
}

// ── Tab Manager ─────────────────────────────────────────────────────────────

function initTabs() {
  document.querySelectorAll<HTMLElement>('.ft-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.ft-tab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const tab = btn.dataset.tab!;

      const panelIds = ['fp-command', 'fp-trades', 'fp-log'];
      panelIds.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.style.display = 'none';
      });

      const active = document.getElementById(`fp-${tab}`);
      if (active) active.style.display = '';

      if (tab === 'trades') renderTrades();
      if (tab === 'log') renderEpisodeLog(myTeam?.teamId ?? null, rosterSlugs);
      if (tab === 'command') refresh();
    });
  });

  document.addEventListener('thl:trade-complete', () => {
    loadState();
  });
}

// ── Fantasy Analytics (D3) ─────────────────────────────────────────────────

function renderAnalyticsChart() {
  const el = document.getElementById('fantasy-analytics-chart');
  if (!el || el.dataset.init) return;
  el.dataset.init = '1';

  const rosterList = HOUSEWIVES.filter(h => rosterSlugs.includes(h.id))
    .sort((a, b) => b.fantasyValue - a.fantasyValue);

  if (rosterList.length === 0) {
    el.innerHTML = '<div style="padding:24px;text-align:center;font-family:Space Mono,monospace;font-size:9px;letter-spacing:2px;color:var(--muted);text-transform:uppercase">Draft players to see analytics</div>';
    return;
  }

  const margin = { top: 8, right: 60, bottom: 8, left: 120 };
  const width = (el.clientWidth || 400) - margin.left - margin.right;
  const barH = 22;
  const height = rosterList.length * (barH + 4);

  d3.select(el).select('svg').remove();

  const svg = d3.select(el).append('svg')
    .attr('width', '100%')
    .attr('height', height + margin.top + margin.bottom)
    .attr('viewBox', `0 0 ${width + margin.left + margin.right} ${height + margin.top + margin.bottom}`);

  const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);

  const x = d3.scaleLinear()
    .domain([0, d3.max(rosterList, d => d.fantasyValue) ?? 1000])
    .range([0, width]);

  const y = d3.scaleBand<number>()
    .domain(rosterList.map((_, i) => i))
    .range([0, height])
    .padding(0.2);

  g.selectAll('rect').data(rosterList).join('rect')
    .attr('x', 0).attr('y', (_, i) => y(i) ?? 0)
    .attr('width', d => x(d.fantasyValue))
    .attr('height', y.bandwidth())
    .attr('fill', d => TIER_COLORS[d.tier])
    .attr('fill-opacity', 0.22)
    .attr('rx', 2);

  g.selectAll('.bar-border').data(rosterList).join('line')
    .attr('x1', 0).attr('x2', d => x(d.fantasyValue))
    .attr('y1', (_, i) => (y(i) ?? 0) + y.bandwidth())
    .attr('y2', (_, i) => (y(i) ?? 0) + y.bandwidth())
    .attr('stroke', d => TIER_COLORS[d.tier]).attr('stroke-width', 1).attr('stroke-opacity', 0.5);

  g.selectAll('.name').data(rosterList).join('text')
    .attr('x', -6).attr('y', (_, i) => (y(i) ?? 0) + y.bandwidth() / 2 + 1)
    .attr('text-anchor', 'end').attr('dominant-baseline', 'middle')
    .attr('fill', '#f0e8d8').attr('font-size', '10px').attr('font-family', 'Inter,sans-serif')
    .text(d => d.name.split(' ')[0] + ' ' + d.name.split(' ').slice(-1)[0]);

  g.selectAll('.val').data(rosterList).join('text')
    .attr('x', d => x(d.fantasyValue) + 6).attr('y', (_, i) => (y(i) ?? 0) + y.bandwidth() / 2 + 1)
    .attr('dominant-baseline', 'middle')
    .attr('fill', d => TIER_COLORS[d.tier]).attr('font-size', '9px')
    .attr('font-family', 'Space Mono,monospace').attr('font-weight', '700')
    .text(d => d.fantasyValue.toLocaleString());
}

// ── Init ───────────────────────────────────────────────────────────────────

export function initFantasy() {
  initDraft();
  initTabs();
  refresh();
  onAuthChange(() => { loadState(); });
  loadState();

  document.addEventListener('thl:navigate', (e: Event) => {
    if ((e as CustomEvent).detail === 'fantasy') {
      renderAnalyticsChart();
    }
  });
}
