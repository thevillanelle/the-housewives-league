import test from 'node:test';
import assert from 'node:assert/strict';
import { createDb, user } from './db.mjs';

const { rows, as } = await createDb();
const daysFromToday = n => `(now() AT TIME ZONE 'America/New_York')::date + (${n})`;

const cast = await rows(`
  SELECT h.id, h.slug FROM housewives h
  JOIN franchise_memberships m ON m.housewife_id = h.id
  JOIN franchises f ON f.id = m.franchise_id
  WHERE f.slug = 'rhoslc' ORDER BY h.id LIMIT 4`);
const [a, b, c, d] = cast;
const [open, future] = await rows(`
  SELECT e.id FROM episodes e JOIN seasons s ON s.id = e.season_id
  JOIN franchises f ON f.id = s.franchise_id WHERE f.slug = 'rhoslc' ORDER BY e.id DESC LIMIT 2`);

await rows(`UPDATE episodes SET air_date = CASE id
  WHEN ${open.id} THEN ${daysFromToday(-2)} WHEN ${future.id} THEN ${daysFromToday(3)}
  ELSE air_date - 1000 END`);

const vote = (who, episode, picks) =>
  as(who, 'SELECT cast_votes($1, $2)', [episode.id, JSON.stringify(
    Object.fromEntries(Object.entries(picks).map(([category, slugs]) => [category, [slugs].flat()])))]);
const newTeam = async (who, league) => (await as(who,
  'INSERT INTO fantasy_teams (league_id, user_id, name) VALUES ($1, $2, $3) RETURNING id', [league, user(who), `Team ${who}`]))[0].id;

const [{ id: league }] = await as(1,
  "INSERT INTO leagues (name, slug, commissioner_id) VALUES ('Test', 'test', $1) RETURNING id", [user(1)]);
const early = await newTeam(1, league);
const late = await newTeam(2, league);
const standings = async who =>
  Object.fromEntries((await as(who, 'SELECT name, points FROM league_standings($1)', [league])).map(r => [r.name, Number(r.points)]));

test('ownership starts when she joins the roster, whatever date the browser sends', async () => {
  await as(1, "INSERT INTO roster_slots (team_id, housewife_id, acquired_at) VALUES ($1, $2, '2020-01-01')", [early, a.id]);
  const [{ recent }] = await rows("SELECT acquired_at > now() - interval '1 minute' AS recent FROM roster_history");
  assert.equal(recent, true);
  // Team 1 really had her before the episode; team 2 picks her up after it aired.
  await rows("UPDATE roster_history SET acquired_at = now() - interval '30 days'");
  await as(2, 'INSERT INTO roster_slots (team_id, housewife_id) VALUES ($1, $2)', [late, a.id]);
});

test('only an aired episode inside its week is open', async () => {
  assert.deepEqual((await as(1, 'SELECT id FROM open_episodes()')).map(r => r.id), [open.id]);
  await assert.rejects(vote(1, future, { mvp: a.slug }), /opens at 9 PM/);
});

test('bad votes are refused', async () => {
  await assert.rejects(vote(null, open, { mvp: a.slug }), /permission denied/);
  await assert.rejects(vote(1, open, { mvp: 'vicki-gunvalson' }), /not on this show/);
  await assert.rejects(
    vote(1, open, { best_confrontation_winner: a.slug, best_confrontation_loser: a.slug }), /two different women/);
});

test('only Best Moment takes several women, up to 4', async () => {
  await assert.rejects(vote(1, open, { mvp: [a.slug, b.slug] }), /too many picks/);
  const five = (await rows('SELECT slug FROM housewives LIMIT 5')).map(h => h.slug);
  await assert.rejects(vote(1, open, { best_moment: five }), /too many picks/);
});

test('nobody can write votes, scores or point values directly', async () => {
  await vote(1, open, { mvp: a.slug });
  await assert.rejects(as(1, 'DELETE FROM votes'), /permission denied/);
  await assert.rejects(as(1,
    "INSERT INTO votes (episode_id, user_id, category, housewife_id) VALUES ($1, $2, 'best_read', $3)",
    [open.id, user(1), a.id]), /permission denied/);
  await assert.rejects(as(1,
    "INSERT INTO fantasy_scores (housewife_id, episode_id, category, points) VALUES ($1, $2, 'mvp_1st', 9999)",
    [a.id, open.id]), /permission denied/);
  await assert.rejects(as(1, 'UPDATE scoring_rules SET value = 99'), /permission denied/);
  assert.equal((await as(2, 'SELECT * FROM votes')).length, 0, "other people's votes stay private");
});

test('votes are counted once, when voting closes, with the rule book points', async () => {
  for (let i = 1; i <= 7; i++) await vote(i, open, { mvp: b.slug });
  for (let i = 1; i <= 7; i++) await vote(i, open, { mvp: a.slug }); // everyone changes their mind
  await vote(8, open, { mvp: b.slug });
  await vote(9, open, { mvp: c.slug });
  await vote(1, open, {
    best_confessional: a.slug, best_read: c.slug,
    best_confrontation_winner: a.slug, best_confrontation_loser: d.slug,
  });
  await vote(2, open, { best_confessional: b.slug });
  await vote(1, open, { best_moment: [a.slug, b.slug, c.slug] }); // a group scene
  await vote(2, open, { best_moment: [a.slug, b.slug] });
  await vote(3, open, { best_moment: b.slug });
  await vote(1, open, { best_read: [] });

  await as(1, 'SELECT score_closed_episodes()');
  assert.equal((await rows('SELECT * FROM fantasy_scores')).length, 0, 'nothing is awarded while voting is open');

  await rows(`UPDATE episodes SET air_date = air_date - 7 WHERE id = ${open.id}`);
  await assert.rejects(vote(1, open, { mvp: a.slug }), /has closed/);
  await as(1, 'SELECT score_closed_episodes()');
  await as(2, 'SELECT score_closed_episodes()');

  const awards = await rows(`SELECT h.slug, s.category, s.points FROM fantasy_scores s
    JOIN housewives h ON h.id = s.housewife_id`);
  assert.deepEqual(awards.map(r => `${r.slug} ${r.category} ${r.points}`).sort(), [
    `${a.slug} mvp_1st 10`,
    `${b.slug} mvp_2nd 5`, `${c.slug} mvp_2nd 5`,               // tied for second
    `${a.slug} best_confessional 5`, `${b.slug} best_confessional 5`, // tied for first
    `${a.slug} best_moment 5`, `${b.slug} best_moment 5`,       // both named by more than half
    `${a.slug} best_confrontation_winner 5`,
    `${d.slug} best_confrontation_loser 1`,
    `${a.slug} fan_momentum 3`,                                 // 7 of 9 votes
  ].sort());
});

test('points go to whoever owned her when it aired, and stay there', async () => {
  assert.deepEqual(await standings(1), { 'Team 1': 28, 'Team 2': 0 });
  await as(1, 'DELETE FROM roster_slots WHERE team_id = $1', [early]);
  assert.deepEqual(await standings(1), { 'Team 1': 28, 'Team 2': 0 });
  assert.deepEqual(await standings(5), {}, 'people outside the league see nothing');
});
