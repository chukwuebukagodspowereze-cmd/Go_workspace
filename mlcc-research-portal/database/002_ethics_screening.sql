begin;

alter table public.mlcc_applications
  add column if not exists ethics_screening jsonb;

create or replace function public.mlcc_claim_ethics_screening(
  application_id_in uuid, object_path_in text, job_in uuid
) returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.mlcc_applications
  set ethics_screening = jsonb_build_object(
    'path', object_path_in, 'job', job_in, 'status', 'processing',
    'attempt', case when ethics_screening->>'path' = object_path_in
      then coalesce((ethics_screening->>'attempt')::int, 0) + 1 else 1 end,
    'startedAt', now()
  )
  where id = application_id_in
    and documents->'ethics'->>'path' = object_path_in
    and (
      ethics_screening->>'path' is distinct from object_path_in
      or (
        (ethics_screening->>'attempt')::int < 3
        and (
          (ethics_screening->>'status' = 'retryable' and (ethics_screening->>'checkedAt')::timestamptz < now() - interval '1 minute')
          or (ethics_screening->>'status' = 'processing' and (ethics_screening->>'startedAt')::timestamptz < now() - interval '2 minutes')
        )
      )
    );
  return found;
end;
$$;

create or replace function public.mlcc_finish_ethics_screening(
  application_id_in uuid, object_path_in text, job_in uuid, result_in jsonb
) returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if coalesce(result_in->>'status', '') not in ('read', 'manual', 'retryable') then
    raise invalid_parameter_value using message = 'Invalid ethics screening result';
  end if;
  update public.mlcc_applications
  set ethics_screening = jsonb_build_object(
    'path', object_path_in, 'status',
    case when result_in->>'status' = 'retryable' and (ethics_screening->>'attempt')::int >= 3 then 'manual' else result_in->>'status' end,
    'reason', result_in->>'reason', 'issuer', result_in->>'issuer',
    'page', result_in->'page', 'excerpt', result_in->>'excerpt',
    'reference', result_in->>'reference', 'attempt', ethics_screening->'attempt', 'checkedAt', now()
  )
  where id = application_id_in
    and documents->'ethics'->>'path' = object_path_in
    and ethics_screening->>'path' = object_path_in
    and ethics_screening->>'job' = job_in::text
    and ethics_screening->>'status' = 'processing';
  return found;
end;
$$;

revoke all on function public.mlcc_claim_ethics_screening(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.mlcc_finish_ethics_screening(uuid, text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.mlcc_claim_ethics_screening(uuid, text, uuid) to service_role;
grant execute on function public.mlcc_finish_ethics_screening(uuid, text, uuid, jsonb) to service_role;

commit;
