-- Fair scoring, per Rule Book 5.3 and the Official Fantasy Scoring System v1.0.
--
-- Before: the browser wrote points straight into fantasy_scores, one full award per
-- vote, and any signed-in user could insert any number of points.
-- After: people only vote. When an episode's voting closes, the database counts the
-- votes and awards the winners. Nobody can write a score.

-- ── POINT VALUES ─────────────────────────────────────────────────────────
-- One table, so playtesting a number is a one-row change.

CREATE TABLE scoring_rules (
  key    TEXT PRIMARY KEY,
  value  INTEGER NOT NULL,
  note   TEXT NOT NULL
);

INSERT INTO scoring_rules (key, value, note) VALUES
  ('mvp_1st',                    10, 'Episode MVP, most votes'),
  ('mvp_2nd',                     5, 'Episode MVP, second place'),
  ('mvp_3rd',                     3, 'Episode MVP, third place'),
  ('best_confessional',           5, 'Best Confessional'),
  ('best_moment',                 5, 'Best Moment'),
  ('best_read',                   5, 'Best Read'),
  ('best_confrontation_winner',   5, 'Won the confrontation'),
  ('best_confrontation_loser',    1, 'Lost the confrontation'),
  ('drama_impact',                5, 'Drama Impact'),
  ('fan_momentum',                3, 'Landslide bonus, once per Housewife per episode'),
  -- The scoring document says "landslide" without a number. These two are starting points to playtest.
  ('landslide_percent',          70, 'Share of a category''s votes that counts as a landslide'),
  ('landslide_min_votes',         5, 'Votes a category needs before a landslide can happen');

ALTER TABLE scoring_rules ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public read scoring rules" ON scoring_rules FOR SELECT USING (true);
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON scoring_rules FROM anon, authenticated;
GRANT SELECT ON scoring_rules TO anon, authenticated;

-- ── VOTING WINDOW ────────────────────────────────────────────────────────
-- Episodes start at 8 PM Eastern. Voting runs from 9 PM that night until 8 PM a week
-- later, which is when the next weekly episode starts.

CREATE FUNCTION episode_airs_at(air_date DATE) RETURNS TIMESTAMPTZ
LANGUAGE sql STABLE AS $$ SELECT (air_date + TIME '20:00') AT TIME ZONE 'America/New_York' $$;

CREATE FUNCTION voting_opens_at(air_date DATE) RETURNS TIMESTAMPTZ
LANGUAGE sql STABLE AS $$ SELECT (air_date + TIME '21:00') AT TIME ZONE 'America/New_York' $$;

CREATE FUNCTION voting_closes_at(air_date DATE) RETURNS TIMESTAMPTZ
LANGUAGE sql STABLE AS $$ SELECT (air_date + 7 + TIME '20:00') AT TIME ZONE 'America/New_York' $$;

ALTER TABLE episodes ADD COLUMN scored_at TIMESTAMPTZ;

CREATE FUNCTION open_episodes()
RETURNS TABLE (
  id INTEGER, franchise_slug TEXT, season_number INTEGER, episode_number INTEGER,
  title TEXT, air_date DATE, closes_at TIMESTAMPTZ
)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT e.id, f.slug, s.season_number, e.episode_number, e.title, e.air_date, voting_closes_at(e.air_date)
  FROM episodes e
  JOIN seasons s ON s.id = e.season_id
  JOIN franchises f ON f.id = s.franchise_id
  WHERE e.scored_at IS NULL
    AND now() >= voting_opens_at(e.air_date)
    AND now() < voting_closes_at(e.air_date)
  ORDER BY e.air_date DESC, f.slug;
$$;

-- ── CASTING VOTES ────────────────────────────────────────────────────────
-- One pick per person per category, except Best Moment, which can name up to 4 women in the
-- same scene. Picks can be changed or cleared until voting closes.

ALTER TABLE votes DROP CONSTRAINT votes_episode_id_user_id_category_key;
ALTER TABLE votes ADD UNIQUE (episode_id, user_id, category, housewife_id);
CREATE UNIQUE INDEX votes_one_pick ON votes (episode_id, user_id, category) WHERE category <> 'best_moment';

DROP POLICY "Users manage own votes" ON votes;
CREATE POLICY "Users read own votes" ON votes FOR SELECT USING (auth.uid() = user_id);
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON votes FROM anon, authenticated;

-- p_picks maps a category to the list of slugs picked in it. An empty list clears that category.
CREATE FUNCTION cast_votes(p_episode_id INTEGER, p_picks JSONB)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  voter UUID := auth.uid();
  ep RECORD;
  pick RECORD;
  v_slug TEXT;
  picked_id INTEGER;
