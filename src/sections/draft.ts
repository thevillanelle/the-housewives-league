import { HOUSEWIVES, TIER_COLORS, TIER_LABELS, type Housewife } from '../data/housewives';
import { FRANCHISES } from '../data/franchises';
import { SCHEDULE, easternToday } from '../data/schedule';
import { getCurrentUser, openAuthModal } from '../auth';
import { getCurrentSection, navigateTo } from '../nav';
import { activeFranchiseId } from '../state';
import { lockedPanel, reloadDraft, wireLockButtons } from './fantasy';
import { escapeHtml } from '../lib/html';
import { addFreeAgent, autoPick, draftPick, startDraft, type DraftState, type MyTeam } from '../lib/game';

const POLL_MS = 5000;

let team: MyTeam | null = null;
let draft: DraftState | null = null;
let roster: string[] = [];
let search = '';
let onAirOnly = false;
let busy = false;
let error = '';

/** Shows with an episode still to come. Their current cast can earn points soonest. */
const today = easternToday();
const ON_AIR = new Set(SCHEDULE.seasons
  .filter(s => s.episodes.some(e => e.airDate >= today)).map(s => s.franchise));
const isOnAir = (h: Housewife) => h.status === 'current' && ON_AIR.has(h.primaryFranchise);

const showOf = (h: Housewife) => FRANCHISES.find(f => f.id === h.primaryFranchise);
const nameOf = (slug: string) => HOUSEWIVES.find(h => h.id === slug)?.name ?? slug;
const teamName = (id: string | null) => escapeHtml(draft?.teams.find(t => t.id === id)?.name ?? '');

export function renderDraft(nextTeam: MyTeam | null, nextDraft: DraftState | null, nextRoster: string[]) {
  team = nextTeam;
  draft = nextDraft;
  roster = nextRoster;
  renderStatus();
  renderRoom();
  renderPool();
  paintRosterButtons();
}

function renderStatus() {
  const el = document.getElementById('draft-status');
  if (!el) return;
  el.textContent = !draft || draft.status === 'pending' ? 'Not started'
    : draft.status === 'drafting' ? `Pick ${draft.picks.length + 1} of ${draft.teams.length * draft.rosterSize}`
    : 'Finished';
}

/** Runs one change, then shows what the league looks like now, whether or not it worked. */
async function act(change: () => Promise<void>) {
  if (busy) return;
  busy = true;
  error = '';
  renderRoom();
  renderPool();
  try {
    await change();
  } catch (err) {
    error = err instanceof Error ? err.message : 'That did not go through. Try again.';
  }
  await reloadDraft().catch(err => console.error('Could not refresh the draft', err));
  busy = false;
  renderRoom();
  renderPool();
  paintRosterButtons();
}

// ── Draft room ───────────────────────────────────────────────────────────

