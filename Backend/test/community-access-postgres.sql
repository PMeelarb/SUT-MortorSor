-- Run with psql only against a new disposable local database named community_access_test.
-- -v room_type=uuid or -v room_type=bigint: the real id type is not recorded in this repo.
\set ON_ERROR_STOP on
DO $$
BEGIN
    IF current_database() <> 'community_access_test' THEN
        RAISE EXCEPTION 'Use a disposable local database named community_access_test';
    END IF;
END;
$$;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE SCHEMA profile_security;
GRANT USAGE ON SCHEMA profile_security, public TO authenticated;
GRANT USAGE ON SCHEMA public TO anon;
-- Stands in for the installed function, which reads auth.users.
CREATE FUNCTION profile_security.current_profile_key() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT nullif(current_setting('test.me', true), '') $$;
GRANT EXECUTE ON FUNCTION profile_security.current_profile_key() TO authenticated;

CREATE TABLE public.chat_rooms (id :room_type PRIMARY KEY, name text, is_private boolean, created_by text, room_image text);
CREATE TABLE public.chat_room_members (room_id :room_type REFERENCES public.chat_rooms, student_id text, role text, status text);
CREATE TABLE public.chat_messages (id bigint GENERATED ALWAYS AS IDENTITY, room_id :room_type, sender_id text, message text, created_at timestamptz DEFAULT now());
CREATE TABLE public.chat_join_requests (id bigint, student_id text);
CREATE TABLE public.friendships (requester_id text, receiver_id text, status text);
CREATE TABLE public.course_reviews (course_code text, student_id text, rating int, review_text text, created_at timestamptz);
CREATE TABLE public.user_schedules (student_id text, year_level int, semester int, course_ids jsonb);
-- Start open, so the test proves the migration closes it.
GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated;

-- Four rooms with ids of either type.
CREATE TABLE public.ids (n int, id :room_type);
GRANT SELECT ON public.ids TO authenticated;
SELECT :'room_type' = 'uuid' AS is_uuid \gset
\if :is_uuid
INSERT INTO public.ids SELECT n, gen_random_uuid() FROM generate_series(1, 5) n;
\else
INSERT INTO public.ids SELECT n, n FROM generate_series(1, 5) n;
\endif
INSERT INTO public.user_schedules VALUES ('U-B', 1, 1, '["secret"]');

\ir ../migrations/003_community_access_rules.sql
\ir ../migrations/004_group_delete_and_picture.sql

-- expect(sql): the statement must be refused, by a missing grant or by a row rule.
CREATE PROCEDURE public.refused(sql text) LANGUAGE plpgsql AS $$
BEGIN
    BEGIN
        EXECUTE sql;
    EXCEPTION WHEN insufficient_privilege THEN RETURN;
    END;
    RAISE EXCEPTION 'Must be refused: %', sql;
END;
$$;
-- changes(sql, n): the statement may run but must touch exactly n rows.
CREATE PROCEDURE public.changes(sql text, expected int) LANGUAGE plpgsql AS $$
DECLARE n int;
BEGIN
    EXECUTE sql; GET DIAGNOSTICS n = ROW_COUNT;
    IF n <> expected THEN RAISE EXCEPTION 'Expected % rows, got %: %', expected, n, sql; END IF;
END;
$$;
CREATE FUNCTION public.room(wanted int) RETURNS :room_type LANGUAGE sql STABLE SECURITY DEFINER AS 'SELECT id FROM public.ids WHERE n = wanted';

-- Guest: nothing at all.
SET ROLE anon;
CALL refused('SELECT * FROM chat_messages');
CALL refused('SELECT * FROM user_schedules');
CALL refused('SELECT * FROM friendships');
CALL refused('SELECT * FROM course_reviews');
CALL refused('DELETE FROM chat_rooms');
CALL refused('INSERT INTO course_reviews (course_code) VALUES (''X'')');
RESET ROLE;
SET ROLE authenticated;

-- Signed in without a usable profile key.
SET test.me = '';
CALL changes('SELECT * FROM chat_rooms', 0);
CALL refused('INSERT INTO user_schedules VALUES (''U-A'', 1, 1, ''[]'')');

-- A: friends. B accepts.
SET test.me = 'U-A';
CALL refused('INSERT INTO friendships VALUES (''U-A'', ''U-B'', ''accepted'')');
CALL refused('INSERT INTO friendships VALUES (''U-B'', ''U-A'', ''pending'')');
CALL changes('INSERT INTO friendships VALUES (''U-A'', ''U-B'', ''pending'')', 1);
CALL changes('UPDATE friendships SET status = ''accepted''', 0);
CALL refused(format('INSERT INTO chat_rooms VALUES (%L, ''DM_U-A_U-B'', true, ''U-A'')', room(1)));
SET test.me = 'U-B';
CALL changes('UPDATE friendships SET status = ''accepted'' WHERE requester_id = ''U-A'' AND receiver_id = ''U-B''', 1);
CALL refused('UPDATE friendships SET requester_id = ''U-C''');

