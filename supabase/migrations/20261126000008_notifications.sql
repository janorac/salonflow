-- Faza 7: outbox worker hardening.
--  * claim tokens: only the worker that currently holds a row may mark it sent/failed
--  * stale or obsolete messages are never sent (cancelled/moved appointment, reminder < 30 min before start)
--  * explicit retry/permanent failure, capped exponential backoff, attempts never exceed max_attempts
--  * the cancel token is removed from the payload as soon as the row reaches a final state
--  * salon staff can no longer read the payload (it may contain a customer's cancel token)

alter table public.notification_outbox
  add column claim_token uuid,
  add column last_attempt_at timestamptz;

create index notification_outbox_processing_idx on public.notification_outbox(locked_at)
  where status = 'processing';

-- ---------------------------------------------------------------------------
-- Column privileges: payload is service_role only
-- ---------------------------------------------------------------------------
revoke select on public.notification_outbox from authenticated;
grant select (id, salon_id, appointment_id, channel, status, recipient, template_key, scheduled_at,
              sent_at, attempts, max_attempts, provider_message_id, error_message, created_at,
              last_attempt_at)
  on public.notification_outbox to authenticated;
grant select, update on public.notification_outbox to service_role;

-- ---------------------------------------------------------------------------
-- Worker functions (replace the Phase 2 versions)
-- ---------------------------------------------------------------------------
drop function if exists public.claim_notifications(integer);
drop function if exists public.mark_notification_sent(uuid, text);
drop function if exists public.mark_notification_failed(uuid, text);

-- Why a message is no longer worth sending (null = still valid).
create or replace function public._notification_obsolete_reason(
  p_template text, p_payload jsonb, p_status public.appointment_status, p_start_at timestamptz
)
returns text
language sql
stable -- uses now(): must not be immutable
set search_path = ''
as $$
  select case
    when p_template not in ('booking_confirmed', 'booking_rescheduled', 'reminder') then null
    when p_status not in ('confirmed', 'in_progress') then 'obsolete: appointment no longer active'
    when nullif(p_payload->>'startAt', '') is not null
         and (p_payload->>'startAt')::timestamptz <> p_start_at then 'obsolete: appointment moved'
    when p_template = 'reminder' and p_start_at <= now() + interval '30 minutes' then 'obsolete: less than 30 minutes before start'
    when p_start_at <= now() then 'obsolete: appointment already started'
    else null
  end;
$$;

create or replace function public.claim_notifications(
  p_limit integer,
  p_channels public.notification_channel[],
  p_lock_seconds integer default 300
)
returns setof public.notification_outbox
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_limit is null or p_limit < 1 or p_limit > 100 or p_lock_seconds is null or p_lock_seconds < 30 then
    raise exception 'Neveljavni parametri.' using errcode = 'SF422';
  end if;

  -- 1. a worker died while holding a row that has no attempts left -> final failure
  update public.notification_outbox
     set status = 'failed', locked_at = null, claim_token = null, payload = payload - 'cancelToken',
         error_message = coalesce(error_message || ' | ', '') || 'worker did not finish the last attempt'
   where status = 'processing'
     and locked_at < now() - make_interval(secs => p_lock_seconds)
     and attempts >= max_attempts;

  -- 2. never send messages that became wrong (cancelled/moved appointment, late reminder)
  update public.notification_outbox o
     set status = 'cancelled', locked_at = null, claim_token = null, payload = o.payload - 'cancelToken',
         error_message = public._notification_obsolete_reason(o.template_key, o.payload, a.status, a.start_at)
    from public.appointments a
   where a.id = o.appointment_id
     and o.scheduled_at <= now()
     and (o.status in ('pending', 'failed')
          or (o.status = 'processing' and o.locked_at < now() - make_interval(secs => p_lock_seconds)))
     and o.attempts < o.max_attempts
     and public._notification_obsolete_reason(o.template_key, o.payload, a.status, a.start_at) is not null;

  -- 3. atomic claim; SKIP LOCKED keeps parallel workers on disjoint rows
  return query
  update public.notification_outbox o
     set status = 'processing', attempts = o.attempts + 1, locked_at = now(), last_attempt_at = now(),
         claim_token = gen_random_uuid()
   where o.id in (
     select id from public.notification_outbox
      where scheduled_at <= now()
        and channel = any(p_channels)
        and attempts < max_attempts
        and (status in ('pending', 'failed')
             or (status = 'processing' and locked_at < now() - make_interval(secs => p_lock_seconds)))
      order by scheduled_at
      limit p_limit
      for update skip locked
   )
  returning o.*;
end;
$$;

create or replace function public.mark_notification_sent(
  p_id uuid, p_claim_token uuid, p_provider_message_id text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.notification_outbox
     set status = 'sent', sent_at = now(), provider_message_id = left(p_provider_message_id, 200),
         error_message = null, locked_at = null, claim_token = null, payload = payload - 'cancelToken'
   where id = p_id and status = 'processing' and claim_token = p_claim_token;
  return found;
end;
$$;

-- Returns 'retry' (will be attempted again), 'failed' (final) or 'lost' (claim no longer held).
create or replace function public.mark_notification_failed(
  p_id uuid, p_claim_token uuid, p_error text, p_retryable boolean, p_retry_after_seconds integer default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.notification_outbox;
  v_final boolean;
begin
  select * into v_row from public.notification_outbox
   where id = p_id and status = 'processing' and claim_token = p_claim_token
   for update;
  if v_row.id is null then
    return 'lost';
  end if;
  v_final := not coalesce(p_retryable, false) or v_row.attempts >= v_row.max_attempts;

  update public.notification_outbox
     set status = 'failed', locked_at = null, claim_token = null,
         error_message = left(coalesce(p_error, 'unknown error'), 500),
         max_attempts = case when v_final then attempts else max_attempts end,
         payload = case when v_final then payload - 'cancelToken' else payload end,
         -- exponential backoff: 1, 2, 4, 8 ... minutes, at most 1 hour (or the provider's Retry-After)
         scheduled_at = case when v_final then scheduled_at
           else now() + make_interval(secs => least(3600, greatest(
             coalesce(p_retry_after_seconds, 0), 60 * power(2, greatest(attempts - 1, 0))::integer))) end
   where id = p_id;
  return case when v_final then 'failed' else 'retry' end;
end;
$$;

-- Cancelled messages (reminders of cancelled appointments etc.) must not keep the token either.
create or replace function public._cancel_pending_reminders(p_appointment_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.notification_outbox
     set status = 'cancelled', payload = payload - 'cancelToken', claim_token = null, locked_at = null
   where appointment_id = p_appointment_id and template_key = 'reminder' and status in ('pending', 'failed');
$$;

-- Read-only health summary for the worker endpoint (no personal data).
create or replace function public.notification_outbox_stats()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'due', count(*) filter (where status in ('pending', 'failed') and attempts < max_attempts and scheduled_at <= now()),
    'scheduled', count(*) filter (where status = 'pending' and scheduled_at > now()),
    'processing', count(*) filter (where status = 'processing'),
    'failedFinal', count(*) filter (where status = 'failed' and attempts >= max_attempts)
  )
  from public.notification_outbox;
$$;

revoke execute on function public._notification_obsolete_reason(text, jsonb, public.appointment_status, timestamptz) from public, anon, authenticated;
revoke execute on function public.claim_notifications(integer, public.notification_channel[], integer) from public, anon, authenticated;
revoke execute on function public.mark_notification_sent(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.mark_notification_failed(uuid, uuid, text, boolean, integer) from public, anon, authenticated;
revoke execute on function public._cancel_pending_reminders(uuid) from public, anon, authenticated;
revoke execute on function public.notification_outbox_stats() from public, anon, authenticated;
grant execute on function public.claim_notifications(integer, public.notification_channel[], integer) to service_role;
grant execute on function public.mark_notification_sent(uuid, uuid, text) to service_role;
grant execute on function public.mark_notification_failed(uuid, uuid, text, boolean, integer) to service_role;
grant execute on function public.notification_outbox_stats() to service_role;
