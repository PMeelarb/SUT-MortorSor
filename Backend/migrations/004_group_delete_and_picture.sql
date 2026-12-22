-- Lets a group admin delete the group and change its picture.
-- Run once, after 003, in the Supabase project that holds the web logins (auth.users).
-- All or nothing: it runs in one transaction. No row is changed or deleted while it runs.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $check$
DECLARE
    blocker record;
BEGIN
    IF to_regprocedure('profile_security.my_rooms(boolean)') IS NULL THEN
        RAISE EXCEPTION 'profile_security.my_rooms(boolean) is missing: run 003_community_access_rules.sql first';
    END IF;
    IF to_regprocedure('public.delete_my_group(' || format_type(
           (SELECT atttypid FROM pg_attribute WHERE attrelid = 'public.chat_rooms'::regclass AND attname = 'id'), NULL) || ')') IS NOT NULL THEN
        RAISE EXCEPTION 'public.delete_my_group already exists; this migration has already run';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.chat_rooms'::regclass
                   AND attname = 'room_image' AND NOT attisdropped AND atttypid = 'text'::regtype) THEN
        RAISE EXCEPTION 'public.chat_rooms.room_image (text) is missing';
    END IF;
    -- Pictures are small JPEGs made by the page. Anything else already stored needs a look first.
    IF EXISTS (SELECT 1 FROM public.chat_rooms WHERE room_image IS NOT NULL
               AND (room_image NOT LIKE 'data:image/jpeg;base64,%' OR length(room_image) > 150000)) THEN
        RAISE EXCEPTION 'Some chat_rooms.room_image values are not small JPEG data; review them first';
    END IF;
    -- Deleting a group removes its messages and members first. Any other table that points at
    -- a room and would block the delete must be looked at before this goes in.
    FOR blocker IN
        SELECT c.conrelid::regclass AS from_table, c.conname
        FROM pg_constraint c
        WHERE c.contype = 'f' AND c.confrelid = 'public.chat_rooms'::regclass
          AND c.conrelid NOT IN ('public.chat_messages'::regclass, 'public.chat_room_members'::regclass)
          AND c.confdeltype NOT IN ('c', 'n', 'd')
    LOOP
        RAISE EXCEPTION 'Table % (constraint %) points at chat_rooms and would block deleting a group',
            blocker.from_table, blocker.conname;
    END LOOP;
END;
$check$;

ALTER TABLE public.chat_rooms ADD CONSTRAINT chat_rooms_room_image_small_jpeg
    CHECK (room_image IS NULL OR (room_image LIKE 'data:image/jpeg;base64,%' AND length(room_image) <= 150000));

-- The existing rule chat_rooms_rename already limits updates to the group's admins
-- and keeps private chats (DM_...) out.
GRANT UPDATE (room_image) ON public.chat_rooms TO authenticated;

DO $create$
DECLARE
    room_type text := format_type(
        (SELECT atttypid FROM pg_attribute WHERE attrelid = 'public.chat_rooms'::regclass AND attname = 'id'), NULL);
BEGIN
    -- The room id type comes from the table, so the function is built with it.
    EXECUTE format($fn$
        CREATE FUNCTION public.delete_my_group(target_room %1$s)
        RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $body$
        BEGIN
            PERFORM 1 FROM public.chat_rooms r WHERE r.id = target_room AND r.name NOT LIKE 'DM\_%%' FOR UPDATE;
            IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM profile_security.my_rooms(true) mine WHERE mine = target_room) THEN
                RAISE EXCEPTION 'Only an admin of this group can delete it' USING ERRCODE = '42501';
            END IF;
            DELETE FROM public.chat_messages WHERE room_id = target_room;
            DELETE FROM public.chat_room_members WHERE room_id = target_room;
            DELETE FROM public.chat_rooms WHERE id = target_room;
        END;
        $body$;
    $fn$, room_type);
    EXECUTE format('REVOKE ALL ON FUNCTION public.delete_my_group(%s) FROM PUBLIC, anon, authenticated', room_type);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.delete_my_group(%s) TO authenticated', room_type);
END;
$create$;

DO $verify$
BEGIN
    IF has_column_privilege('anon', 'public.chat_rooms', 'room_image', 'UPDATE')
       OR has_function_privilege('anon', 'public.delete_my_group'::regproc, 'EXECUTE') THEN
        RAISE EXCEPTION 'Guests can still change groups; review inherited grants';
    END IF;
END;
$verify$;

COMMIT;