-- A: private chat with B, created the way the page does it (insert ... returning).
SET test.me = 'U-A';
CALL refused(format('INSERT INTO chat_rooms VALUES (%L, ''DM_U-B_U-C'', true, ''U-A'')', room(1)));
CALL refused(format('INSERT INTO chat_rooms VALUES (%L, ''DM_U-A_U-B'', false, ''U-A'')', room(1)));
CALL refused(format('INSERT INTO chat_rooms VALUES (%L, ''group'', false, ''U-B'')', room(1)));
CALL changes(format('INSERT INTO chat_rooms VALUES (%L, ''DM_U-A_U-B'', true, ''U-A'') RETURNING *', room(1)), 1);
CALL refused(format('INSERT INTO chat_room_members VALUES (%L, ''U-C'', ''member'', ''joined'')', room(1)));
CALL refused(format('INSERT INTO chat_room_members VALUES (%L, ''U-A'', ''admin'', ''joined'')', room(1)));
CALL changes(format('INSERT INTO chat_room_members VALUES (%1$L, ''U-A'', ''member'', ''joined''), (%1$L, ''U-B'', ''member'', ''joined'')', room(1)), 2);
CALL changes(format('INSERT INTO chat_messages (room_id, sender_id, message) VALUES (%L, ''U-A'', ''hi'')', room(1)), 1);
CALL refused(format('INSERT INTO chat_messages (room_id, sender_id, message) VALUES (%L, ''U-B'', ''fake'')', room(1)));
CALL refused('UPDATE chat_messages SET message = ''edited''');
CALL refused('DELETE FROM chat_messages');
CALL changes('UPDATE chat_rooms SET name = ''x''', 0);

-- A: a private group and a public group.
CALL changes(format('INSERT INTO chat_rooms VALUES (%L, ''private group'', true, ''U-A''), (%L, ''public group'', false, ''U-A'') RETURNING *', room(2), room(3)), 2);
CALL changes(format('INSERT INTO chat_room_members VALUES (%L, ''U-A'', ''admin'', ''joined''), (%L, ''U-A'', ''admin'', ''joined'')', room(2), room(3)), 2);
CALL changes(format('INSERT INTO chat_messages (room_id, sender_id, message) VALUES (%L, ''U-A'', ''secret'')', room(2)), 1);
CALL refused(format('INSERT INTO chat_room_members VALUES (%L, ''U-C'', ''member'', ''joined'')', room(2))); -- not a friend
CALL changes(format('INSERT INTO chat_room_members VALUES (%L, ''U-B'', ''member'', ''joined'')', room(2)), 1); -- a friend

-- C: a stranger.
SET test.me = 'U-C';
CALL changes('SELECT * FROM chat_messages', 0);
CALL changes('SELECT * FROM friendships', 0);
CALL changes('SELECT * FROM user_schedules', 0);
CALL changes('SELECT * FROM chat_room_members', 0);
CALL changes('SELECT * FROM chat_rooms WHERE name LIKE ''DM%''', 0);
CALL changes('SELECT * FROM chat_rooms', 2);
CALL changes('DELETE FROM chat_room_members', 0);
CALL changes('DELETE FROM friendships', 0);
CALL changes('DELETE FROM user_schedules', 0);
CALL changes('UPDATE chat_rooms SET name = ''taken''', 0);
CALL refused('DELETE FROM chat_rooms');
CALL refused('SELECT * FROM chat_join_requests');
CALL refused('TRUNCATE chat_messages');
CALL refused(format('INSERT INTO chat_room_members VALUES (%L, ''U-C'', ''member'', ''joined'')', room(2)));
CALL refused(format('INSERT INTO chat_room_members VALUES (%L, ''U-C'', ''admin'', ''joined'')', room(3)));
CALL refused(format('INSERT INTO chat_room_members VALUES (%L, ''U-C'', ''member'', ''joined'')', room(1)));
CALL refused(format('INSERT INTO chat_messages (room_id, sender_id, message) VALUES (%L, ''U-C'', ''x'')', room(3)));
CALL changes(format('INSERT INTO chat_room_members VALUES (%L, ''U-C'', ''member'', ''joined'') ON CONFLICT (room_id, student_id) DO NOTHING', room(3)), 1);
CALL changes(format('INSERT INTO chat_room_members VALUES (%L, ''U-C'', ''member'', ''joined'') ON CONFLICT (room_id, student_id) DO NOTHING', room(3)), 0);
CALL changes(format('INSERT INTO chat_room_members VALUES (%L, ''U-C'', ''member'', ''pending'')', room(2)), 1);
CALL changes('SELECT * FROM chat_messages', 0); -- pending is not joined
CALL changes('UPDATE chat_room_members SET status = ''joined'' WHERE status = ''pending''', 0);
CALL refused('UPDATE chat_room_members SET role = ''admin''');
CALL refused('SELECT profile_security.are_friends(''U-A'', ''U-B'')');

