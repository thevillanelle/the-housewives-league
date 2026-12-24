import { HOUSEWIVES, type Housewife } from '../data/housewives';
import { FRANCHISES } from '../data/franchises';
import { getCurrentUser } from '../auth';
import { getMyRosterSlugs, lockedPanel, wireLockButtons } from './fantasy';
import { escapeHtml } from '../lib/html';
import {
  castVotes, fetchMyVotes, fetchOpenEpisodes, fetchScoringRules,
  type OpenEpisode, type VoteCategory, type VotePicks,
} from '../lib/game';

const MAX_IN_MOMENT = 4;

const CATEGORIES: { key: VoteCategory; rule: string; label: string; desc: string }[] = [
  { key: 'mvp', rule: 'mvp_1st', label: 'Episode MVP', desc: 'Who ran this episode?' },
  { key: 'best_confessional', rule: 'best_confessional', label: 'Best Confessional', desc: 'Most iconic talking-head moment' },
  { key: 'best_read', rule: 'best_read', label: 'Best Read', desc: 'Who delivered the best read?' },
  { key: 'best_moment', rule: 'best_moment', label: 'Best Moment', desc: 'The scene everyone will remember. Add everyone who made it.' },
  { key: 'drama_impact', rule: 'drama_impact', label: 'Drama Impact', desc: 'Biggest story driver this episode' },
  { key: 'best_confrontation_winner', rule: 'best_confrontation_winner', label: 'Confrontation Win', desc: 'Who won the confrontation?' },
  { key: 'best_confrontation_loser', rule: 'best_confrontation_loser', label: 'Confrontation Loss', desc: 'And who did she beat?' },
];

let episodes: OpenEpisode[] = [];
let rules = new Map<string, number>();
let saved = new Map<number, VotePicks>();
let drafts = new Map<number, VotePicks>(); // what the dropdowns show, by episode
let selectedId: number | null = null;
let status: 'loading' | 'ready' | 'failed' = 'loading';
let submitting = false;
let message: { ok: boolean; text: string } | null = null;

export async function loadVoting() {
  status = 'loading';
  message = null;
  renderVoting();
  try {
    [episodes, rules] = await Promise.all([fetchOpenEpisodes(), fetchScoringRules()]);
    saved = await fetchMyVotes(episodes.map(e => e.id));
    drafts = new Map(episodes.map(e => [e.id, { ...saved.get(e.id) }]));
    if (!episodes.some(e => e.id === selectedId)) selectedId = episodes[0]?.id ?? null;
    status = 'ready';
  } catch (err) {
    console.error('Could not load voting', err);
    status = 'failed';
  }
  renderPointValues();
  renderVoting();
}

function points(rule: string): string {
  const value = rules.get(rule) ?? 0;
  return `${value} pt${value === 1 ? '' : 's'}`;
}

/** Keeps the Scoring Reference on the page in step with the database. */
function renderPointValues() {
  document.querySelectorAll<HTMLElement>('[data-rule]').forEach(el => {
    if (rules.has(el.dataset.rule!)) el.textContent = points(el.dataset.rule!);
  });
}

