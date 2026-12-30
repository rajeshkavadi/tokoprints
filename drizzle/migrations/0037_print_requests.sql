-- Customer-supplied design files and photo-to-model requests.
-- Customers never touch this table or bucket directly: every read and write goes
-- through authenticated server functions that check ownership.
-- The private "print-files" storage bucket (30 MB file limit) must exist first.
CREATE TABLE public.print_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES public.profiles(id),
 kind text NOT NULL CHECK (kind IN ('stl','photos')),
 subject text CHECK (subject IN ('object','person')),
 state text NOT NULL DEFAULT 'uploading' CHECK (state IN ('uploading','generating','ready','failed','submitted','deleted')),
 photo_paths text[] NOT NULL DEFAULT '{}' CHECK (cardinality(photo_paths) <= 4),
 model_path text,
 -- Bounding box [x,y,z] of the stored file in its own units; size * print_scale = printed millimetres.
 model_size double precision[] CHECK (model_size IS NULL OR cardinality(model_size) = 3),
 print_scale double precision CHECK (print_scale > 0),
 watertight boolean,
 provider_task_id text,
 -- Paid generations. A deleted request keeps this for a day so deleting cannot reset the spending limit.
 attempts integer NOT NULL DEFAULT 0,
 generation_started_at timestamptz,
 error text,
 consent_at timestamptz,
 full_name text CHECK (char_length(full_name) BETWEEN 1 AND 100),
 phone text CHECK (char_length(phone) BETWEEN 10 AND 20),
 email text CHECK (char_length(email) BETWEEN 3 AND 254),
 description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
 review_status text NOT NULL DEFAULT 'new' CHECK (review_status IN ('new','contacted','declined')),
 created_at timestamptz NOT NULL DEFAULT now(),
 submitted_at timestamptz,
 CHECK (kind = 'stl' OR subject IS NOT NULL),
 CHECK (state <> 'generating' OR consent_at IS NOT NULL),
 CHECK (state <> 'submitted' OR (
   full_name IS NOT NULL AND phone IS NOT NULL AND email IS NOT NULL AND model_path IS NOT NULL
   AND model_size IS NOT NULL AND print_scale IS NOT NULL AND submitted_at IS NOT NULL))
);
GRANT SELECT, UPDATE ON public.print_requests TO authenticated;
GRANT ALL ON public.print_requests TO service_role;
ALTER TABLE public.print_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins read print requests" ON public.print_requests FOR SELECT TO authenticated USING ((select public.has_role((select auth.uid()), 'admin')));
CREATE POLICY "Admins update print requests" ON public.print_requests FOR UPDATE TO authenticated USING ((select public.has_role((select auth.uid()), 'admin'))) WITH CHECK ((select public.has_role((select auth.uid()), 'admin')));
CREATE INDEX print_requests_user_created_idx ON public.print_requests(user_id, created_at DESC);
CREATE INDEX print_requests_submitted_idx ON public.print_requests(submitted_at DESC) WHERE state = 'submitted';
CREATE INDEX print_requests_generation_idx ON public.print_requests(generation_started_at) WHERE generation_started_at IS NOT NULL;
CREATE POLICY "Admins read private print files" ON storage.objects FOR SELECT TO authenticated USING (bucket_id = 'print-files' AND (select public.has_role((select auth.uid()), 'admin')));