function renderRoom() {
  const room = document.getElementById('draft-room');
  if (!room) return;
  if (!getCurrentUser() || !team || !draft) { room.innerHTML = ''; return; }

  const solo = draft.maxTeams === 1;
  const mine = draft.onTheClock === team.teamId;
  let title = '';
  let body = '';

  if (draft.status === 'pending') {
    const enough = draft.teams.length >= 2;
    title = 'The draft has not started';
    body = `
      <div class="dr-sub">${draft.teams.length} of ${draft.maxTeams} teams are in. Order is random, and it reverses every round.
        ${draft.isCommissioner
          ? enough ? 'Nobody can join once you start.' : 'Share your invite code. You need at least 2 teams.'
          : 'The person who made the league starts it.'}</div>
      <div class="dr-order">${draft.teams.map(t => `<span class="dr-team">${escapeHtml(t.name)}</span>`).join('')}</div>
      ${draft.isCommissioner
        ? `<button class="vote-submit-btn dr-btn" id="draft-start" ${enough && !busy ? '' : 'disabled'}>Start the Draft</button>` : ''}`;
  } else if (draft.status === 'drafting') {
    const number = draft.picks.length + 1;
    title = mine ? 'You are on the clock' : `${teamName(draft.onTheClock)} is on the clock`;
    body = `
      <div class="dr-sub">Pick ${number} of ${draft.teams.length * draft.rosterSize}, round ${Math.ceil(number / draft.teams.length)} of ${draft.rosterSize}.</div>
      ${solo ? '' : `<div class="dr-order">${draft.teams.map(t =>
        `<span class="dr-team ${t.id === draft!.onTheClock ? 'up' : ''}">${escapeHtml(t.name)}</span>`).join('')}</div>`}
      ${draft.picks.length ? `<div class="dr-picks">${draft.picks.slice(-4).reverse().map(p =>
        `<div>${p.number}. <b>${nameOf(p.slug)}</b>${solo ? '' : ` to ${teamName(p.teamId)}`}${p.auto ? ' (picked for them)' : ''}</div>`).join('')}</div>` : ''}
      ${draft.isCommissioner && !mine
        ? `<button class="vote-submit-btn dr-btn" id="draft-auto" ${busy ? 'disabled' : ''}>They're Away, Pick for Them</button>` : ''}`;
  } else {
    title = 'The draft is finished';
    body = `<div class="dr-sub">${roster.length < draft.rosterSize
      ? 'You have room. Add anyone who is not on a team.'
      : 'Your roster is full. Drop someone to add someone new.'}</div>`;
  }

  room.innerHTML = `
    <div class="draft-room">
      <div class="dr-title ${mine ? 'mine' : ''}">${title}</div>
      ${body}
      ${error ? `<div class="vote-msg err" role="status">${escapeHtml(error)}</div>` : ''}
    </div>`;

  const leagueId = team.leagueId;
  document.getElementById('draft-start')?.addEventListener('click', () => act(() => startDraft(leagueId)));
  const pickNumber = draft.picks.length + 1;
  document.getElementById('draft-auto')?.addEventListener('click', () => act(() => autoPick(leagueId, pickNumber)));
}

// ── Player pool ──────────────────────────────────────────────────────────

function buttonFor(h: Housewife): string {
  const owner = draft!.owners[h.id];
  if (owner) return `<span class="dp-owned">${teamName(owner)}</span>`;
  const drafting = draft!.status === 'drafting';
  const canTake = !busy && (drafting ? draft!.onTheClock === team!.teamId
    : draft!.status === 'active' && roster.length < draft!.rosterSize);
  return `<button class="dp-draft-btn ${canTake ? '' : 'disabled'}" data-id="${h.id}" ${canTake ? '' : 'disabled'}>
    ${draft!.status === 'active' ? 'Add' : 'Draft'}</button>`;
}

function renderPool() {
  const pool = document.getElementById('draft-pool');
  if (!pool) return;
  if (!getCurrentUser()) { pool.innerHTML = lockedPanel('draft players'); wireLockButtons(pool); return; }
  if (!team || !draft) { pool.innerHTML = '<div class="elog-empty-sub">Set up your league to see the draft pool.</div>'; return; }

  const words = search.toLowerCase();
  const list = HOUSEWIVES
    .filter(h => !roster.includes(h.id))
    .filter(h => !onAirOnly || isOnAir(h))
    .filter(h => !words || `${h.name} ${showOf(h)?.abbr ?? ''} ${showOf(h)?.name ?? ''}`.toLowerCase().includes(words))
    .sort((a, b) => b.fantasyValue - a.fantasyValue);

  const scrolled = pool.scrollTop;
  pool.innerHTML = list.map(h => {
    const color = showOf(h)?.color ?? '#7a5c68';
    const initials = h.name.split(' ').map(p => p[0]).join('').slice(0, 2).toUpperCase();
    return `
      <div class="dp-row" data-id="${h.id}" ${draft!.owners[h.id] ? 'style="opacity:.5"' : ''}>
        <div class="dp-avatar" style="border-color:${color}">${initials}</div>
        <div class="dp-info">
          <div class="dp-name">${h.name}</div>
          <div class="dp-meta"><span style="color:${color}">${showOf(h)?.abbr ?? h.primaryFranchise.toUpperCase()}</span><span style="color:${TIER_COLORS[h.tier]};margin-left:6px">${TIER_LABELS[h.tier]}</span>${isOnAir(h) ? '<span style="color:#5c9e6e;margin-left:6px">On air</span>' : ''}</div>
        </div>
        <div class="dp-value">${h.fantasyValue.toLocaleString()}</div>
        ${buttonFor(h)}
      </div>`;
  }).join('') || '<div class="elog-empty-sub" style="padding:24px">Nobody matches that.</div>';
  pool.scrollTop = scrolled;

  pool.querySelectorAll<HTMLElement>('.dp-draft-btn:not(.disabled)').forEach(btn => {
    btn.addEventListener('click', () => take(btn.dataset.id!));
  });
}

