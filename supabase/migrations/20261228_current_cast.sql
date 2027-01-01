-- The real casts of RHONY 16, RHOSLC 7, RHOP 11 and RHONJ 15, from Bravo's cast pages on Dec 24, 2026.

WITH added (slug, name, debut_year, fantasy_value, franchise, role) AS (VALUES
  ('daisy-toye', 'Daisy Toye', 2026, 400, 'rhony', 'housewife'),
  ('erika-hammond', 'Erika Hammond', 2026, 400, 'rhony', 'housewife'),
  ('hailey-glassman', 'Hailey Glassman', 2026, 400, 'rhony', 'housewife'),
  ('stacey-rusch', 'Stacey Rusch', 2024, 450, 'rhop', 'housewife'),
  ('tia-glover', 'Tia Glover', 2025, 420, 'rhop', 'housewife'),
  ('courtney-ajinca', 'Courtney Ajinça', 2026, 400, 'rhop', 'housewife'),
  ('britani-bateman', 'Britani Bateman', 2024, 380, 'rhoslc', 'friend_of'),
  ('ashley-quai', 'Ashley Quai', 2026, 380, 'rhoslc', 'friend_of'),
  ('malvina-blloshmi', 'Malvina Blloshmi', 2027, 400, 'rhonj', 'housewife'),
  ('xio-cammarota', 'Xio Cammarota', 2027, 400, 'rhonj', 'housewife'),
  ('juliette-collazo', 'Juliette Collazo', 2027, 400, 'rhonj', 'housewife'),
  ('deeba-patel', 'Deeba Patel', 2027, 400, 'rhonj', 'housewife'),
  ('natia-rufolo', 'Natia Rufolo', 2027, 400, 'rhonj', 'housewife'),
  ('vanessa-barrera', 'Vanessa Barrera', 2027, 380, 'rhonj', 'friend_of')
), women AS (
  INSERT INTO housewives (slug, name, debut_year, fantasy_value, is_current)
  SELECT slug, name, debut_year, fantasy_value, TRUE FROM added
  RETURNING id, slug
)
INSERT INTO franchise_memberships (housewife_id, franchise_id, role)
SELECT w.id, f.id, a.role
FROM added a JOIN women w ON w.slug = a.slug JOIN franchises f ON f.slug = a.franchise;

-- Back on the show.
UPDATE housewives SET is_current = TRUE
WHERE slug IN ('carole-radziwill', 'mary-cosby', 'monique-samuels');
UPDATE franchise_memberships SET role = 'friend_of'
WHERE housewife_id IN (SELECT id FROM housewives WHERE slug IN ('robyn-dixon', 'monique-samuels'));

-- No longer on the show.
UPDATE housewives SET is_current = FALSE
WHERE slug IN (
  'ramona-singer', 'luann-de-lesseps', 'sonja-morgan', 'jenna-lyons',
  'margaret-josephs', 'jennifer-aydin', 'danielle-cabral', 'rachel-fuda', 'mia-thornton'
);
