import { FRANCHISES } from '../data/franchises';
import { SCHEDULE, easternToday, latestFinishedAirDate } from '../data/schedule';

type Badge = 'premiere' | 'episode' | 'reunion' | 'special';

interface CalEvent {
  date: string;
  badge: Badge;
  title: string;
  franchise: string;
  note?: string;
}

const RECENT_SHOWN = 4;
const TYPE_LABEL: Record<Badge, string> = {
  premiere: 'Premiere', episode: 'Episode', reunion: 'Reunion', special: 'Special',
};

function buildEvents(): CalEvent[] {
  const episodes = SCHEDULE.seasons.flatMap(s => {
    const franchise = FRANCHISES.find(f => f.id === s.franchise);
    return s.episodes.map((e): CalEvent => {
      const badge: Badge = e.type ?? (e.number === 1 ? 'premiere' : 'episode');
      const name = `${franchise?.abbr ?? s.franchise.toUpperCase()} Season ${s.season}`;
      return {
        date: e.airDate,
        badge,
        title: badge === 'premiere' ? `${name} Premiere` : `${name} — ${e.title ?? `Episode ${e.number}`}`,
        franchise: franchise?.name ?? s.franchise,
        note: s.timeET ? `${s.weekday} ${s.timeET} ET on Bravo` : `${s.weekday} on Bravo, time to be announced`,
      };
    });
  });

  const league = SCHEDULE.leagueEvents.map((e): CalEvent => ({
    date: e.date, badge: 'special', title: e.title, franchise: 'The Housewives League', note: e.note,
  }));

  return [...episodes, ...league].sort((a, b) => a.date.localeCompare(b.date));
}

export function initCalendar() {
  const activeCount = FRANCHISES.filter(f => f.status === 'active').length;
  const el = document.getElementById('cal-active-count');
  if (el) el.textContent = String(activeCount);

  const eventsEl = document.getElementById('cal-events');
  if (!eventsEl) return;

  const finished = latestFinishedAirDate();
  const today = easternToday();
  const events = buildEvents();
  const past = events.filter(e => e.date <= finished).slice(-RECENT_SHOWN);
  const upcoming = events.filter(e => e.date > finished);

  eventsEl.innerHTML = [...past, ...upcoming].map(ev => {
    const isPast = ev.date <= finished;
    const [year, month, day] = ev.date.split('-').map(Number);
    const monthName = new Date(Date.UTC(year, month - 1, day))
      .toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' }).toUpperCase();
    const when = isPast ? ' · Past' : ev.date === today ? ' · Tonight' : '';
    const label = TYPE_LABEL[ev.badge];
    return `
      <div class="cal-event${isPast ? ' cal-past' : ''}">
        <div class="ce-date">
          <div class="ce-month">${monthName}</div>
          <div class="ce-day">${day}</div>
        </div>
        <div class="ce-body">
          <div class="ce-type">${label}${when}</div>
          <div class="ce-title">
            ${ev.title}
            <span class="ce-badge ${ev.badge}">${label}</span>
          </div>
          <div class="ce-franchise">${ev.franchise}${ev.note ? ` · <em style="color:var(--muted);font-style:italic">${ev.note}</em>` : ''}</div>
        </div>
      </div>`;
  }).join('');
}