BEGIN
  IF voter IS NULL THEN
    RAISE EXCEPTION 'Sign in to vote.';
  END IF;

  -- The lock keeps this from running while score_closed_episodes counts the same episode.
  SELECT e.air_date, e.scored_at, s.franchise_id INTO ep
  FROM episodes e JOIN seasons s ON s.id = e.season_id
  WHERE e.id = p_episode_id
  FOR SHARE OF e;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'That episode does not exist.';
  END IF;
  IF ep.air_date IS NULL OR now() < voting_opens_at(ep.air_date) THEN
    RAISE EXCEPTION 'Voting opens at 9 PM Eastern on the night the episode airs.';
  END IF;
  IF ep.scored_at IS NOT NULL OR now() >= voting_closes_at(ep.air_date) THEN
    RAISE EXCEPTION 'Voting for this episode has closed.';
  END IF;

  FOR pick IN SELECT key AS category, value AS slugs FROM jsonb_each(p_picks) LOOP
    IF jsonb_array_length(pick.slugs) > (CASE WHEN pick.category = 'best_moment' THEN 4 ELSE 1 END) THEN
      RAISE EXCEPTION 'That is too many picks for one category.';
    END IF;
    DELETE FROM votes WHERE episode_id = p_episode_id AND user_id = voter AND category = pick.category;

    FOR v_slug IN SELECT DISTINCT jsonb_array_elements_text(pick.slugs) LOOP
      SELECT h.id INTO picked_id
      FROM housewives h JOIN franchise_memberships m ON m.housewife_id = h.id
      WHERE h.slug = v_slug AND m.franchise_id = ep.franchise_id
      LIMIT 1;
      IF picked_id IS NULL THEN
        RAISE EXCEPTION 'That Housewife is not on this show.';
      END IF;
      INSERT INTO votes (episode_id, user_id, category, housewife_id)
      VALUES (p_episode_id, voter, pick.category, picked_id);
    END LOOP;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM votes w
    JOIN votes l ON l.episode_id = w.episode_id AND l.user_id = w.user_id AND l.housewife_id = w.housewife_id
    WHERE w.episode_id = p_episode_id AND w.user_id = voter
      AND w.category = 'best_confrontation_winner' AND l.category = 'best_confrontation_loser'
  ) THEN
    RAISE EXCEPTION 'The winner and the loser of a confrontation have to be two different women.';
  END IF;
END;
$$;

-- ── COUNTING ─────────────────────────────────────────────────────────────

DROP POLICY "Authenticated users can log vote-driven scores" ON fantasy_scores;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON fantasy_scores FROM anon, authenticated;
CREATE UNIQUE INDEX fantasy_scores_one_award ON fantasy_scores (episode_id, category, housewife_id);

-- Awards every episode whose voting has closed and that has not been counted yet.
-- The app calls it on load. The caller can't influence the result: it only reads votes,
-- and each episode is counted once. Ties share the place and each get its full points.
-- Best Moment can be a group scene: every woman named by more than half of its voters wins.
CREATE FUNCTION score_closed_episodes()
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  ep RECORD;
  counted INTEGER := 0;
BEGIN
  FOR ep IN
    SELECT id, season_id FROM episodes
    WHERE scored_at IS NULL AND now() >= voting_closes_at(air_date)
    ORDER BY air_date
    FOR UPDATE SKIP LOCKED
  LOOP
    WITH tally AS (
      SELECT v.category, v.housewife_id, count(*) AS n, c.total,
             rank() OVER (PARTITION BY v.category ORDER BY count(*) DESC) AS place
      FROM votes v
      JOIN (SELECT category, count(DISTINCT user_id) AS total
            FROM votes WHERE episode_id = ep.id GROUP BY category) c ON c.category = v.category
      WHERE v.episode_id = ep.id
      GROUP BY v.category, v.housewife_id, c.total
    ),
    winners AS (
      SELECT housewife_id, n, total, category AS voted_in,
             CASE WHEN category <> 'mvp' THEN category
                  ELSE 'mvp_' || (ARRAY['1st', '2nd', '3rd'])[place::int] END AS award
      FROM tally
      WHERE place = 1 OR (category = 'mvp' AND place <= 3) OR (category = 'best_moment' AND n * 2 > total)
    ),
    awards AS (
      SELECT housewife_id, award, n || ' of ' || total || ' votes' AS reason
      FROM winners w
      -- If the crowd is split on who won, a woman who takes the win doesn't also take the loss.
      WHERE NOT (award = 'best_confrontation_loser' AND EXISTS (
        SELECT 1 FROM winners x WHERE x.award = 'best_confrontation_winner' AND x.housewife_id = w.housewife_id))
      UNION ALL
      (SELECT DISTINCT ON (housewife_id) housewife_id, 'fan_momentum', n || ' of ' || total || ' votes'
      FROM winners
      WHERE voted_in <> 'best_confrontation_loser' AND award <> 'mvp_2nd' AND award <> 'mvp_3rd'
        AND total >= (SELECT value FROM scoring_rules WHERE key = 'landslide_min_votes')
        AND n * 100 >= total * (SELECT value FROM scoring_rules WHERE key = 'landslide_percent')
      ORDER BY housewife_id, n DESC)
    )
    INSERT INTO fantasy_scores (housewife_id, episode_id, season_id, category, points, reason)
    SELECT a.housewife_id, ep.id, ep.season_id, a.award, r.value, a.reason
    FROM awards a JOIN scoring_rules r ON r.key = a.award;

    UPDATE episodes SET scored_at = now() WHERE id = ep.id;
    counted := counted + 1;
  END LOOP;
  RETURN counted;
