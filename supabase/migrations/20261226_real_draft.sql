-- A real draft, per Rule Book 3.1, 4.1, 7.1 and 7.2.
--
-- Before: anyone could add or drop anyone at any time, two managers in a league could
-- own the same woman, and the 10-player limit was only on the screen.
-- After: the person who made the league starts the draft, managers pick in turns (a snake
-- draft in random order), and each woman has one owner per league. Every roster change goes
-- through a function here, so the browser can't break the rules.

-- ── WHO IS ON AIR ────────────────────────────────────────────────────────
-- Used by automatic picks, so they take women who can score.

ALTER TABLE housewives ADD COLUMN is_current BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE housewives SET is_current = TRUE WHERE slug IN (
  'tamra-judge', 'heather-dubrow', 'ramona-singer', 'luann-de-lesseps', 'sonja-morgan',
  'kandi-burruss', 'kenya-moore', 'teresa-giudice', 'melissa-gorga', 'margaret-josephs',
  'kyle-richards', 'erika-jayne', 'adriana-de-moura', 'lisa-hochstein', 'alexia-echevarria',
  'gizelle-bryant', 'karen-huger', 'heather-gay', 'lisa-barlow', 'meredith-marks', 'whitney-rose',
  'caroline-stanbury', 'lesa-milan', 'dawn-ward', 'leanne-brown', 'kathy-hilton', 'emily-simpson',
  'gina-kirschenheiter', 'jenna-lyons', 'marlo-hampton', 'sanya-richards-ross', 'dolores-catania',
  'jennifer-aydin', 'garcelle-beauvais', 'sutton-stracke', 'robyn-dixon', 'ashley-darby',
  'mia-thornton', 'marysol-patton', 'julia-lemigova', 'nicole-martin', 'guerdy-abraira',
  'angie-katsanevas', 'chanel-ayan', 'sara-al-madani', 'jennifer-pedranti', 'sai-de-silva',
  'jessel-taank', 'erin-lichy', 'danielle-cabral', 'rachel-fuda', 'dorit-kemsley',
  'bozoma-saint-john', 'stephanie-shojaee', 'wendy-osefo', 'bronwyn-newport', 'caroline-brooks',
  'taleen-marie', 'ampika-pickston', 'seema-malhotra', 'rachel-lugo', 'lystra-adams',
  'sorisha-naidoo', 'nonku-williams', 'jojo-robinson', 'laura-ikeji-kanu', 'toyin-lawani',
  'chioma-ikokwu', 'iyabo-ojo', 'carolyna-hutchings', 'mariam-timmer', 'vera-sidika',
  'catherine-masitsa'
);

-- ── ONE OWNER PER LEAGUE ─────────────────────────────────────────────────

ALTER TABLE roster_slots ADD COLUMN league_id UUID REFERENCES leagues(id) ON DELETE CASCADE;
UPDATE roster_slots r SET league_id = t.league_id FROM fantasy_teams t WHERE t.id = r.team_id;
ALTER TABLE roster_slots ALTER COLUMN league_id SET NOT NULL;
ALTER TABLE roster_slots ADD CONSTRAINT roster_slots_one_owner_per_league UNIQUE (league_id, housewife_id);

ALTER TABLE fantasy_teams ADD COLUMN draft_position INTEGER;
ALTER TABLE fantasy_teams ADD CONSTRAINT fantasy_teams_draft_position UNIQUE (league_id, draft_position);

CREATE TABLE draft_picks (
  league_id     UUID NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
  pick_number   INTEGER NOT NULL,
  team_id       UUID NOT NULL REFERENCES fantasy_teams(id) ON DELETE CASCADE,
  housewife_id  INTEGER NOT NULL REFERENCES housewives(id),
  is_auto       BOOLEAN NOT NULL DEFAULT FALSE,
  picked_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (league_id, pick_number),
  UNIQUE (league_id, housewife_id)
);
ALTER TABLE draft_picks ENABLE ROW LEVEL SECURITY;
CREATE POLICY "League members view draft picks" ON draft_picks
  FOR SELECT USING (league_id IN (SELECT my_league_ids()));

-- ── THE BROWSER READS, FUNCTIONS WRITE ───────────────────────────────────

