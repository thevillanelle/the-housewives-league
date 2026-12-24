import test from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './db.mjs';

const { rows, as } = await createDb({ users: 4 });
const newLeague = async (who, size) =>
  (await as(who, "SELECT create_league('Reunion Couch', $1, $2) AS id", [`Team ${who}`, size]))[0].id;
const join = async (who, league) => as(who, 'SELECT join_league((SELECT slug FROM leagues WHERE id = $1), $2)', [league, `Team ${who}`]);
const state = async (who, league) => (await as(who, 'SELECT draft_state($1) AS s', [league]))[0].s;
const pick = (who, league, slug) => as(who, 'SELECT draft_pick($1, $2)', [league, slug]);
const auto = (who, league, n) => as(who, 'SELECT auto_pick($1, $2)', [league, n]);
const pool = (await rows('SELECT slug FROM housewives ORDER BY id')).map(r => r.slug);

const league = await newLeague(1, 3);
const byUser = {}; // user number -> team id
const userOf = teamId => Number(Object.keys(byUser).find(u => byUser[u] === teamId));

test('a league fills up, then closes when the draft starts', async () => {
  await assert.rejects(as(1, 'SELECT start_draft($1)', [league]), /at least 2 teams/);
  await join(2, league);
  await assert.rejects(join(2, league), /already in that league/);
  await join(3, league);
  await assert.rejects(join(4, league), /already full/);
  await assert.rejects(as(2, 'SELECT start_draft($1)', [league]), /Only the person who made/);
  await as(1, 'SELECT start_draft($1)', [league]);
  await assert.rejects(as(1, 'SELECT start_draft($1)', [league]), /already started/);
  for (const t of (await state(1, league)).teams) byUser[Number(t.name.slice(-1))] = t.id;
  assert.equal(await state(4, league), null, 'outsiders see nothing');
});

test('turns snake, and nobody picks out of turn or takes a taken woman', async () => {
  const order = [];
  for (let i = 0; i < 6; i++) {
    const { onTheClock, teams } = await state(1, league);
    const who = userOf(onTheClock);
    order.push(teams.findIndex(t => t.id === onTheClock) + 1);
    const waiting = [1, 2, 3].find(u => u !== who);
    await assert.rejects(pick(waiting, league, pool[50]), /not your turn/);
    if (i > 0) await assert.rejects(pick(who, league, pool[0]), /already been drafted/);
    await pick(who, league, pool[i]);
  }
  assert.deepEqual(order, [1, 2, 3, 3, 2, 1]);
});

test('no roster changes or trades while drafting', async () => {
  const s = await state(1, league);
  const mine = Object.keys(s.owners).find(slug => s.owners[slug] === byUser[1]);
  await assert.rejects(as(1, 'SELECT drop_housewife($1, $2)', [byUser[1], mine]), /once the draft is finished/);
  await assert.rejects(as(1, 'SELECT add_free_agent($1, $2)', [byUser[1], pool[60]]), /once the draft is finished/);
});

test('the league maker can pick for someone away, once per pick, taking women who can score', async () => {
  await assert.rejects(auto(2, league, 7), /Only the person who made/);
  await auto(1, league, 7);
  await assert.rejects(auto(1, league, 7), /already been made/);
  const last = (await state(1, league)).picks.at(-1);
  assert.equal(last.auto, true);
  const [{ is_current }] = await rows('SELECT is_current FROM housewives WHERE slug = $1', [last.slug]);
  assert.equal(is_current, true);
});

test('the draft ends with full rosters and one owner each', async () => {
  for (let n = 8; n <= 30; n++) await auto(1, league, n);
  const s = await state(1, league);
  assert.equal(s.status, 'active');
  assert.equal(s.onTheClock, null);
  assert.equal(Object.keys(s.owners).length, 30);
  for (const id of Object.values(byUser)) assert.equal(Object.values(s.owners).filter(t => t === id).length, 10);
  await assert.rejects(auto(1, league, 31), /while the draft is running/);
});

test('after the draft: drop, add, and the limit of 10', async () => {
  const s = await state(1, league);
  const mine = Object.keys(s.owners).find(slug => s.owners[slug] === byUser[1]);
  const theirs = Object.keys(s.owners).find(slug => s.owners[slug] === byUser[2]);
  const free = pool.find(slug => !s.owners[slug]);
  await assert.rejects(as(1, 'SELECT add_free_agent($1, $2)', [byUser[1], free]), /roster is full/);
  await assert.rejects(as(1, 'SELECT drop_housewife($1, $2)', [byUser[2], theirs]), /not your team/);
  await as(1, 'SELECT drop_housewife($1, $2)', [byUser[1], mine]);
  await assert.rejects(as(1, 'SELECT add_free_agent($1, $2)', [byUser[1], theirs]), /already belongs/);
  await as(1, 'SELECT add_free_agent($1, $2)', [byUser[1], free]);
});

test('trades swap real women, and stale offers close', async () => {
  const owned = async u => { const s = await state(1, league); return Object.keys(s.owners).filter(x => s.owners[x] === byUser[u]); };
  const [a1, a2] = await owned(1);
  const [b1] = await owned(2);
  const offer = (who, from, to, give, get) =>
    as(who, 'SELECT propose_trade($1, $2, $3, $4)', [byUser[from], byUser[to], give, get]);
  await assert.rejects(offer(2, 2, 1, a1, a2), /not on your roster/);
  await assert.rejects(offer(2, 1, 2, a1, b1), /not your team/);
  await offer(1, 1, 2, a1, b1);
  await assert.rejects(offer(1, 1, 2, a1, b1), /already sent/);
  await offer(1, 1, 2, a2, b1); // a second offer for the same woman
  const offers = await rows('SELECT t.id FROM trade_offers t JOIN housewives h ON h.id = t.offered_housewife_id WHERE h.slug = $1', [a1]);
  await assert.rejects(as(1, 'SELECT accept_trade($1)', [offers[0].id]), /Only the receiving/);
  await as(2, 'SELECT accept_trade($1)', [offers[0].id]);
  assert.ok((await owned(1)).includes(b1));
  assert.ok((await owned(2)).includes(a1));
  assert.deepEqual((await rows('SELECT status, count(*)::int AS n FROM trade_offers GROUP BY 1 ORDER BY 1')),
    [{ status: 'accepted', n: 1 }, { status: 'rejected', n: 1 }]);
});

test('the browser cannot change leagues, teams, rosters, picks or trades directly', async () => {
  for (const sql of [
    "UPDATE leagues SET draft_status = 'pending'",
    'UPDATE fantasy_teams SET draft_position = 1',
    'DELETE FROM roster_slots',
    'DELETE FROM draft_picks',
    "UPDATE trade_offers SET status = 'accepted'",
    `SELECT record_pick('${league}', 1, false)`,
  ]) await assert.rejects(as(1, sql), /permission denied/, sql);
});

test('solo play starts drafting right away', async () => {
  const solo = await newLeague(4, 1);
  const s = await state(4, solo);
  assert.equal(s.status, 'drafting');
  await pick(4, solo, pool[0]);
  await pick(4, solo, pool[1]);
  assert.equal(Object.keys((await state(4, solo)).owners).length, 2);
});
