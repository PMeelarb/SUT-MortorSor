-- AI chat history: one row per chat topic (thread), one row per message.
-- Run once in the Supabase project that holds the web logins (auth.users),
-- not in the academic mirror project. All or nothing: it runs in one transaction.
BEGIN;

-- One chat topic. The title is set by the Backend from the first question.
-- context keeps the last academic scope (faculty, major, year, term) so an old
-- topic can carry on where it stopped.
CREATE TABLE public.ai_chat_threads (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users (id) ON DELETE CASCADE,
    title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 80),
    context jsonb NOT NULL DEFAULT '{}'::jsonb
        CHECK (jsonb_typeof(context) = 'object' AND pg_column_size(context) <= 4096),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, user_id)
);

CREATE INDEX ai_chat_threads_user_recent ON public.ai_chat_threads (user_id, updated_at DESC);

-- Messages in a topic, oldest first by id. details holds what the page needs to
-- redraw an AI reply (course cards and sources); it is never sent to the model.
-- The composite key makes a message belong to a topic of the same user.
CREATE TABLE public.ai_chat_messages (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    thread_id uuid NOT NULL,
    user_id uuid NOT NULL DEFAULT auth.uid(),
    role text NOT NULL CHECK (role IN ('user', 'assistant')),
    content text NOT NULL CHECK (length(content) BETWEEN 1 AND 8000),
    details jsonb CHECK (details IS NULL
        OR (jsonb_typeof(details) = 'object' AND pg_column_size(details) <= 65536)),
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (thread_id, user_id) REFERENCES public.ai_chat_threads (id, user_id) ON DELETE CASCADE
);

CREATE INDEX ai_chat_messages_thread ON public.ai_chat_messages (thread_id, id);

-- Each signed-in (non-anonymous) user sees and changes only their own rows.
ALTER TABLE public.ai_chat_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_chat_messages ENABLE ROW LEVEL SECURITY;

CREATE POLICY ai_chat_threads_owner ON public.ai_chat_threads
    FOR ALL TO authenticated
    USING (user_id = (SELECT auth.uid()) AND (SELECT auth.jwt()->>'is_anonymous') IS DISTINCT FROM 'true')
    WITH CHECK (user_id = (SELECT auth.uid()) AND (SELECT auth.jwt()->>'is_anonymous') IS DISTINCT FROM 'true');

CREATE POLICY ai_chat_messages_owner ON public.ai_chat_messages
    FOR ALL TO authenticated
    USING (user_id = (SELECT auth.uid()) AND (SELECT auth.jwt()->>'is_anonymous') IS DISTINCT FROM 'true')
    WITH CHECK (user_id = (SELECT auth.uid()) AND (SELECT auth.jwt()->>'is_anonymous') IS DISTINCT FROM 'true');

-- Topics: read, create, rename / move to top, delete. Messages: read and add only;
-- they go away when their topic is deleted.
REVOKE ALL ON public.ai_chat_threads, public.ai_chat_messages FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, DELETE ON public.ai_chat_threads TO authenticated;
GRANT UPDATE (title, context, updated_at) ON public.ai_chat_threads TO authenticated;
GRANT SELECT, INSERT ON public.ai_chat_messages TO authenticated;

COMMIT;