-- B is a plain member: cannot accept people. A is admin: can.
SET test.me = 'U-B';
CALL changes('UPDATE chat_room_members SET status = ''joined'' WHERE status = ''pending''', 0);
CALL changes('SELECT * FROM chat_messages', 2);
SET test.me = 'U-A';
CALL changes('UPDATE chat_room_members SET status = ''joined'' WHERE status = ''pending''', 1);
CALL changes(format('UPDATE chat_rooms SET name = ''new name'' WHERE id = %L', room(2)), 1);
CALL refused(format('UPDATE chat_rooms SET name = ''DM_U-B_U-C'' WHERE id = %L', room(2)));
SET test.me = 'U-C';
CALL changes('SELECT * FROM chat_messages', 1);
CALL changes('DELETE FROM chat_room_members WHERE student_id = ''U-C''', 2); -- leave both groups

-- Reviews: everyone signed in reads, only the author writes and removes.
SET test.me = 'U-A';
CALL changes('INSERT INTO course_reviews VALUES (''X'', ''U-A'', 5, ''ok'', now())', 1);
CALL refused('INSERT INTO course_reviews VALUES (''X'', ''U-B'', 1, ''fake'', now())');
SET test.me = 'U-B';
CALL changes('SELECT * FROM course_reviews', 1);
CALL changes('DELETE FROM course_reviews', 0);

-- Timetables: saved in place, only by the owner.
CALL changes('UPDATE user_schedules SET course_ids = ''["new"]'' WHERE student_id = ''U-B'' AND year_level = 1 AND semester = 1 RETURNING student_id', 1);
CALL refused('INSERT INTO user_schedules VALUES (''U-A'', 1, 1, ''[]'')');
SET test.me = 'U-A';
CALL changes('SELECT * FROM user_schedules', 0);
CALL changes('INSERT INTO user_schedules VALUES (''U-A'', 1, 1, ''[]'')', 1);

-- Unfriend, then the private chat cannot be entered again until they are friends.
CALL changes('DELETE FROM friendships', 1);
CALL changes(format('DELETE FROM chat_room_members WHERE room_id = %L AND student_id = ''U-A''', room(1)), 1);
CALL refused(format('INSERT INTO chat_room_members VALUES (%L, ''U-A'', ''member'', ''joined'') ON CONFLICT (room_id, student_id) DO NOTHING', room(1)));
-- Group picture: only the admin, only a small JPEG.
RESET ROLE;
CREATE PROCEDURE public.bad_value(sql text) LANGUAGE plpgsql AS $$
BEGIN
    BEGIN
        EXECUTE sql;
    EXCEPTION WHEN check_violation THEN RETURN;
    END;
    RAISE EXCEPTION 'Must be rejected as a bad value: %', sql;
END;
$$;
SET ROLE authenticated;
SET test.me = 'U-B';
CALL changes(format('UPDATE chat_rooms SET room_image = ''data:image/jpeg;base64,AAAA'' WHERE id = %L', room(2)), 0);
CALL refused(format('SELECT public.delete_my_group(%L)', room(2)));
SET test.me = 'U-A';
CALL changes(format('UPDATE chat_rooms SET room_image = ''data:image/jpeg;base64,AAAA'' WHERE id = %L', room(2)), 1);
CALL bad_value(format('UPDATE chat_rooms SET room_image = ''https://example.com/x.png'' WHERE id = %L', room(2)));
CALL bad_value(format('UPDATE chat_rooms SET room_image = ''data:image/jpeg;base64,'' || repeat(''A'', 150000) WHERE id = %L', room(2)));
CALL refused(format('UPDATE chat_rooms SET created_by = ''U-C'' WHERE id = %L', room(2)));
CALL refused(format('SELECT public.delete_my_group(%L)', room(1))); -- a private chat, not a group
CALL refused(format('SELECT public.delete_my_group(%L)', room(5))); -- no such room
SET test.me = 'U-C';
CALL refused(format('SELECT public.delete_my_group(%L)', room(3)));
RESET ROLE;
SELECT format('SELECT public.delete_my_group(%L)', room(3)) AS guest_delete \gset
SET ROLE anon;
CALL refused(:'guest_delete');
RESET ROLE;

-- Group delete: the admin removes the group, its members and its messages; nothing else.
SET ROLE authenticated;
SET test.me = 'U-A';
CALL changes(format('SELECT public.delete_my_group(%L)', room(2)), 1);
RESET ROLE;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM chat_rooms WHERE id = public.room(2))
       OR EXISTS (SELECT 1 FROM chat_room_members WHERE room_id = public.room(2))
       OR EXISTS (SELECT 1 FROM chat_messages WHERE room_id = public.room(2)) THEN
        RAISE EXCEPTION 'Group 2 was not fully deleted';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM chat_rooms WHERE id = public.room(3))
       OR NOT EXISTS (SELECT 1 FROM chat_messages WHERE room_id = public.room(1)) THEN
        RAISE EXCEPTION 'Deleting group 2 touched other rooms';
    END IF;
END;
$$;
SELECT 'community access rules: ok';
