-- Access rules for groups, chat, friends, reviews and saved timetables.
-- Run once in the Supabase project that holds the web logins (auth.users),
-- not in the academic mirror project. All or nothing: it runs in one transaction.
-- It changes rules only. No row is changed or deleted.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $check$
DECLARE
    target text;
BEGIN
    IF to_regprocedure('profile_security.current_profile_key()') IS NULL THEN
        RAISE EXCEPTION 'profile_security.current_profile_key() is missing: wrong project, or self-service profiles are not installed';
    END IF;
    FOREACH target IN ARRAY ARRAY['chat_rooms', 'chat_room_members', 'chat_messages', 'chat_join_requests',
                                  'friendships', 'course_reviews', 'user_schedules'] LOOP
        IF to_regclass('public.' || target) IS NULL THEN
            RAISE EXCEPTION 'Table public.% is missing', target;
        END IF;
        IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = target) THEN
            RAISE EXCEPTION 'Table public.% already has access rules; review them first', target;
        END IF;
    END LOOP;

    -- The page joins a group with ON CONFLICT (room_id, student_id), which needs this key.
    IF NOT EXISTS (
        SELECT 1 FROM pg_index i
        WHERE i.indrelid = 'public.chat_room_members'::regclass AND i.indisunique AND i.indpred IS NULL
          AND i.indnkeyatts = 2 AND i.indexprs IS NULL
          AND (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_attribute a
               WHERE a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)) = ARRAY['room_id', 'student_id']
    ) THEN
        CREATE UNIQUE INDEX chat_room_members_room_student_uq ON public.chat_room_members (room_id, student_id);
    END IF;
END;
$check$;

-- These helpers read the tables as their owner, so a rule on a table can look at that
-- same table. Each one answers only about the signed-in student.

CREATE FUNCTION profile_security.are_friends(first_key text, second_key text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.friendships f
        WHERE f.status = 'accepted'
          AND ((f.requester_id = first_key AND f.receiver_id = second_key)
            OR (f.requester_id = second_key AND f.receiver_id = first_key))
    );
$$;

-- Rooms the student has joined, or only the ones they run.
CREATE FUNCTION profile_security.my_rooms(admin_only boolean)
RETURNS SETOF public.chat_room_members.room_id%TYPE
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
    SELECT m.room_id FROM public.chat_room_members m
    WHERE m.student_id = profile_security.current_profile_key()
      AND m.status = 'joined' AND (NOT admin_only OR m.role = 'admin');
$$;

