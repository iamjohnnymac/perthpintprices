-- Migration: review a price report as one database decision
-- NOT YET APPLIED. Apply manually via the Supabase SQL editor after owner
-- approval, before the app code that calls review_price_report() is deployed.
--
-- Context
-- -------
-- Approving a report used to be five separate requests: read the report, update
-- the pub by slug, read the pub id, insert price_history, mark the report. Any
-- of them could fail alone, and nothing recorded which pub or history row a
-- report produced.
--
-- review_price_report() makes approve and reject one transaction. It locks the
-- report, then the pub (always in that order), refuses unless both are still
-- what the admin was shown, writes, and stores the link on the report.
--
-- The link lives on price_reports, which has no public SELECT policy, and not on
-- price_history, which anyone can read.
--
-- src/lib/priceProvenance.ts derives the source, confidence and checked date the
-- admin is shown. The function works out the same three from the locked report and
-- refuses anything else, so the two must change together; the database proof in
-- supabase/tests compares them.
--
-- Reversible as schema only. Dropping the link columns destroys the only exact
-- record of which report wrote which price_history row, and of the pub before it.
-- Export every populated row first:
--   select id, applied_pub_id, applied_history_id, applied_before
--     from public.price_reports where applied_pub_id is not null;
-- Then:
--   drop function public.review_price_report(uuid, text, bigint, jsonb, jsonb, jsonb, jsonb);
--   drop policy "Review links are written by the server only" on public.price_reports;
--   alter table public.price_reports drop column applied_before,
--     drop column applied_history_id, drop column applied_pub_id;
-- Idempotent: re-running is a no-op.

begin;

alter table public.price_reports
  add column if not exists applied_pub_id bigint references public.pubs(id),
  add column if not exists applied_history_id bigint unique references public.price_history(id),
  add column if not exists applied_before jsonb;

comment on column public.price_reports.applied_pub_id is
  'Pub this report was applied to. Can differ from pub_slug when the admin remapped it. Written only by review_price_report().';
comment on column public.price_reports.applied_history_id is
  'price_history row this approval created. Null for a happy-hour report, which records no history row.';
comment on column public.price_reports.applied_before is
  'The pub before this approval: {"identity": {id, slug, name, suburb}, "fields": {every column the approval overwrote}}.';

-- Anyone may submit a report, so a submitted row must not arrive with a link.
drop policy if exists "Review links are written by the server only" on public.price_reports;
create policy "Review links are written by the server only" on public.price_reports
  as restrictive
  for insert
  to anon, authenticated
  with check (applied_pub_id is null and applied_history_id is null and applied_before is null);

