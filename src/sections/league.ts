import { getCurrentUser } from '../auth';
import { lockedPanel, selectLeague, wireLockButtons } from './fantasy';
import { escapeHtml } from '../lib/html';
import {
  createLeague, joinLeague, leaveLeague, removeTeam, renameLeague, renameTeam,
  type DraftState, type MyTeam, type StandingsRow,
} from '../lib/game';

export interface LeagueView {
  leagues: MyTeam[];
  current: MyTeam | null;
  draft: DraftState | null;
  standings: StandingsRow[];
  loading: boolean;
  loadError: string;
  reload: () => Promise<void>;
}

type Form = 'create' | 'join' | 'rename-team' | 'rename-league' | 'leave';

let view: LeagueView;
let form: Form | null = null;
let addingAnother = false;
let size = 4;
let busy = false;
let error = '';

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;

function show(next: Form | null) {
  form = next;
  error = '';
  render();
}

/** Runs one change, reloads the league, and keeps the form open with the reason if it failed. */
async function act(change: () => Promise<void>) {
  if (busy) return;
  busy = true;
  error = '';
  render();
  try {
    await change();
    form = null;
    addingAnother = false;
    await view.reload();
  } catch (err) {
    error = err instanceof Error ? err.message : 'That did not go through. Try again.';
  } finally {
    busy = false;
    render();
  }
}

export function renderLeaguePanel(next: LeagueView) {
  if (view && next.current?.leagueId !== view.current?.leagueId) { form = null; error = ''; }
  view = next;
  // Don't wipe out what someone is typing when another manager's pick arrives.
  if (byId('league-panel')?.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement) return;
  render();
}

const errorLine = () => error ? `<div class="vote-msg err" role="status">${escapeHtml(error)}</div>` : '';

function render() {
  const panel = byId('league-panel');
  if (!panel) return;
  if (!getCurrentUser()) { panel.innerHTML = lockedPanel('create or join a league'); wireLockButtons(panel); return; }
  if (view.loading && !view.current) { panel.innerHTML = '<div class="elog-empty-sub">Loading your league…</div>'; return; }
  if (view.loadError) {
    panel.innerHTML = `<div class="league-setup"><div class="ls-prompt">${view.loadError}</div>
      <div class="ls-btns"><button class="ls-btn" id="league-retry">Try Again</button></div></div>`;
    byId('league-retry')?.addEventListener('click', view.reload);
    return;
  }
  if (view.current && !addingAnother) renderLeague(panel, view.current);
  else renderSetup(panel);
}

// ── Your league ──────────────────────────────────────────────────────────

function renderLeague(panel: HTMLElement, league: MyTeam) {
  const solo = league.maxTeams === 1;
  const canRemove = league.isCommissioner && view.draft?.status === 'pending';

  const switcher = view.leagues.length > 1 ? `
    <select class="vote-select" id="league-switch" aria-label="Switch league" style="margin-bottom:12px">
      ${view.leagues.map(l => `<option value="${l.leagueId}" ${l.leagueId === league.leagueId ? 'selected' : ''}>
        ${escapeHtml(l.leagueName)} (${escapeHtml(l.teamName)})</option>`).join('')}
    </select>` : '';

  const rows = view.standings.map((row, i) => `
    <div class="league-item">
      <div class="li-rank">${i + 1}</div>
      <div class="li-name" ${row.teamId === league.teamId ? 'style="font-style:italic"' : ''}>${escapeHtml(row.name)}</div>
      <div class="li-pts">${row.points} pts</div>
      ${canRemove && row.teamId !== league.teamId
        ? `<button class="rs-remove" data-remove="${row.teamId}" aria-label="Remove ${escapeHtml(row.name)}" ${busy ? 'disabled' : ''}>✕</button>` : ''}
    </div>`).join('');

  panel.innerHTML = `
    <div class="league-active">
      ${switcher}
      <div class="la-eyebrow">Your League</div>
      <div class="la-name">${escapeHtml(league.leagueName)}</div>
      ${solo ? '' : `<div class="la-code">Invite code: <strong>${league.leagueSlug}</strong> (max ${league.maxTeams} teams)</div>`}
      <div class="la-standings-label">Standings</div>
      ${rows}
      ${form ? renderForm(league) : `
        ${errorLine()}
        <div class="la-actions">
          <button data-form="rename-team">Rename Team</button>
          ${league.isCommissioner ? '<button data-form="rename-league">Rename League</button>' : ''}
          <button data-form="leave">Leave League</button>
          <button id="league-add">+ Another League</button>
        </div>`}
    </div>`;

  byId<HTMLSelectElement>('league-switch')?.addEventListener('change', e =>
    selectLeague((e.target as HTMLSelectElement).value));
  byId('league-add')?.addEventListener('click', () => { addingAnother = true; show(null); });
  panel.querySelectorAll<HTMLElement>('[data-form]').forEach(btn =>
    btn.addEventListener('click', () => show(btn.dataset.form as Form)));
  panel.querySelectorAll<HTMLElement>('[data-remove]').forEach(btn =>
    btn.addEventListener('click', () => act(() => removeTeam(btn.dataset.remove!))));
  byId('league-cancel')?.addEventListener('click', () => show(null));
  byId('league-confirm')?.addEventListener('click', () => {
    const name = byId<HTMLInputElement>('league-rename')?.value ?? '';
    act(() => form === 'rename-team' ? renameTeam(league.teamId, name)
      : form === 'rename-league' ? renameLeague(league.leagueId, name)
      : leaveLeague(league.leagueId));
  });
}