function take(slug: string) {
  const { leagueId, teamId } = team!;
  return act(() => draft!.status === 'drafting' ? draftPick(leagueId, slug) : addFreeAgent(teamId, slug));
}

// ── Roster buttons on the Players page and profiles ──────────────────────

interface RosterButton { label: string; onClick?: () => void }

function rosterButton(slug: string): RosterButton {
  if (!getCurrentUser()) return { label: 'Sign In to Draft', onClick: openAuthModal };
  if (!team || !draft) return { label: 'Set Up a League', onClick: () => navigateTo('fantasy') };
  const owner = draft.owners[slug];
  if (owner === team.teamId) return { label: '✓ On Your Roster' };
  if (owner) return { label: `On ${draft.teams.find(t => t.id === owner)?.name ?? 'Another Team'}` };
  if (busy) return { label: 'Saving…' };
  if (draft.status === 'pending') return { label: 'Draft Not Started', onClick: () => navigateTo('fantasy') };
  if (draft.status === 'drafting') {
    return draft.onTheClock === team.teamId ? { label: '+ Draft Her', onClick: () => take(slug) } : { label: 'Not Your Turn Yet' };
  }
  return roster.length < draft.rosterSize ? { label: '+ Add to Roster', onClick: () => take(slug) } : { label: 'Your Roster Is Full' };
}

/** Sets every roster button inside `root` to what this manager can do with that woman right now. */
export function paintRosterButtons(root: ParentNode = document) {
  root.querySelectorAll<HTMLButtonElement>('[data-roster-slug]').forEach(btn => {
    const { label, onClick } = rosterButton(btn.dataset.rosterSlug!);
    btn.textContent = label;
    btn.disabled = !onClick;
    btn.onclick = onClick ? e => { e.stopPropagation(); onClick(); } : null;
  });
}

export function initDraft() {
  document.getElementById('sb-draft')?.addEventListener('click', () => {
    search = FRANCHISES.find(f => f.id === activeFranchiseId)?.abbr ?? '';
    (document.getElementById('dp-search') as HTMLInputElement).value = search;
    renderPool();
  });
  document.getElementById('dp-search')?.addEventListener('input', e => {
    search = (e.target as HTMLInputElement).value.trim();
    renderPool();
  });
  document.getElementById('dp-on-now')?.addEventListener('change', e => {
    onAirOnly = (e.target as HTMLInputElement).checked;
    renderPool();
  });

  // Other managers' picks show up on their own while the draft is on screen.
  window.setInterval(() => {
    const live = draft && draft.maxTeams > 1 && (draft.status === 'pending' || draft.status === 'drafting');
    if (!live || busy || document.hidden || getCurrentSection() !== 'fantasy') return;
    reloadDraft().catch(err => console.error('Could not refresh the draft', err));
  }, POLL_MS);
}
