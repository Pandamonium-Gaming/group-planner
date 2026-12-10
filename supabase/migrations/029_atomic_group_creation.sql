BEGIN;

CREATE OR REPLACE FUNCTION public.create_group_with_creator(
  p_user_id UUID,
  p_slug TEXT,
  p_name TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  created_group public.groups%ROWTYPE;
BEGIN
  INSERT INTO public.groups (slug, name, created_by)
  VALUES (p_slug, p_name, p_user_id)
  RETURNING * INTO created_group;

  INSERT INTO public.group_members (
    group_id,
    user_id,
    role,
    is_creator,
    approved_at,
    approved_by
  )
  VALUES (
    created_group.id,
    p_user_id,
    'admin',
    TRUE,
    pg_catalog.now(),
    p_user_id
  );

  RETURN pg_catalog.jsonb_build_object(
    'id', created_group.id,
    'slug', created_group.slug,
    'name', created_group.name,
    'group_icon_url', created_group.group_icon_url
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_group_with_creator(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_group_with_creator(UUID, TEXT, TEXT) TO service_role;

INSERT INTO public.migration_history (filename)
VALUES ('029_atomic_group_creation.sql')
ON CONFLICT DO NOTHING;

COMMIT;
