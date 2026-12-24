import test from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './db.mjs';
import { HOUSEWIVES, isOnCast } from '../src/data/housewives.ts';

const { rows } = await createDb();

// The site shows its own list and the game scores from the database, so they must agree.
test('the site and the database have the same women, values and current casts', async () => {
  const inDb = await rows(`
    SELECT h.slug, h.name, h.fantasy_value, h.is_current, f.slug AS franchise
    FROM housewives h JOIN franchise_memberships m ON m.housewife_id = h.id JOIN franchises f ON f.id = m.franchise_id
    ORDER BY h.slug`);
  const onSite = HOUSEWIVES.map(h => ({
    slug: h.slug, name: h.name, fantasy_value: h.fantasyValue, is_current: isOnCast(h), franchise: h.primaryFranchise,
  })).sort((a, b) => (a.slug < b.slug ? -1 : 1));
  assert.deepEqual(inDb.sort((a, b) => (a.slug < b.slug ? -1 : 1)), onSite);
});

test('the shows on air have the casts Bravo lists', () => {
  const cast = slug => HOUSEWIVES.filter(h => h.primaryFranchise === slug && isOnCast(h)).map(h => h.slug).sort();
  assert.deepEqual(cast('rhony'), ['carole-radziwill', 'daisy-toye', 'erika-hammond', 'erin-lichy', 'hailey-glassman', 'jessel-taank', 'sai-de-silva']);
  assert.deepEqual(cast('rhoslc'), ['angie-katsanevas', 'ashley-quai', 'britani-bateman', 'bronwyn-newport', 'heather-gay', 'lisa-barlow', 'mary-cosby', 'meredith-marks', 'whitney-rose']);
  assert.deepEqual(cast('rhop'), ['ashley-darby', 'courtney-ajinca', 'gizelle-bryant', 'karen-huger', 'monique-samuels', 'robyn-dixon', 'stacey-rusch', 'tia-glover', 'wendy-osefo']);
  assert.deepEqual(cast('rhonj'), ['deeba-patel', 'dolores-catania', 'juliette-collazo', 'malvina-blloshmi', 'melissa-gorga', 'natia-rufolo', 'teresa-giudice', 'vanessa-barrera', 'xio-cammarota']);
});