-- p_expected_identity: {id, slug, name, suburb} as the admin saw them.
-- p_expected_before:   the pub columns this approval overwrites, as the admin
--                      saw them. Every key is required; use null for no value.
--                      Regular price: price, price_verified, price_source,
--                      price_confidence, last_verified, price_verified_at,
--                      beer_type, last_updated, updated_at.
--                      Happy hour: happy_hour_price, last_updated, updated_at.
-- p_values:            what to write. Every key is required.
--                      No object may carry a key that is not listed for it.
--                      Regular price: {path: "regular", price, price_source,
--                      price_confidence, checked_at, beer_type}; a null
--                      beer_type clears the pub's beer, because nothing says
--                      the new price is for the old one.
--                      Happy hour: {path: "happy_hour", happy_hour_price}.
-- p_expected_report:   the report as the admin's page loaded it: pub_slug,
--                      report_type, submission_source, reported_price, beer_type,
--                      evidence_text, source_url, observed_at, created_at.
--                      Send what was loaded, never a fresh read of the report:
--                      the comparison is what notices an edit in between.
--
-- Returns jsonb with a "result" of applied, already_applied, rejected, conflict,
-- report_changed, not_found, not_pending or pub_not_found. A malformed call, or a
-- value the report does not support, raises 22023 instead, except that a value
-- Postgres cannot cast to a number, a time or a column's type raises Postgres's
-- own error for that. Only applied and rejected change anything.
create or replace function public.review_price_report(
  p_report_id uuid,
  p_action text,
  p_pub_id bigint default null,
  p_expected_identity jsonb default null,
  p_expected_before jsonb default null,
  p_values jsonb default null,
  p_expected_report jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set timezone = 'UTC'
as $$
declare
  c_identity_keys constant text[] := array['id', 'slug', 'name', 'suburb'];
  c_report_keys constant text[] := array[
    'pub_slug', 'report_type', 'submission_source', 'reported_price', 'beer_type',
    'evidence_text', 'source_url', 'observed_at', 'created_at'
  ];
  -- The first moment src/lib/priceProvenance.ts can read: years have four digits
  -- and there is no year 0. Also rules out '-infinity'.
  c_first_date constant timestamptz := '0001-01-01T00:00:00Z';
  c_text constant text := '[^\u0009-\u000D\u0020\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]';
  v_report public.price_reports%rowtype;
  v_pub public.pubs%rowtype;
  v_expected public.pubs%rowtype;
  v_happy_hour boolean;
  v_field_keys text[];
  v_value_keys text[];
  v_missing text[];
  v_unexpected text[];
  v_price numeric;
  v_submitted_as text;
  v_source text;
  v_confidence text;
  v_checked_at timestamptz;
  v_now timestamptz;
  v_found_identity jsonb;
  v_found_fields jsonb;
  v_expected_fields jsonb;
  v_history_id bigint;
begin
  if p_report_id is null or p_action is null or p_action not in ('approve', 'reject') then
    raise exception 'a report id and an action of approve or reject are required' using errcode = '22023';
  end if;

  select * into v_report from public.price_reports where id = p_report_id for update;
  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  if v_report.status is distinct from 'pending' then
    return jsonb_build_object(
      'result', case
        when p_action = 'approve' and v_report.status = 'verified' and v_report.applied_pub_id = p_pub_id
          then 'already_applied'
        else 'not_pending'
      end,
      'status', v_report.status,
      'report_id', v_report.id,
      'pub_id', v_report.applied_pub_id,
      'history_id', v_report.applied_history_id
    );
  end if;

  if p_action = 'reject' then
    update public.price_reports
    set status = 'rejected', verified_at = clock_timestamp(), verified_by = 'admin'
    where id = v_report.id;
    return jsonb_build_object('result', 'rejected', 'report_id', v_report.id);
  end if;

  if p_pub_id is null
    or jsonb_typeof(p_expected_identity) is distinct from 'object'
    or jsonb_typeof(p_expected_before) is distinct from 'object'
    or jsonb_typeof(p_values) is distinct from 'object'
    or jsonb_typeof(p_expected_report) is distinct from 'object'
  then
    raise exception 'a pub id, the expected identity, the expected before-state, the values and the expected report are required'
      using errcode = '22023';
  end if;

  select array_agg(key order by key) into v_missing
  from unnest(c_report_keys) as key where not p_expected_report ? key;
  if v_missing is not null then
    raise exception 'missing keys: report.%', array_to_string(v_missing, ', report.') using errcode = '22023';
  end if;
  select array_agg(key order by key) into v_unexpected
  from jsonb_object_keys(p_expected_report) as key where key <> all (c_report_keys);
  if v_unexpected is not null then
    raise exception 'unexpected keys: report.%', array_to_string(v_unexpected, ', report.') using errcode = '22023';
  end if;

  -- The approval is of the report the admin read. Everything below is worked out
  -- from the locked row, so it has to be that same report. Text matches exactly
  -- as stored, the price as a number, and a time however its zone is written.
  if p_expected_report - array['reported_price', 'observed_at', 'created_at'] is distinct from jsonb_build_object(
      'pub_slug', v_report.pub_slug,
      'report_type', v_report.report_type,
      'submission_source', v_report.submission_source,
      'beer_type', v_report.beer_type,
      'evidence_text', v_report.evidence_text,
      'source_url', v_report.source_url
    )
    or (p_expected_report->>'reported_price')::numeric is distinct from v_report.reported_price
    or (p_expected_report->>'observed_at')::timestamptz is distinct from v_report.observed_at
    or (p_expected_report->>'created_at')::timestamptz is distinct from v_report.created_at
  then
    return jsonb_build_object('result', 'report_changed', 'report_id', v_report.id);
  end if;

  -- What this report can be approved as. Stale flags and aggregator leads carry
  -- no price that can be published.
  if coalesce(v_report.report_type, '') not in ('price_report', 'happy_hour_report')
    or coalesce(v_report.submission_source, '') in ('stale_flag', 'aggregator_lead')
  then
    raise exception 'this kind of report cannot set a price' using errcode = '22023';
  end if;
  v_happy_hour := v_report.report_type = 'happy_hour_report';
  if v_happy_hour then
    -- updated_at is what tells two decisions on one day apart: the price may be
    -- the same, and last_updated is only a date.
    v_field_keys := array['happy_hour_price', 'last_updated', 'updated_at'];
    v_value_keys := array['path', 'happy_hour_price'];
  else
    v_field_keys := array[
      'price', 'price_verified', 'price_source', 'price_confidence', 'last_verified',
      'price_verified_at', 'beer_type', 'last_updated', 'updated_at'
    ];
    v_value_keys := array['path', 'price', 'price_source', 'price_confidence', 'checked_at', 'beer_type'];
  end if;

  if (p_values->>'path') is distinct from (case when v_happy_hour then 'happy_hour' else 'regular' end) then
    raise exception 'the path does not match the report type' using errcode = '22023';
  end if;

  -- A key left out is a caller that never looked, which is not the same as null.
  select array_agg(needed.label order by needed.label) into v_missing
  from (
    select 'identity.' || key as label from unnest(c_identity_keys) as key where not p_expected_identity ? key
    union all
    select 'before.' || key from unnest(v_field_keys) as key where not p_expected_before ? key
    union all
    select 'values.' || key from unnest(v_value_keys) as key where not p_values ? key
  ) as needed;
  if v_missing is not null then
    raise exception 'missing keys: %', array_to_string(v_missing, ', ') using errcode = '22023';
  end if;

  -- The identity and before-state are merged below, so a key in the wrong object
  -- could replace the one that was meant to be compared.
  select array_agg(extra.label order by extra.label) into v_unexpected
  from (
    select 'identity.' || key as label from jsonb_object_keys(p_expected_identity) as key where key <> all (c_identity_keys)
    union all
    select 'before.' || key from jsonb_object_keys(p_expected_before) as key where key <> all (v_field_keys)
    union all
    select 'values.' || key from jsonb_object_keys(p_values) as key where key <> all (v_value_keys)
  ) as extra;
  if v_unexpected is not null then
    raise exception 'unexpected keys: %', array_to_string(v_unexpected, ', ') using errcode = '22023';
  end if;

  v_price := (case when v_happy_hour then p_values->>'happy_hour_price' else p_values->>'price' end)::numeric;
  if v_price is null or scale(trim_scale(v_price)) > 2 or v_price is distinct from v_report.reported_price then
    raise exception 'the price must be exactly the reported price, to the cent' using errcode = '22023';
  end if;

  select * into v_pub from public.pubs where id = p_pub_id for update;
  if not found then
    return jsonb_build_object('result', 'pub_not_found', 'report_id', v_report.id);
  end if;

  -- Read the clock after both locks, so waiting cannot date the write early.
  v_now := clock_timestamp();

  if not v_happy_hour then
    -- The one source and confidence this report supports, as
    -- src/lib/priceProvenance.ts derives them. Reports from before
    -- submission_source existed say what they were in their notes.
    v_submitted_as := coalesce(
      v_report.submission_source,
      case when strpos(lower(v_report.notes), 'menu scan') > 0 then 'menu_scan' else 'manual' end
    );
    v_source := case
      when v_submitted_as in ('official_menu', 'venue_submission', 'menu_scan') then v_submitted_as
      else 'crowdsourced'
    end;
    -- c_text finds a character that JavaScript's trim() would keep.
    v_confidence := case
      when v_submitted_as = 'official_menu' and v_report.evidence_text ~ c_text and v_report.source_url ~ c_text then 'high'
      when v_submitted_as = 'menu_scan' then 'low'
      when v_submitted_as = 'community_bounty' and v_report.evidence_text ~ c_text then 'medium'
      when v_submitted_as = 'community_bounty' then 'low'
      else 'medium'
    end;
    if p_values->>'price_source' is distinct from v_source then
      raise exception 'the source does not match the report' using errcode = '22023';
    end if;
    if p_values->>'price_confidence' is distinct from v_confidence then
      raise exception 'the confidence does not match the report' using errcode = '22023';
    end if;
    if nullif(p_values->>'beer_type', '') is distinct from nullif(v_report.beer_type, '') then
      raise exception 'the beer does not match the report' using errcode = '22023';
    end if;

    -- The one checked date this report supports: when an official menu was read, if
    -- that is recorded, readable and no later than the report's arrival, otherwise
    -- the arrival.
    v_checked_at := case
      when v_report.submission_source = 'official_menu'
        and v_report.observed_at >= c_first_date
        and v_report.observed_at <= v_report.created_at
      then v_report.observed_at
      else v_report.created_at
    end;
    if v_report.created_at is null
      or v_report.created_at < c_first_date
      or v_report.created_at > v_now
      or (p_values->>'checked_at')::timestamptz is distinct from v_checked_at
    then
      raise exception 'the checked date is not one this report supports' using errcode = '22023';
    end if;
  end if;

  -- Cast what the admin saw to the column types, then compare as values: 9 is
  -- 9.00, and a timestamp matches however its zone is written.
  v_expected := jsonb_populate_record(null::public.pubs, p_expected_before || p_expected_identity);
  select jsonb_object_agg(key, to_jsonb(v_pub)->key) into v_found_identity from unnest(c_identity_keys) as key;
  select jsonb_object_agg(key, to_jsonb(v_pub)->key) into v_found_fields from unnest(v_field_keys) as key;
  select jsonb_object_agg(key, to_jsonb(v_expected)->key) into v_expected_fields
  from unnest(c_identity_keys || v_field_keys) as key;
  if v_expected_fields is distinct from (v_found_identity || v_found_fields)
    -- The column cast rounds a price to the cent; the comparison must not.
    or (p_expected_before->>'price')::numeric is distinct from v_expected.price
    or (p_expected_before->>'happy_hour_price')::numeric is distinct from v_expected.happy_hour_price
  then
    return jsonb_build_object(
      'result', 'conflict',
      'report_id', v_report.id,
      'found', jsonb_build_object('identity', v_found_identity, 'fields', v_found_fields)
    );
  end if;

  if v_happy_hour then
    update public.pubs
    set happy_hour_price = v_price, last_updated = v_now, updated_at = v_now
    where id = v_pub.id;
  else
    update public.pubs
    set price = v_price,
        -- The switch that shows a price on the site; trust is source and confidence.
        price_verified = true,
        price_source = v_source,
        price_confidence = v_confidence,
        last_verified = v_checked_at,
        price_verified_at = v_checked_at,
        beer_type = nullif(v_report.beer_type, ''),
        last_updated = v_now,
        updated_at = v_now
    where id = v_pub.id;

    insert into public.price_history (pub_id, price, change_type, source, changed_at, verified_at, confidence)
    values (v_pub.id, v_price, 'update', v_source, v_now, v_checked_at, v_confidence)
    returning id into v_history_id;
  end if;

  update public.price_reports
  set status = 'verified',
      verified_at = v_now,
      verified_by = 'admin',
      applied_pub_id = v_pub.id,
      applied_history_id = v_history_id,
      applied_before = jsonb_build_object('identity', v_found_identity, 'fields', v_found_fields)
  where id = v_report.id;

  return jsonb_build_object(
    'result', 'applied',
    'report_id', v_report.id,
    'pub_id', v_pub.id,
    'history_id', v_history_id,
    'pub_slug', v_pub.slug,
    'pub_suburb', v_pub.suburb,
    'checked_at', v_checked_at
  );
end;
$$;

revoke all on function public.review_price_report(uuid, text, bigint, jsonb, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.review_price_report(uuid, text, bigint, jsonb, jsonb, jsonb, jsonb) to service_role;

commit;

-- Verify in the SQL editor (expect false, false, true, and one row):
--   select has_function_privilege(r, 'public.review_price_report(uuid,text,bigint,jsonb,jsonb,jsonb,jsonb)', 'execute')
--     from unnest(array['anon', 'authenticated', 'service_role']) as r;
--   select policyname from pg_policies where tablename = 'price_reports' and permissive = 'RESTRICTIVE';
