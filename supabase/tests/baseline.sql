-- TEST ONLY. Never run this against a real project.
--
-- The parts of a Supabase project that the migrations assume but do not create,
-- so they can run on a plain postgres:16 container. Used by
-- price-report-review.db.test.mjs, which also lists the migrations it skips.

-- 1. The three API roles. As on Supabase, service_role bypasses RLS.
create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;

-- 2. Supabase grants the API roles everything on new public objects and leaves
--    RLS to do the restricting. Without this, a missing revoke would go unseen.
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;

-- 3. auth.role(), read by two RLS policies.
create schema auth;
grant usage on schema auth to anon, authenticated, service_role;
create function auth.role() returns text language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
  )
$$;

-- 4. phone_call_log was created outside the migration history. These are the
--    columns that process_agent_post_call() and the kickoff route name.
create table public.phone_call_log (
  id bigint generated always as identity primary key,
  pub_id bigint,
  call_sid text,
  transcript text,
  recording_url text,
  parsed_price numeric,
  parsed_beer_type text,
  parsed_confidence text,
  parsed_notes text,
  created_at timestamptz not null default now()
);
alter table public.phone_call_log enable row level security;