DROP POLICY "Users create their own leagues" ON leagues;
DROP POLICY "Users manage own teams" ON fantasy_teams;
DROP POLICY "Users manage own roster" ON roster_slots;
DROP POLICY "Team owners propose trades" ON trade_offers;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON leagues, fantasy_teams, roster_slots, trade_offers, draft_picks
  FROM anon, authenticated;
GRANT SELECT ON draft_picks TO authenticated;

-- ── LEAGUES ──────────────────────────────────────────────────────────────

CREATE FUNCTION clean_name(p_name TEXT, p_what TEXT) RETURNS TEXT
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF p_name IS NULL OR trim(p_name) = '' THEN RAISE EXCEPTION 'Enter a % name.', p_what; END IF;
  RETURN left(trim(p_name), 40);
END;
$$;

CREATE FUNCTION create_league(p_name TEXT, p_team_name TEXT, p_max_teams INTEGER)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  new_league UUID;
  v_name TEXT := clean_name(p_name, 'league');
  v_slug TEXT := trim(BOTH '-' FROM regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to make a league.'; END IF;
  IF p_max_teams NOT BETWEEN 1 AND 10 THEN RAISE EXCEPTION 'A league has 1 to 10 teams.'; END IF;

  INSERT INTO leagues (name, slug, commissioner_id, max_teams)
  VALUES (v_name, concat_ws('-', nullif(v_slug, ''), substr(md5(gen_random_uuid()::text), 1, 6)), auth.uid(), p_max_teams)
  RETURNING id INTO new_league;

  INSERT INTO fantasy_teams (league_id, user_id, name)
  VALUES (new_league, auth.uid(), clean_name(p_team_name, 'team'));

  -- Solo play has nobody to wait for.
  IF p_max_teams = 1 THEN PERFORM start_draft(new_league); END IF;
  RETURN new_league;
END;
$$;

CREATE FUNCTION join_league(p_code TEXT, p_team_name TEXT)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  league leagues%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to join a league.'; END IF;
  -- The lock stops two people from taking the last spot at once.
  SELECT * INTO league FROM leagues WHERE slug = lower(trim(p_code)) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No league found with that code.'; END IF;
  IF EXISTS (SELECT 1 FROM fantasy_teams WHERE league_id = league.id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'You are already in that league.';
  END IF;
  IF league.draft_status <> 'pending' THEN RAISE EXCEPTION 'That league has already drafted.'; END IF;
  IF (SELECT count(*) FROM fantasy_teams WHERE league_id = league.id) >= league.max_teams THEN
    RAISE EXCEPTION 'That league is already full.';
  END IF;
  INSERT INTO fantasy_teams (league_id, user_id, name)
  VALUES (league.id, auth.uid(), clean_name(p_team_name, 'team'));
  RETURN league.id;
END;
$$;

-- ── THE DRAFT ────────────────────────────────────────────────────────────

CREATE FUNCTION start_draft(p_league_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  league leagues%ROWTYPE;
BEGIN
  SELECT * INTO league FROM leagues WHERE id = p_league_id FOR UPDATE;
  IF NOT FOUND OR auth.uid() IS DISTINCT FROM league.commissioner_id THEN
    RAISE EXCEPTION 'Only the person who made the league can start the draft.';
  END IF;
  IF league.draft_status <> 'pending' THEN RAISE EXCEPTION 'The draft has already started.'; END IF;
  IF league.max_teams > 1 AND (SELECT count(*) FROM fantasy_teams WHERE league_id = p_league_id) < 2 THEN
    RAISE EXCEPTION 'You need at least 2 teams to draft.';
  END IF;

  UPDATE fantasy_teams t SET draft_position = o.position
  FROM (SELECT id, row_number() OVER (ORDER BY random()) AS position
        FROM fantasy_teams WHERE league_id = p_league_id) o
  WHERE t.id = o.id;
  UPDATE leagues SET draft_status = 'drafting' WHERE id = p_league_id;
END;
$$;

-- Snake order: 1 2 3, 3 2 1, 1 2 3 ... Null when the draft isn't running.
CREATE FUNCTION team_on_the_clock(p_league_id UUID)
RETURNS UUID
LANGUAGE sql STABLE SET search_path = public AS $$
  WITH d AS (
    SELECT (SELECT count(*) FROM fantasy_teams WHERE league_id = l.id) AS teams,
           (SELECT count(*) FROM draft_picks WHERE league_id = l.id) AS made
    FROM leagues l WHERE l.id = p_league_id AND l.draft_status = 'drafting'
  )
  SELECT t.id FROM fantasy_teams t, d
  WHERE t.league_id = p_league_id
    AND t.draft_position = CASE WHEN (d.made / d.teams) % 2 = 0
                                THEN d.made % d.teams + 1
                                ELSE d.teams - d.made % d.teams END;
$$;

-- Internal: records one pick for the team whose turn it is. Callers hold the league lock.
CREATE FUNCTION record_pick(p_league_id UUID, p_housewife_id INTEGER, p_auto BOOLEAN)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  picking UUID := team_on_the_clock(p_league_id);
  made INTEGER;
BEGIN
  IF EXISTS (SELECT 1 FROM roster_slots WHERE league_id = p_league_id AND housewife_id = p_housewife_id) THEN
    RAISE EXCEPTION 'She has already been drafted.';
  END IF;
  SELECT count(*) + 1 INTO made FROM draft_picks WHERE league_id = p_league_id;
  INSERT INTO draft_picks (league_id, pick_number, team_id, housewife_id, is_auto)
  VALUES (p_league_id, made, picking, p_housewife_id, p_auto);
  INSERT INTO roster_slots (league_id, team_id, housewife_id, acquired_via)
  VALUES (p_league_id, picking, p_housewife_id, 'draft');

  UPDATE leagues l SET draft_status = 'active'
  WHERE l.id = p_league_id
    AND made >= l.roster_size * (SELECT count(*) FROM fantasy_teams WHERE league_id = l.id);
END;
$$;

CREATE FUNCTION draft_pick(p_league_id UUID, p_slug TEXT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  picked INTEGER;
BEGIN
  PERFORM 1 FROM leagues WHERE id = p_league_id AND draft_status = 'drafting' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'The draft is not running.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM fantasy_teams
                 WHERE id = team_on_the_clock(p_league_id) AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'It is not your turn yet.';
  END IF;
  SELECT id INTO picked FROM housewives WHERE slug = p_slug;
  IF picked IS NULL THEN RAISE EXCEPTION 'That Housewife is not in the player pool.'; END IF;
  PERFORM record_pick(p_league_id, picked, FALSE);
END;
$$;

-- For a manager who is away. Takes the most valuable woman left, starting with current
-- cast on a show that is airing or about to. p_pick_number makes a double tap harmless.
CREATE FUNCTION auto_pick(p_league_id UUID, p_pick_number INTEGER)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  picked INTEGER;
BEGIN
  PERFORM 1 FROM leagues
  WHERE id = p_league_id AND draft_status = 'drafting' AND commissioner_id = auth.uid() FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only the person who made the league can pick for someone, while the draft is running.';
  END IF;
  IF p_pick_number <> (SELECT count(*) + 1 FROM draft_picks WHERE league_id = p_league_id) THEN
    RAISE EXCEPTION 'That pick has already been made.';
  END IF;

  SELECT h.id INTO picked
  FROM housewives h
  WHERE NOT EXISTS (SELECT 1 FROM roster_slots r WHERE r.league_id = p_league_id AND r.housewife_id = h.id)
  ORDER BY
    h.is_current AND EXISTS (
      SELECT 1 FROM franchise_memberships m JOIN seasons s ON s.franchise_id = m.franchise_id
      JOIN episodes e ON e.season_id = s.id
      WHERE m.housewife_id = h.id AND e.air_date >= (now() AT TIME ZONE 'America/New_York')::date) DESC,
    h.is_current DESC, h.fantasy_value DESC, h.name
  LIMIT 1;
  PERFORM record_pick(p_league_id, picked, TRUE);
END;
$$;

-- Everything the draft screen shows, in one call. Runs with the caller's permissions, and
-- answers null for a league the caller isn't in.
CREATE FUNCTION draft_state(p_league_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT jsonb_build_object(
    'status', l.draft_status,
    'isCommissioner', l.commissioner_id = auth.uid(),
    'maxTeams', l.max_teams,
    'rosterSize', l.roster_size,
    'onTheClock', team_on_the_clock(l.id),
    'teams', (SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name)
                               ORDER BY t.draft_position, t.created_at)
              FROM fantasy_teams t WHERE t.league_id = l.id),
    'picks', (SELECT coalesce(jsonb_agg(jsonb_build_object('number', p.pick_number, 'teamId', p.team_id,
                                                           'slug', h.slug, 'auto', p.is_auto)
                                        ORDER BY p.pick_number), '[]')
              FROM draft_picks p JOIN housewives h ON h.id = p.housewife_id WHERE p.league_id = l.id),
    'owners', (SELECT coalesce(jsonb_object_agg(h.slug, r.team_id), '{}')
               FROM roster_slots r JOIN housewives h ON h.id = r.housewife_id WHERE r.league_id = l.id)
  )
  FROM leagues l
  WHERE l.id = p_league_id AND l.id IN (SELECT my_league_ids());
$$;

-- ── AFTER THE DRAFT ──────────────────────────────────────────────────────

CREATE FUNCTION add_free_agent(p_team_id UUID, p_slug TEXT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  league leagues%ROWTYPE;
  added INTEGER;
BEGIN
  SELECT l.* INTO league FROM leagues l JOIN fantasy_teams t ON t.league_id = l.id
  WHERE t.id = p_team_id AND t.user_id = auth.uid() FOR UPDATE OF l;
  IF NOT FOUND THEN RAISE EXCEPTION 'That is not your team.'; END IF;
  IF league.draft_status <> 'active' THEN RAISE EXCEPTION 'You can add women once the draft is finished.'; END IF;
  IF (SELECT count(*) FROM roster_slots WHERE team_id = p_team_id) >= league.roster_size THEN
    RAISE EXCEPTION 'Your roster is full. Drop someone first.';
  END IF;
  SELECT id INTO added FROM housewives WHERE slug = p_slug;
  IF added IS NULL THEN RAISE EXCEPTION 'That Housewife is not in the player pool.'; END IF;
  IF EXISTS (SELECT 1 FROM roster_slots WHERE league_id = league.id AND housewife_id = added) THEN
    RAISE EXCEPTION 'She already belongs to a team in this league.';
  END IF;
  INSERT INTO roster_slots (league_id, team_id, housewife_id, acquired_via)
  VALUES (league.id, p_team_id, added, 'free_agent');
END;
$$;

CREATE FUNCTION drop_housewife(p_team_id UUID, p_slug TEXT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_status TEXT;
  dropped INTEGER;
BEGIN
  SELECT l.draft_status INTO v_status FROM leagues l JOIN fantasy_teams t ON t.league_id = l.id
  WHERE t.id = p_team_id AND t.user_id = auth.uid() FOR UPDATE OF l;
  IF NOT FOUND THEN RAISE EXCEPTION 'That is not your team.'; END IF;
  IF v_status <> 'active' THEN RAISE EXCEPTION 'You can drop women once the draft is finished.'; END IF;
  DELETE FROM roster_slots r USING housewives h
  WHERE r.team_id = p_team_id AND h.id = r.housewife_id AND h.slug = p_slug
  RETURNING r.housewife_id INTO dropped;
  IF dropped IS NULL THEN RAISE EXCEPTION 'She is not on your roster.'; END IF;
END;
$$;

-- ── TRADES ───────────────────────────────────────────────────────────────

CREATE FUNCTION propose_trade(p_from_team UUID, p_to_team UUID, p_offered TEXT, p_requested TEXT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  offered RECORD;
  requested RECORD;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM fantasy_teams WHERE id = p_from_team AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'That is not your team.';
  END IF;
  SELECT r.league_id, r.housewife_id INTO offered FROM roster_slots r JOIN housewives h ON h.id = r.housewife_id
  WHERE r.team_id = p_from_team AND h.slug = p_offered;
  IF NOT FOUND THEN RAISE EXCEPTION 'She is not on your roster.'; END IF;
  SELECT r.league_id, r.housewife_id INTO requested FROM roster_slots r JOIN housewives h ON h.id = r.housewife_id
  WHERE r.team_id = p_to_team AND r.league_id = offered.league_id AND h.slug = p_requested;
  IF NOT FOUND THEN RAISE EXCEPTION 'She is not on their roster.'; END IF;
  IF (SELECT draft_status FROM leagues WHERE id = offered.league_id) <> 'active' THEN
    RAISE EXCEPTION 'You can trade once the draft is finished.';
  END IF;
  IF EXISTS (SELECT 1 FROM trade_offers WHERE status = 'pending' AND from_team_id = p_from_team AND to_team_id = p_to_team
             AND offered_housewife_id = offered.housewife_id AND requested_housewife_id = requested.housewife_id) THEN
    RAISE EXCEPTION 'You already sent that offer.';
  END IF;
  INSERT INTO trade_offers (league_id, from_team_id, to_team_id, offered_housewife_id, requested_housewife_id)
  VALUES (offered.league_id, p_from_team, p_to_team, offered.housewife_id, requested.housewife_id);
END;
$$;

-- The old version moved women without checking that either team still had them.
CREATE OR REPLACE FUNCTION accept_trade(trade_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  offer trade_offers%ROWTYPE;
  moved INTEGER;
BEGIN
  SELECT * INTO offer FROM trade_offers WHERE id = trade_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Trade offer not found'; END IF;
  IF NOT EXISTS (SELECT 1 FROM fantasy_teams WHERE id = offer.to_team_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Only the receiving team owner can accept this trade';
  END IF;
  -- Every roster change in a league takes this lock first, so nobody moves mid-trade.
  PERFORM 1 FROM leagues WHERE id = offer.league_id FOR UPDATE;
  SELECT * INTO offer FROM trade_offers WHERE id = trade_id FOR UPDATE;
  IF offer.status <> 'pending' THEN RAISE EXCEPTION 'Trade offer is no longer pending'; END IF;
  -- Marked first, so close_stale_offers leaves this offer alone.
  UPDATE trade_offers SET status = 'accepted', resolved_at = now() WHERE id = trade_id;

  DELETE FROM roster_slots
  WHERE (team_id = offer.from_team_id AND housewife_id = offer.offered_housewife_id)
     OR (team_id = offer.to_team_id AND housewife_id = offer.requested_housewife_id);
  GET DIAGNOSTICS moved = ROW_COUNT;
  IF moved <> 2 THEN RAISE EXCEPTION 'One of these women has changed teams, so this trade is off.'; END IF;

  INSERT INTO roster_slots (league_id, team_id, housewife_id, acquired_via) VALUES
    (offer.league_id, offer.from_team_id, offer.requested_housewife_id, 'trade'),
    (offer.league_id, offer.to_team_id, offer.offered_housewife_id, 'trade');
END;
$$;

-- When a woman leaves a team, offers that counted on her being there are off.
CREATE FUNCTION close_stale_offers() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE trade_offers SET status = 'rejected', resolved_at = now()
  WHERE status = 'pending'
    AND ((from_team_id = OLD.team_id AND offered_housewife_id = OLD.housewife_id)
      OR (to_team_id = OLD.team_id AND requested_housewife_id = OLD.housewife_id));
  RETURN NULL;
END;
$$;
CREATE TRIGGER roster_slots_close_offers AFTER DELETE ON roster_slots
  FOR EACH ROW EXECUTE FUNCTION close_stale_offers();

-- ── WHO MAY CALL WHAT ────────────────────────────────────────────────────

REVOKE EXECUTE ON FUNCTION record_pick(UUID, INTEGER, BOOLEAN), close_stale_offers() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION create_league(TEXT, TEXT, INTEGER), join_league(TEXT, TEXT), start_draft(UUID),
  draft_pick(UUID, TEXT), auto_pick(UUID, INTEGER), draft_state(UUID), add_free_agent(UUID, TEXT),
  drop_housewife(UUID, TEXT), propose_trade(UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION create_league(TEXT, TEXT, INTEGER), join_league(TEXT, TEXT), start_draft(UUID),
  draft_pick(UUID, TEXT), auto_pick(UUID, INTEGER), draft_state(UUID), add_free_agent(UUID, TEXT),
  drop_housewife(UUID, TEXT), propose_trade(UUID, UUID, TEXT, TEXT) TO authenticated;