-- A private chat between two friends is named DM_<key>_<key>, keys in byte order.
CREATE FUNCTION profile_security.is_my_new_dm(room_name text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
    SELECT coalesce((
        SELECT profile_security.current_profile_key() IN (k.a, k.b)
           AND room_name = 'DM_' || k.a || '_' || k.b AND k.a COLLATE "C" < k.b COLLATE "C"
           AND profile_security.are_friends(k.a, k.b)
        FROM (SELECT split_part(room_name, '_', 2) AS a, split_part(room_name, '_', 3) AS b) k
    ), false);
$$;

CREATE FUNCTION profile_security.can_add_member(
    target_room public.chat_room_members.room_id%TYPE, target_student text, new_role text, new_status text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    me text := profile_security.current_profile_key();
    room record;
BEGIN
    SELECT r.name, r.is_private, r.created_by INTO room FROM public.chat_rooms r WHERE r.id = target_room;
    IF me IS NULL OR NOT FOUND THEN
        RETURN false;
    END IF;
    IF room.name LIKE 'DM\_%' THEN
        RETURN coalesce(new_role = 'member' AND new_status = 'joined' AND room.is_private
            AND target_student IN (split_part(room.name, '_', 2), split_part(room.name, '_', 3))
            AND profile_security.is_my_new_dm(room.name), false);
    END IF;
    IF target_student = me THEN
        -- The creator starts as admin. Others join a public group, or ask to join a private one.
        RETURN coalesce((room.created_by = me AND new_role = 'admin' AND new_status = 'joined')
            OR (new_role = 'member'
                AND new_status = CASE WHEN room.is_private IS FALSE THEN 'joined' ELSE 'pending' END), false);
    END IF;
    -- A member may bring in an accepted friend.
    RETURN coalesce(new_role = 'member' AND new_status = 'joined'
        AND target_room IN (SELECT profile_security.my_rooms(false))
        AND profile_security.are_friends(me, target_student), false);
END;
$$;

REVOKE ALL ON FUNCTION profile_security.are_friends(text, text),
    profile_security.my_rooms(boolean), profile_security.is_my_new_dm(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION profile_security.my_rooms(boolean), profile_security.is_my_new_dm(text) TO authenticated;
DO $grant$
BEGIN
    -- The room type comes from the table, so look the signature up.
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', 'profile_security.can_add_member'::regproc::oid::regprocedure);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', 'profile_security.can_add_member'::regproc::oid::regprocedure);
END;
$grant$;

-- Close everything, then open only what the page uses.
REVOKE ALL ON public.chat_rooms, public.chat_room_members, public.chat_messages, public.chat_join_requests,
    public.friendships, public.course_reviews, public.user_schedules FROM PUBLIC, anon, authenticated;

ALTER TABLE public.chat_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_room_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_join_requests ENABLE ROW LEVEL SECURITY; -- not used by the page: stays closed
ALTER TABLE public.friendships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_schedules ENABLE ROW LEVEL SECURITY;

GRANT SELECT ON public.chat_rooms, public.chat_room_members, public.chat_messages,
    public.friendships, public.course_reviews, public.user_schedules TO authenticated;
GRANT INSERT ON public.chat_rooms, public.chat_room_members, public.friendships,
    public.course_reviews, public.user_schedules TO authenticated;
GRANT INSERT (room_id, sender_id, message) ON public.chat_messages TO authenticated;
GRANT UPDATE (name) ON public.chat_rooms TO authenticated;
GRANT UPDATE (status) ON public.chat_room_members, public.friendships TO authenticated;
GRANT UPDATE (course_ids) ON public.user_schedules TO authenticated;
GRANT DELETE ON public.chat_room_members, public.friendships, public.course_reviews, public.user_schedules TO authenticated;

-- Groups can be found by name. A private chat is visible only to its two people.
CREATE POLICY chat_rooms_read ON public.chat_rooms FOR SELECT TO authenticated
    USING ((SELECT profile_security.current_profile_key()) IS NOT NULL
        AND (name NOT LIKE 'DM\_%'
            OR (SELECT profile_security.current_profile_key()) IN (split_part(name, '_', 2), split_part(name, '_', 3))));
CREATE POLICY chat_rooms_create ON public.chat_rooms FOR INSERT TO authenticated
    WITH CHECK (created_by = (SELECT profile_security.current_profile_key())
        AND (name NOT LIKE 'DM\_%' OR (is_private AND profile_security.is_my_new_dm(name))));
CREATE POLICY chat_rooms_rename ON public.chat_rooms FOR UPDATE TO authenticated
    USING (name NOT LIKE 'DM\_%' AND id IN (SELECT profile_security.my_rooms(true)))
    WITH CHECK (name NOT LIKE 'DM\_%');

CREATE POLICY chat_room_members_read ON public.chat_room_members FOR SELECT TO authenticated
    USING (student_id = (SELECT profile_security.current_profile_key())
        OR room_id IN (SELECT profile_security.my_rooms(false)));
CREATE POLICY chat_room_members_add ON public.chat_room_members FOR INSERT TO authenticated
    WITH CHECK (profile_security.can_add_member(room_id, student_id, role, status));
CREATE POLICY chat_room_members_accept ON public.chat_room_members FOR UPDATE TO authenticated
    USING (room_id IN (SELECT profile_security.my_rooms(true))) WITH CHECK (status = 'joined');
CREATE POLICY chat_room_members_remove ON public.chat_room_members FOR DELETE TO authenticated
    USING (student_id = (SELECT profile_security.current_profile_key())
        OR room_id IN (SELECT profile_security.my_rooms(true)));

CREATE POLICY chat_messages_read ON public.chat_messages FOR SELECT TO authenticated
    USING (room_id IN (SELECT profile_security.my_rooms(false)));
CREATE POLICY chat_messages_send ON public.chat_messages FOR INSERT TO authenticated
    WITH CHECK (sender_id = (SELECT profile_security.current_profile_key())
        AND room_id IN (SELECT profile_security.my_rooms(false)));

CREATE POLICY friendships_read ON public.friendships FOR SELECT TO authenticated
    USING ((SELECT profile_security.current_profile_key()) IN (requester_id, receiver_id));
CREATE POLICY friendships_ask ON public.friendships FOR INSERT TO authenticated
    WITH CHECK (requester_id = (SELECT profile_security.current_profile_key())
        AND receiver_id <> requester_id AND status = 'pending');
CREATE POLICY friendships_accept ON public.friendships FOR UPDATE TO authenticated
    USING (receiver_id = (SELECT profile_security.current_profile_key())) WITH CHECK (status = 'accepted');
CREATE POLICY friendships_remove ON public.friendships FOR DELETE TO authenticated
    USING ((SELECT profile_security.current_profile_key()) IN (requester_id, receiver_id));

CREATE POLICY course_reviews_read ON public.course_reviews FOR SELECT TO authenticated
    USING ((SELECT profile_security.current_profile_key()) IS NOT NULL);
CREATE POLICY course_reviews_write ON public.course_reviews FOR INSERT TO authenticated
    WITH CHECK (student_id = (SELECT profile_security.current_profile_key()));
CREATE POLICY course_reviews_remove ON public.course_reviews FOR DELETE TO authenticated
    USING (student_id = (SELECT profile_security.current_profile_key()));

CREATE POLICY user_schedules_owner ON public.user_schedules FOR ALL TO authenticated
    USING (student_id = (SELECT profile_security.current_profile_key()))
    WITH CHECK (student_id = (SELECT profile_security.current_profile_key()));

DO $verify$
DECLARE
    target regclass;
BEGIN
    FOREACH target IN ARRAY ARRAY['public.chat_rooms', 'public.chat_room_members', 'public.chat_messages',
        'public.chat_join_requests', 'public.friendships', 'public.course_reviews', 'public.user_schedules']::regclass[] LOOP
        IF has_any_column_privilege('anon', target, 'SELECT,INSERT,UPDATE') OR has_table_privilege('anon', target, 'DELETE,TRUNCATE')
           OR has_table_privilege('authenticated', target, 'TRUNCATE')
           OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = target) THEN
            RAISE EXCEPTION 'Table % is still open; review inherited grants', target;
        END IF;
    END LOOP;
END;
$verify$;

COMMIT;
