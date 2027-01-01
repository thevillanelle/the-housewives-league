import test from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './db.mjs';

const { rows, as } = await createDb({ users: 4 });
const create = async (who, name, size) => (await as(who, 'SELECT create_league($1, $2, $3) AS id', [name, `Team ${who}`, size]))[0].id;
const join = async (who, league) => as(who, 'SELECT join_league((SELECT slug FROM leagues WHERE id = $1), $2)', [league, `Team ${who}`]);
const mine = async who => (await as(who, 'SELECT * FROM my_leagues()'));
const teamOf = async (who, league) => (await mine(who)).find(l => l.league_id === league)?.team_id;

const couch = await create(1, 'Couch', 3);
await join(2, couch);
await join(3, couch);

test('a manager sees every league they are in, and only those', async () => {
  const other = await create(2, 'Work', 2);
  assert.deepEqual((await mine(2)).map(l => [l.league_name, l.is_commissioner]), [['Work', true], ['Couch', false]]);
  assert.deepEqual((await mine(4)), []);
  await as(2, 'SELECT leave_league($1)', [other]);
  assert.equal((await rows('SELECT * FROM leagues WHERE id = $1', [other])).length, 0, 'the last one out closes the league');
});

test('names belong to whoever owns them', async () => {
  await as(2, "SELECT rename_team($1, '  Snowflakes ')", [await teamOf(2, couch)]);
  assert.equal((await mine(2))[0].team_name, 'Snowflakes');
  await assert.rejects(as(1, "SELECT rename_team($1, 'Nope')", [await teamOf(2, couch)]), /not your team/);
  await assert.rejects(as(2, "SELECT rename_league($1, 'Nope')", [couch]), /Only the person who made/);
  await assert.rejects(as(1, "SELECT rename_league($1, ' ')", [couch]), /Enter a league name/);
  await as(1, "SELECT rename_league($1, 'Reunion Couch')", [couch]);
});

test('the league maker can remove someone before the draft, but not themselves', async () => {
  await assert.rejects(as(2, 'SELECT remove_team($1)', [await teamOf(3, couch)]), /Only the person who made/);
  await assert.rejects(as(1, 'SELECT remove_team($1)', [await teamOf(1, couch)]), /leave the league/);
  await as(1, 'SELECT remove_team($1)', [await teamOf(3, couch)]);
  assert.deepEqual(await mine(3), []);
  await join(3, couch);
});

test('nobody leaves mid-draft; afterwards the league passes on and her women are free', async () => {
  await as(1, 'SELECT start_draft($1)', [couch]);
  await assert.rejects(as(2, 'SELECT leave_league($1)', [couch]), /once the draft is finished/);
  await assert.rejects(as(4, 'SELECT leave_league($1)', [couch]), /not in that league/);
  for (let n = 1; n <= 30; n++) await as(1, 'SELECT auto_pick($1, $2)', [couch, n]);
  await assert.rejects(as(1, 'SELECT remove_team($1)', [await teamOf(3, couch)]), /before the draft/);
  await as(1, 'SELECT leave_league($1)', [couch]);
  assert.equal((await mine(2))[0].is_commissioner, true);
  assert.equal((await rows('SELECT * FROM roster_slots')).length, 20);
});