END;
$$;

-- ── WHO OWNED HER WHEN IT AIRED ──────────────────────────────────────────
-- A team earns a woman's points only for episodes that aired while she was on the
-- roster. Drafting her afterwards doesn't bring old points along, and trading her
-- away doesn't take earned points back.

CREATE TABLE roster_history (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  team_id       UUID NOT NULL REFERENCES fantasy_teams(id) ON DELETE CASCADE,
  housewife_id  INTEGER NOT NULL REFERENCES housewives(id),
  acquired_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  released_at   TIMESTAMPTZ
);
CREATE INDEX ON roster_history (team_id);
CREATE UNIQUE INDEX roster_history_one_open ON roster_history (team_id, housewife_id) WHERE released_at IS NULL;

ALTER TABLE roster_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY "League members view roster history" ON roster_history
  FOR SELECT USING (
    team_id IN (SELECT id FROM fantasy_teams WHERE league_id IN (SELECT my_league_ids()))
  );
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON roster_history FROM anon, authenticated;
GRANT SELECT ON roster_history TO authenticated;

INSERT INTO roster_history (team_id, housewife_id, acquired_at)
SELECT team_id, housewife_id, acquired_at FROM roster_slots;

-- Uses the clock, not roster_slots.acquired_at, because the browser can set that column.
CREATE FUNCTION track_roster_history() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'UPDATE') THEN
    UPDATE roster_history SET released_at = now()
    WHERE team_id = OLD.team_id AND housewife_id = OLD.housewife_id AND released_at IS NULL;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    INSERT INTO roster_history (team_id, housewife_id) VALUES (NEW.team_id, NEW.housewife_id);
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER roster_slots_history
  AFTER INSERT OR UPDATE OR DELETE ON roster_slots
  FOR EACH ROW EXECUTE FUNCTION track_roster_history();

-- Both run with the caller's own permissions, so they only show leagues the caller is in.
CREATE FUNCTION team_scores(p_team_id UUID)
RETURNS TABLE (housewife_id INTEGER, episode_id INTEGER, category TEXT, points INTEGER)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT s.housewife_id, s.episode_id, s.category, s.points
  FROM roster_history h
  JOIN fantasy_scores s ON s.housewife_id = h.housewife_id
  JOIN episodes e ON e.id = s.episode_id
  WHERE h.team_id = p_team_id
    AND h.acquired_at <= episode_airs_at(e.air_date)
    AND (h.released_at IS NULL OR h.released_at > episode_airs_at(e.air_date));
$$;

CREATE FUNCTION league_standings(p_league_id UUID)
RETURNS TABLE (team_id UUID, name TEXT, points BIGINT)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT t.id, t.name, COALESCE((SELECT sum(ts.points) FROM team_scores(t.id) ts), 0)
  FROM fantasy_teams t
  WHERE t.league_id = p_league_id
  ORDER BY 3 DESC, t.created_at;
$$;

REVOKE EXECUTE ON FUNCTION cast_votes(INTEGER, JSONB), score_closed_episodes(),
  team_scores(UUID), league_standings(UUID), track_roster_history() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION cast_votes(INTEGER, JSONB), score_closed_episodes(),
  team_scores(UUID), league_standings(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION open_episodes() TO anon, authenticated;
