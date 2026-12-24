import raw from './schedule.json';

// schedule.json is the one place Bravo dates live. The calendar reads it directly,
// and `npm run schedule:sql` turns it into the SQL that keeps `episodes` in step.

export interface ScheduledEpisode {
  number: number;
  title: string | null; // null until Bravo announces one
  airDate: string;      // YYYY-MM-DD, US Eastern
  type?: 'reunion';
}

export interface ScheduledSeason {
  franchise: string;
  season: number;
  weekday: string;
  timeET: string | null; // null until Bravo announces one
  episodeSource: string;
  episodes: ScheduledEpisode[];
}

export interface LeagueEvent {
  date: string;
  title: string;
  note?: string;
}

export const SCHEDULE = raw as {
  checkedOn: string;
  source: string;
  seasons: ScheduledSeason[];
  leagueEvents: LeagueEvent[];
};

const EASTERN_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});

/** Today's date in US Eastern time, as YYYY-MM-DD. */
export function easternToday(now = new Date()): string {
  return EASTERN_DATE.format(now);
}

/**
 * The newest air date whose episode is over. Episodes start at 8 PM Eastern, so
 * tonight's episode counts from 9 PM Eastern.
 */
export function latestFinishedAirDate(now = new Date()): string {
  return easternToday(new Date(now.getTime() - 21 * 60 * 60 * 1000));
}
