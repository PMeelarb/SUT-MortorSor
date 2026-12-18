-- Run with psql only against a new disposable local database named ai_chat_history_test.
\set ON_ERROR_STOP on
DO $$
BEGIN
    IF current_database() <> 'ai_chat_history_test' THEN
        RAISE EXCEPTION 'Use a disposable local database named ai_chat_history_test';
    END IF;
END;
$$;

CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
CREATE TABLE auth.users (id uuid PRIMARY KEY);
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb;
$$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT (auth.jwt()->>'sub')::uuid;
$$;
GRANT USAGE ON SCHEMA auth TO authenticated;
GRANT USAGE ON SCHEMA public TO anon, authenticated;

\ir ../migrations/002_ai_chat_history.sql

INSERT INTO auth.users VALUES ('20200000-0000-4000-a000-000000000001'), ('20200000-0000-4000-a000-000000000002');

-- Owner: create a topic, add messages, read them back, move the topic up.
SET ROLE authenticated;
SET request.jwt.claims = '{"sub":"20200000-0000-4000-a000-000000000001","is_anonymous":false}';
INSERT INTO public.ai_chat_threads (id, title, context)
VALUES ('30300000-0000-4000-a000-000000000001', 'ปี 2 เทอม 2', '{"yearLevel":2,"semester":2}');
INSERT INTO public.ai_chat_messages (thread_id, role, content, details) VALUES
    ('30300000-0000-4000-a000-000000000001', 'user', 'ปี 2 เทอม 2 ต้องเรียนอะไร', NULL),
    ('30300000-0000-4000-a000-000000000001', 'assistant', 'มีวิชาดังนี้', '{"outcome":"grounded"}');
UPDATE public.ai_chat_threads SET context = '{"yearLevel":3}', updated_at = now()
WHERE id = '30300000-0000-4000-a000-000000000001';

DO $$
DECLARE
    failed boolean;
BEGIN
    IF (SELECT count(*) FROM public.ai_chat_messages) <> 2
        OR (SELECT user_id FROM public.ai_chat_threads) <> '20200000-0000-4000-a000-000000000001'
        OR (SELECT context->>'yearLevel' FROM public.ai_chat_threads) <> '3' THEN
        RAISE EXCEPTION 'Owner could not write and read their topic';
    END IF;

    failed := false;
    BEGIN
        UPDATE public.ai_chat_threads SET user_id = '20200000-0000-4000-a000-000000000002';
    EXCEPTION WHEN insufficient_privilege THEN failed := true;
    END;
    IF NOT failed THEN RAISE EXCEPTION 'A topic owner must not be changeable'; END IF;

    failed := false;
    BEGIN
        UPDATE public.ai_chat_messages SET content = 'edited';
    EXCEPTION WHEN insufficient_privilege THEN failed := true;
    END;
    IF NOT failed THEN RAISE EXCEPTION 'Saved messages must not be editable'; END IF;

    failed := false;
    BEGIN
        INSERT INTO public.ai_chat_threads (title) VALUES ('   ');
    EXCEPTION WHEN check_violation THEN failed := true;
    END;
    IF NOT failed THEN RAISE EXCEPTION 'A blank title must be rejected'; END IF;

    failed := false;
    BEGIN
        INSERT INTO public.ai_chat_messages (thread_id, role, content)
        VALUES ('30300000-0000-4000-a000-000000000001', 'system', 'x');
    EXCEPTION WHEN check_violation THEN failed := true;
    END;
    IF NOT failed THEN RAISE EXCEPTION 'Only user and assistant roles are allowed'; END IF;
END;
$$;

-- Another student: sees nothing, cannot add to or change the first student's topic.
SET request.jwt.claims = '{"sub":"20200000-0000-4000-a000-000000000002","is_anonymous":false}';
DO $$
DECLARE
    failed boolean := false;
    changed integer;
BEGIN
    IF (SELECT count(*) FROM public.ai_chat_threads) <> 0 OR (SELECT count(*) FROM public.ai_chat_messages) <> 0 THEN
        RAISE EXCEPTION 'Another student can read the topic';
    END IF;
    BEGIN
        INSERT INTO public.ai_chat_messages (thread_id, role, content)
        VALUES ('30300000-0000-4000-a000-000000000001', 'user', 'hijack');
    EXCEPTION WHEN foreign_key_violation THEN failed := true;
    END;
    IF NOT failed THEN RAISE EXCEPTION 'Another student can add to the topic'; END IF;
    UPDATE public.ai_chat_threads SET title = 'changed' WHERE id = '30300000-0000-4000-a000-000000000001';
    GET DIAGNOSTICS changed = ROW_COUNT;
    DELETE FROM public.ai_chat_threads WHERE id = '30300000-0000-4000-a000-000000000001';
    IF changed <> 0 THEN RAISE EXCEPTION 'Another student can rename the topic'; END IF;
END;
$$;

-- Anonymous sign-ins cannot keep history.
SET request.jwt.claims = '{"sub":"20200000-0000-4000-a000-000000000002","is_anonymous":true}';
DO $$
DECLARE
    failed boolean := false;
BEGIN
    BEGIN
        INSERT INTO public.ai_chat_threads (title) VALUES ('anonymous');
    EXCEPTION WHEN insufficient_privilege THEN failed := true;
    END;
    IF NOT failed THEN RAISE EXCEPTION 'An anonymous user can create a topic'; END IF;
END;
$$;
RESET ROLE;

-- Not signed in at all: no access.
SET ROLE anon;
DO $$
DECLARE
    failed boolean := false;
BEGIN
    BEGIN
        PERFORM 1 FROM public.ai_chat_threads;
    EXCEPTION WHEN insufficient_privilege THEN failed := true;
    END;
    IF NOT failed THEN RAISE EXCEPTION 'anon can read topics'; END IF;
END;
$$;
RESET ROLE;

-- The other student's delete above changed nothing. Deleting as the owner removes the messages too.
SET ROLE authenticated;
SET request.jwt.claims = '{"sub":"20200000-0000-4000-a000-000000000001","is_anonymous":false}';
DO $$
BEGIN
    IF (SELECT count(*) FROM public.ai_chat_threads) <> 1 THEN
        RAISE EXCEPTION 'Another student deleted the topic';
    END IF;
    DELETE FROM public.ai_chat_threads WHERE id = '30300000-0000-4000-a000-000000000001';
END;
$$;
RESET ROLE;
DO $$
BEGIN
    IF (SELECT count(*) FROM public.ai_chat_messages) <> 0 THEN
        RAISE EXCEPTION 'Messages remained after their topic was deleted';
    END IF;
END;
$$;

\echo 'ai chat history SQL checks passed'