function castOf(franchiseSlug: string): Housewife[] {
  return HOUSEWIVES
    .filter(h => h.primaryFranchise === franchiseSlug && (h.status === 'current' || h.status === 'friend_of'))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** One dropdown per category. Best Moment gets another each time one is filled. */
function slotsFor(key: VoteCategory, picks: VotePicks): string[] {
  const chosen = picks[key] ?? [];
  if (key !== 'best_moment') return [chosen[0] ?? ''];
  return chosen.length < MAX_IN_MOMENT ? [...chosen, ''] : chosen;
}

const sameWomen = (a: string[] = [], b: string[] = []) => a.length === b.length && a.every(slug => b.includes(slug));

function closingTime(date: Date): string {
  return date.toLocaleString('en-US', {
    weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', timeZone: 'America/New_York',
  }) + ' ET';
}

export function renderVoting() {
  const panel = document.getElementById('vote-panel');
  if (!panel) return;

  if (!getCurrentUser()) { panel.innerHTML = lockedPanel('vote'); wireLockButtons(panel); return; }

  const header = (sub: string) => `
    <div class="vote-header">
      <div class="vote-eyebrow">Community Voting</div>
      <div class="vote-title">Episode Voting</div>
      <div class="vote-sub">${sub}</div>
    </div>`;

  if (status === 'loading') { panel.innerHTML = header('Loading…'); return; }
  if (status === 'failed') {
    panel.innerHTML = header('Voting could not load.') +
      '<div style="padding:16px 18px"><button class="vote-submit-btn" id="vote-retry">Try Again</button></div>';
    document.getElementById('vote-retry')?.addEventListener('click', loadVoting);
    return;
  }

  const episode = episodes.find(e => e.id === selectedId);
  if (!episode) {
    panel.innerHTML = header('Nothing to vote on right now. Voting opens at 9 PM ET on the night an episode airs, and stays open for a week.');
    return;
  }

  const roster = getMyRosterSlugs();
  const cast = castOf(episode.franchiseSlug);
  const picks = drafts.get(episode.id) ?? {};
  const options = '<option value="">No pick</option>' + cast
    .map(h => `<option value="${h.id}">${h.name}${roster.includes(h.id) ? ' ★' : ''}</option>`).join('');

  panel.innerHTML = `
    ${header('Vote for anyone in the cast. ★ is on your roster. When voting closes, the winners get the points.')}
    <div class="vote-episodes">
      ${episodes.map(e => {
        const f = FRANCHISES.find(x => x.id === e.franchiseSlug);
        return `<button class="ve-btn ${e.id === episode.id ? 'active' : ''}" data-id="${e.id}" style="--fc:${f?.color ?? '#7a5c68'}">
          ${f?.abbr ?? e.franchiseSlug.toUpperCase()} S${e.seasonNumber} E${e.episodeNumber}</button>`;
      }).join('')}
    </div>
    <div class="vote-cat">
      <div class="vc-label">${escapeHtml(episode.title ?? `Episode ${episode.episodeNumber}`)}</div>
      <div class="vc-desc" style="margin:4px 0 0">Voting closes ${closingTime(episode.closesAt)}. You can change your picks until then.</div>
    </div>
    <div class="vote-cats">
      ${CATEGORIES.map(c => `
        <div class="vote-cat">
          <div class="vc-top">
            <span class="vc-label">${c.label}</span>
            <span class="vc-pts">${points(c.rule)}</span>
          </div>
          <div class="vc-desc">${c.desc}</div>
          ${slotsFor(c.key, picks).map((_, i) =>
            `<select class="vote-select" data-cat="${c.key}" data-slot="${i}" aria-label="${c.label}${i ? `, woman ${i + 1}` : ''}">${options}</select>`).join('')}
        </div>`).join('')}
    </div>
    <div style="padding:16px 18px;border-top:1px solid var(--border)">
      <button class="vote-submit-btn" id="vote-submit" ${submitting ? 'disabled' : ''}>
        ${submitting ? 'Saving…' : saved.has(episode.id) ? 'Update Votes' : 'Submit Votes'}
      </button>
      ${message ? `<div class="vote-msg ${message.ok ? 'ok' : 'err'}" role="status">${escapeHtml(message.text)}</div>` : ''}
    </div>`;

  panel.querySelectorAll<HTMLElement>('.ve-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      selectedId = Number(btn.dataset.id);
      message = null;
      renderVoting();
    });
  });

  panel.querySelectorAll<HTMLSelectElement>('.vote-select').forEach(sel => {
    const key = sel.dataset.cat as VoteCategory;
    const slot = Number(sel.dataset.slot);
    sel.value = picks[key]?.[slot] ?? '';
    sel.addEventListener('change', () => {
      const chosen = [...(drafts.get(episode.id)?.[key] ?? [])];
      chosen[slot] = sel.value;
      drafts.set(episode.id, { ...drafts.get(episode.id), [key]: [...new Set(chosen.filter(Boolean))] });
      if (key === 'best_moment') renderVoting(); // shows or hides the next dropdown
    });
  });

  document.getElementById('vote-submit')?.addEventListener('click', () => submit(episode.id));
}

async function submit(episodeId: number) {
  const draft = drafts.get(episodeId) ?? {};
  const before = saved.get(episodeId) ?? {};
  const changes: VotePicks = {};
  for (const { key } of CATEGORIES) {
    if (!sameWomen(draft[key], before[key])) changes[key] = draft[key] ?? [];
  }
  if (Object.keys(changes).length === 0) {
    message = { ok: false, text: 'Pick at least one winner, or change a pick, first.' };
    renderVoting();
    return;
  }

  submitting = true;
  message = null;
  renderVoting();
  try {
    await castVotes(episodeId, changes);
    if (CATEGORIES.some(({ key }) => draft[key]?.length)) saved.set(episodeId, { ...draft });
    else saved.delete(episodeId);
    message = { ok: true, text: 'Your votes are in.' };
  } catch (err) {
    message = { ok: false, text: err instanceof Error ? err.message : 'Your votes did not save. Try again.' };
  } finally {
    submitting = false;
    renderVoting();
  }
}
