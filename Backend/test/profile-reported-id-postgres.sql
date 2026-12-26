-- Run with psql only against a new disposable local database named profile_reported_id_test.
-- Installs the real self-service profile script, then migration 005, on a stand-in auth schema.
\set ON_ERROR_STOP on
DO $$
BEGIN
    IF current_database() <> 'profile_reported_id_test' THEN
        RAISE EXCEPTION 'Use a disposable local database named profile_reported_id_test';
    END IF;
END;
$$;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
GRANT USAGE ON SCHEMA public TO anon, authenticated;

-- Stand-in for Supabase Auth: the signed-in user comes from a setting.
CREATE SCHEMA auth;
GRANT USAGE ON SCHEMA auth TO anon, authenticated;
CREATE TABLE auth.users (id uuid PRIMARY KEY, raw_user_meta_data jsonb, raw_app_meta_data jsonb DEFAULT '{}',
    email_confirmed_at timestamptz DEFAULT now(), is_anonymous boolean DEFAULT false);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb $$;
GRANT EXECUTE ON FUNCTION auth.uid(), auth.jwt() TO anon, authenticated;

CREATE TABLE public.profiles (student_id text PRIMARY KEY, first_name text NOT NULL DEFAULT '', last_name text, faculty text,
    major text, age text, free_time text, mbti text, learning_style text, social_media text);
INSERT INTO public.profiles (student_id, first_name) VALUES ('B6600000', 'บัญชีเดิม');
INSERT INTO auth.users (id, raw_user_meta_data) VALUES
    ('00000000-0000-0000-0000-00000000000a', '{"student_profile": {"reported_student_id": " b6700001 ", "first_name": "เอ"}}'),
    ('00000000-0000-0000-0000-00000000000c', '{"student_profile": {"reported_student_id": "<b>bad</b>", "first_name": "ซี"}}'),
    ('00000000-0000-0000-0000-00000000000d', '{"student_profile": {"reported_student_id": "B6700004", "first_name": "ดี"}}');

\ir ../supabase/enable-self-service-profiles.sql

-- Accounts A and C open the site before 005.
SET ROLE authenticated;
SELECT set_config('test.uid', '00000000-0000-0000-0000-00000000000a', false);
SELECT public.ensure_self_service_profile();
SELECT set_config('test.uid', '00000000-0000-0000-0000-00000000000c', false);
SELECT public.ensure_self_service_profile();
RESET ROLE;

\ir ../migrations/005_profile_reported_student_id.sql

DO $$
BEGIN
    IF (SELECT reported_student_id FROM public.profiles WHERE student_id = 'U-0000000000000000000000000000000A') IS DISTINCT FROM 'B6700001'
       OR (SELECT reported_student_id FROM public.profiles WHERE student_id = 'U-0000000000000000000000000000000C') IS NOT NULL
       OR (SELECT reported_student_id FROM public.profiles WHERE student_id = 'B6600000') IS NOT NULL THEN
        RAISE EXCEPTION 'Backfill copied the wrong IDs';
    END IF;
END;
$$;

-- A new account after 005 gets its typed ID, and can find A by the ID A typed.
SET ROLE authenticated;
SELECT set_config('test.uid', '00000000-0000-0000-0000-00000000000d', false);
SELECT public.ensure_self_service_profile();
DO $$
BEGIN
    IF (SELECT string_agg(student_id, ',') FROM public.profile_directory WHERE reported_student_id ILIKE '%6700001%')
       IS DISTINCT FROM 'U-0000000000000000000000000000000A' THEN
        RAISE EXCEPTION 'Search by typed ID did not find the account';
    END IF;
    IF (SELECT count(*) FROM public.profile_directory) <> 4 THEN
        RAISE EXCEPTION 'Directory rows changed';
    END IF;
    BEGIN
        UPDATE public.profiles SET reported_student_id = 'B6600000' WHERE student_id = 'U-0000000000000000000000000000000D';
        RAISE EXCEPTION 'Typed ID must not be editable';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
        PERFORM reported_student_id FROM public.profiles;
        RAISE EXCEPTION 'profiles.reported_student_id must not be readable directly';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
END;
$$;
SELECT set_config('test.uid', '', false);
DO $$
BEGIN
    IF (SELECT count(*) FROM public.profile_directory) <> 0 THEN
        RAISE EXCEPTION 'Signed-out callers must see no directory rows';
    END IF;
END;
$$;
RESET ROLE;
DO $$
BEGIN
    IF (SELECT reported_student_id FROM public.profiles WHERE student_id = 'U-0000000000000000000000000000000D') IS DISTINCT FROM 'B6700004' THEN
        RAISE EXCEPTION 'New account did not get its typed ID';
    END IF;
END;
$$;
SET ROLE anon;
DO $$
BEGIN
    PERFORM 1 FROM public.profile_directory;
    RAISE EXCEPTION 'anon must not read the directory';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END;
$$;
RESET ROLE;
SELECT 'profile reported id ok' AS result;
