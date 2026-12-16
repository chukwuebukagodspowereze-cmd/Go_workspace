begin;

create table if not exists public.mlcc_staff (
  email text not null check (length(email) <= 254 and email = lower(email)),
  role text not null check (role in (
    'consultant', 'director', 'coordinator', 'senior_research_associate', 'portal_manager', 'data_manager'
  )),
  name text not null check (length(name) between 1 and 120),
  greeting text not null check (length(greeting) between 1 and 80),
  consultant_id text,
  active boolean not null default true,
  updated_at timestamptz not null default now(),
  primary key (email, role),
  check ((role = 'consultant') = (consultant_id is not null))
);

create unique index if not exists mlcc_one_active_consultant
  on public.mlcc_staff (consultant_id) where active and consultant_id is not null;

create table if not exists public.mlcc_applications (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id),
  reference text unique,
  status text not null default 'Draft' check (status in ('Draft', 'Submitted', 'Under review', 'Approved')),
  form jsonb not null,
  documents jsonb not null default '{}',
  assigned_consultant text,
  collaboration_responses jsonb not null default '{}',
  review_note text,
  review_at timestamptz,
  submitted_at timestamptz,
  approved_at timestamptz,
  updated_at timestamptz not null default now(),
  version integer not null default 1
);

create unique index if not exists mlcc_one_active_draft on public.mlcc_applications (owner_id) where status = 'Draft';
create index if not exists mlcc_applications_owner on public.mlcc_applications (owner_id, updated_at desc);
create index if not exists mlcc_applications_submission on public.mlcc_applications (submitted_at desc) where status <> 'Draft';

create table if not exists public.mlcc_access_log (
  id bigint generated always as identity primary key,
  actor_id uuid references auth.users(id),
  action text not null,
  application_id uuid references public.mlcc_applications(id) on delete set null,
  details jsonb not null default '{}',
  recorded_at timestamptz not null default now()
);

alter table public.mlcc_staff enable row level security;
alter table public.mlcc_applications enable row level security;
alter table public.mlcc_access_log enable row level security;
revoke all on public.mlcc_staff, public.mlcc_applications, public.mlcc_access_log from public, anon, authenticated;
grant select, insert, update on public.mlcc_staff to service_role;
grant select, insert, update, delete on public.mlcc_applications to service_role;
grant select, insert on public.mlcc_access_log to service_role;
grant usage, select on sequence public.mlcc_access_log_id_seq to service_role;

create or replace function public.mlcc_change_access(
  actor_id_in uuid, actor_email_in text, account_in jsonb
) returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.mlcc_staff where email = actor_email_in and role = 'portal_manager' and active
  ) or account_in->>'email' = actor_email_in then
    raise insufficient_privilege using message = 'Staff access change is not allowed';
  end if;

  insert into public.mlcc_staff (email, role, name, greeting, consultant_id, active)
  values (
    account_in->>'email', account_in->>'role', account_in->>'name', account_in->>'greeting',
    account_in->>'consultant_id', (account_in->>'active')::boolean
  )
  on conflict (email, role) do update set
    name = excluded.name, greeting = excluded.greeting, consultant_id = excluded.consultant_id,
    active = excluded.active, updated_at = now();

  insert into public.mlcc_access_log (actor_id, action, details)
    values (actor_id_in, 'staff_access_updated', jsonb_build_object(
      'email', account_in->>'email', 'role', account_in->>'role', 'active', account_in->'active'
    ));
end;
$$;

create or replace function public.mlcc_office_decision(
  actor_id_in uuid, actor_email_in text, actor_role_in text, application_id_in uuid,
  version_in integer, action_in text, consultant_id_in text
) returns setof public.mlcc_applications
language plpgsql
security invoker
set search_path = ''
as $$
declare
  changed public.mlcc_applications;
begin
  if actor_role_in not in ('director', 'coordinator') or not exists (
    select 1 from public.mlcc_staff where email = actor_email_in and role = actor_role_in and active
  ) then
    raise insufficient_privilege using message = 'Application decision is not allowed';
  end if;

  if action_in = 'assign' and exists (
    select 1 from public.mlcc_staff where consultant_id = consultant_id_in and role = 'consultant' and active
  ) then
    update public.mlcc_applications set assigned_consultant = consultant_id_in,
      status = 'Under review', review_note = null, review_at = null,
      updated_at = now(), version = version + 1
      where id = application_id_in and version = version_in and status in ('Submitted', 'Under review')
      returning * into changed;
  elsif action_in = 'approve' then
    update public.mlcc_applications set status = 'Approved', approved_at = now(),
      updated_at = now(), version = version + 1
      where id = application_id_in and version = version_in and status in ('Submitted', 'Under review')
      returning * into changed;
  end if;

  if changed.id is not null then
    insert into public.mlcc_access_log (actor_id, action, application_id, details)
      values (actor_id_in, action_in, changed.id, jsonb_build_object('consultant', consultant_id_in));
    return next changed;
  end if;
end;
$$;

revoke all on function public.mlcc_change_access(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.mlcc_office_decision(uuid, text, text, uuid, integer, text, text) from public, anon, authenticated;
grant execute on function public.mlcc_change_access(uuid, text, jsonb) to service_role;
grant execute on function public.mlcc_office_decision(uuid, text, text, uuid, integer, text, text) to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('mlcc-documents', 'mlcc-documents', false, 10485760,
  array['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'image/png', 'image/jpeg'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

commit;
