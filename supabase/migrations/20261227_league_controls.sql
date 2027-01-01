-- League controls: see all your leagues, rename, leave, and remove someone before the draft.

CREATE FUNCTION my_leagues()
RETURNS TABLE (
  team_id UUID, team_name TEXT, league_id UUID, league_name TEXT, code TEXT,
  roster_size INTEGER, max_teams INTEGER, is_commissioner BOOLEAN
)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT t.id, t.name, l.id, l.name, l.slug, l.roster_size, l.max_teams, l.commissioner_id = auth.uid()
  FROM fantasy_teams t JOIN leagues l ON l.id = t.league_id
  WHERE t.user_id = auth.uid()
  ORDER BY t.created_at DESC;
$$;

CREATE FUNCTION rename_team(p_team_id UUID, p_name TEXT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE fantasy_teams SET name = clean_name(p_name, 'team') WHERE id = p_team_id AND user_id = auth.uid();
  IF NOT FOUND THEN RAISE EXCEPTION 'That is not your team.'; END IF;
END;
$$;

CREATE FUNCTION rename_league(p_league_id UUID, p_name TEXT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE leagues SET name = clean_name(p_name, 'league') WHERE id = p_league_id AND commissioner_id = auth.uid();
  IF NOT FOUND THEN RAISE EXCEPTION 'Only the person who made the league can rename it.'; END IF;
END;
$$;

-- Leaving frees that team's women for everyone else. If the person who made the league
-- leaves, it passes to whoever joined first after them. The last one out closes it.
CREATE FUNCTION leave_league(p_league_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  league leagues%ROWTYPE;
  heir UUID;
BEGIN
  SELECT * INTO league FROM leagues WHERE id = p_league_id FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM fantasy_teams WHERE league_id = p_league_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'You are not in that league.';
  END IF;
  SELECT user_id INTO heir FROM fantasy_teams
  WHERE league_id = p_league_id AND user_id <> auth.uid() ORDER BY created_at LIMIT 1;

  IF heir IS NULL THEN
    DELETE FROM leagues WHERE id = p_league_id;
    RETURN;
  END IF;
  IF league.draft_status = 'drafting' THEN
    RAISE EXCEPTION 'You can leave once the draft is finished.';
  END IF;
  DELETE FROM fantasy_teams WHERE league_id = p_league_id AND user_id = auth.uid();
  IF league.commissioner_id = auth.uid() THEN
    UPDATE leagues SET commissioner_id = heir WHERE id = p_league_id;
  END IF;
END;
$$;

CREATE FUNCTION remove_team(p_team_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  league leagues%ROWTYPE;
BEGIN
  SELECT l.* INTO league FROM leagues l JOIN fantasy_teams t ON t.league_id = l.id
  WHERE t.id = p_team_id FOR UPDATE OF l;
  IF NOT FOUND OR league.commissioner_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Only the person who made the league can remove a team.';
  END IF;
  IF league.draft_status <> 'pending' THEN
    RAISE EXCEPTION 'You can only remove a team before the draft.';
  END IF;
  DELETE FROM fantasy_teams WHERE id = p_team_id AND user_id <> auth.uid();
  IF NOT FOUND THEN RAISE EXCEPTION 'To remove your own team, leave the league.'; END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION my_leagues(), rename_team(UUID, TEXT), rename_league(UUID, TEXT),
  leave_league(UUID), remove_team(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION my_leagues(), rename_team(UUID, TEXT), rename_league(UUID, TEXT),
  leave_league(UUID), remove_team(UUID) TO authenticated;
