BEGIN;

-- Workspace members may read one another's identity for owner attribution and
-- membership screens. Writes remain restricted to the authenticated user.
CREATE POLICY workspace_member_read ON users
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM memberships
      WHERE memberships.user_id = users.id
        AND memberships.workspace_id = current_workspace_id()
    )
  );

CREATE OR REPLACE FUNCTION find_user_by_union_id(p_union_id VARCHAR)
RETURNS users
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT * FROM users WHERE union_id = p_union_id LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION find_user_by_email(p_email VARCHAR)
RETURNS users
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT * FROM users WHERE lower(email) = lower(p_email) LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION provision_user(
  p_union_id VARCHAR,
  p_name VARCHAR,
  p_email VARCHAR,
  p_avatar TEXT,
  p_role VARCHAR,
  p_sign_in BOOLEAN
)
RETURNS users
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  result users;
BEGIN
  IF p_role IS NOT NULL AND p_role NOT IN ('user', 'admin') THEN
    RAISE EXCEPTION 'invalid user role';
  END IF;
  INSERT INTO users (union_id, name, email, avatar, role, last_sign_in_at)
  VALUES (
    p_union_id,
    p_name,
    p_email,
    p_avatar,
    COALESCE(p_role, 'user'),
    CASE WHEN p_sign_in THEN now() ELSE now() END
  )
  ON CONFLICT (union_id) DO UPDATE SET
    name = EXCLUDED.name,
    email = EXCLUDED.email,
    avatar = EXCLUDED.avatar,
    role = COALESCE(p_role, users.role),
    last_sign_in_at = CASE WHEN p_sign_in THEN now() ELSE users.last_sign_in_at END
  RETURNING * INTO result;
  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION list_user_workspaces(p_user_id BIGINT)
RETURNS SETOF workspaces
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT workspaces.* FROM workspaces
  JOIN memberships ON memberships.workspace_id = workspaces.id
  WHERE memberships.user_id = p_user_id
  ORDER BY workspaces.id;
$$;

CREATE OR REPLACE FUNCTION provision_workspace(
  p_user_id BIGINT,
  p_name VARCHAR,
  p_slug VARCHAR,
  p_brand_url VARCHAR,
  p_is_demo BOOLEAN,
  p_monthly_spend_cap NUMERIC
)
RETURNS workspaces
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  result workspaces;
BEGIN
  PERFORM 1 FROM users WHERE id = p_user_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'workspace owner does not exist'; END IF;

  SELECT * INTO result FROM workspaces WHERE slug = p_slug;
  IF FOUND THEN
    IF (p_is_demo AND result.is_demo) OR EXISTS (
      SELECT 1 FROM memberships
      WHERE workspace_id = result.id AND user_id = p_user_id AND role = 'owner'
    ) THEN
      RETURN result;
    END IF;
    RAISE EXCEPTION 'workspace slug is already in use';
  END IF;

  INSERT INTO workspaces (name, slug, brand_url, is_demo, monthly_spend_cap)
  VALUES (p_name, p_slug, NULLIF(p_brand_url, ''), COALESCE(p_is_demo, false), COALESCE(p_monthly_spend_cap, 0))
  RETURNING * INTO result;
  INSERT INTO memberships (workspace_id, user_id, role)
  VALUES (result.id, p_user_id, 'owner');
  INSERT INTO audit_logs (workspace_id, actor_id, action, entity_type, entity_id)
  VALUES (result.id, p_user_id, 'workspace.created', 'workspace', result.id::text);
  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION provision_demo_membership(
  p_workspace_id BIGINT,
  p_user_id BIGINT,
  p_role VARCHAR
)
RETURNS memberships
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  result memberships;
BEGIN
  IF p_role NOT IN ('owner', 'admin', 'marketer', 'analyst', 'viewer') THEN
    RAISE EXCEPTION 'invalid membership role';
  END IF;
  PERFORM 1 FROM workspaces WHERE id = p_workspace_id AND is_demo;
  IF NOT FOUND THEN RAISE EXCEPTION 'membership provisioning is restricted to demo workspaces'; END IF;
  INSERT INTO memberships (workspace_id, user_id, role)
  VALUES (p_workspace_id, p_user_id, p_role)
  ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role
  RETURNING * INTO result;
  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION find_published_dashboard(p_token VARCHAR)
RETURNS dashboards
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT * FROM dashboards
  WHERE publish_token = p_token AND visibility = 'published'
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION find_api_token(p_token_hash VARCHAR, p_workspace_id BIGINT)
RETURNS api_tokens
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT * FROM api_tokens
  WHERE token_hash = p_token_hash
    AND workspace_id = p_workspace_id
    AND revoked_at IS NULL
  LIMIT 1;
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;

COMMIT;