function renderForm(league: MyTeam): string {
  const last = view.standings.length <= 1;
  const leaving = form === 'leave';
  return `
    <div class="la-form">
      ${leaving
        ? `<div class="dr-sub">${last
            ? 'You are the only one here, so this deletes the league and its scores for good.'
            : `Your team and its points are deleted for good, and your women go back to the pool.${
                league.isCommissioner ? ' The league passes to whoever joined first.' : ''}`}</div>`
        : `<input class="ls-input" id="league-rename" type="text" maxlength="40" aria-label="New name"
             value="${escapeHtml(form === 'rename-team' ? league.teamName : league.leagueName)}">`}
      <button class="ls-submit-btn" id="league-confirm" ${busy ? 'disabled' : ''}>
        ${busy ? 'Please wait…' : leaving ? (last ? 'Delete League' : 'Leave League') : 'Save Name'}</button>
      <div class="la-actions"><button id="league-cancel">Cancel</button></div>
      ${errorLine()}
    </div>`;
}

// ── Starting one ─────────────────────────────────────────────────────────

function renderSetup(panel: HTMLElement) {
  const joining = form === 'join';
  panel.innerHTML = `
    <div class="league-setup">
      <div class="ls-prompt">Ready to compete?</div>
      <div class="ls-btns">
        <button class="ls-btn" id="ls-create">Create League</button>
        <button class="ls-btn ls-btn-sec" id="ls-join">Join League</button>
        <button class="ls-btn ls-btn-sec" id="ls-solo" ${busy ? 'disabled' : ''}>Solo Mode</button>
      </div>
      ${form ? `
        <div style="margin-top:16px">
          <input class="ls-input" id="ls-name-input" type="text" maxlength="60" ${joining ? 'autocapitalize="none" autocorrect="off"' : ''}
            placeholder="${joining ? 'League invite code…' : 'League name…'}" aria-label="${joining ? 'Invite code' : 'League name'}">
          <input class="ls-input" id="ls-team-input" type="text" maxlength="40" placeholder="Your team name…" aria-label="Your team name" style="margin-top:8px">
          ${joining ? '' : `
            <div class="ls-size-row">
              <span style="font-size:10px;color:var(--muted)">Size:</span>
              ${[2, 4, 6, 8, 10].map(n => `<button class="ls-size-btn ${n === size ? 'active' : ''}" data-size="${n}">${n}</button>`).join('')}
            </div>`}
          <button class="ls-submit-btn" id="ls-submit" ${busy ? 'disabled' : ''}>${busy ? 'Please wait…' : joining ? 'Join League' : 'Launch League'}</button>
        </div>` : ''}
      ${errorLine()}
      ${view.current ? '<div class="la-actions"><button id="ls-back">Back to My League</button></div>' : ''}
    </div>`;

  byId('ls-create')?.addEventListener('click', () => show('create'));
  byId('ls-join')?.addEventListener('click', () => show('join'));
  byId('ls-back')?.addEventListener('click', () => { addingAnother = false; show(null); });
  byId('ls-solo')?.addEventListener('click', () =>
    act(async () => selectLeague(await createLeague('Solo Fantasy Mode', 'You', 1), false)));
  panel.querySelectorAll<HTMLElement>('.ls-size-btn').forEach(btn => btn.addEventListener('click', () => {
    size = Number(btn.dataset.size);
    panel.querySelectorAll('.ls-size-btn').forEach(b => b.classList.toggle('active', b === btn));
  }));
  byId('ls-submit')?.addEventListener('click', () => {
    const name = byId<HTMLInputElement>('ls-name-input')!.value;
    const teamName = byId<HTMLInputElement>('ls-team-input')!.value.trim() || 'My Team';
    act(async () => selectLeague(joining ? await joinLeague(name, teamName) : await createLeague(name, teamName, size), false));
  });
}
