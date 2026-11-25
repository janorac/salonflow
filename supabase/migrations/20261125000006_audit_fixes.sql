-- SalonFlow: technical audit fixes (before Faza 6).
-- See IMPLEMENTATION_PLAN.md "Revizija" for the findings each block addresses.

-- ===========================================================================
-- R1. Tenant columns are immutable.
-- RLS WITH CHECK only verifies membership of the *new* salon, so a user who is
-- a member of two salons could move rows between them. Block any change of
-- salon_id / id on tenant tables (also protects SECURITY DEFINER code paths).
-- ===========================================================================
create or replace function public.prevent_tenant_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (to_jsonb(new) -> 'salon_id') is distinct from (to_jsonb(old) -> 'salon_id')
     or (to_jsonb(new) -> 'id') is distinct from (to_jsonb(old) -> 'id') then
    raise exception 'Zapisa ni mogoče prenesti v drug salon.' using errcode = 'SF422';
  end if;
  return new;
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array[
    'salon_settings', 'staff_members', 'customers', 'services', 'customer_service_preferences',
    'working_hours', 'schedule_exceptions', 'blocked_times', 'appointments', 'visits',
    'notification_outbox', 'products', 'inventory_movements', 'salon_memberships'
  ] loop
    execute format('create trigger %1$s_tenant_immutable before update on public.%1$s
                    for each row execute function public.prevent_tenant_change()', t);
  end loop;
end;
$$;

-- ===========================================================================
-- R2. Concurrent requests with the same idempotency key.
-- _create_appointment already serializes per staff member and re-checks the
-- key under the lock; additionally a unique violation on the key now returns
-- the existing booking (replay) instead of an error.
-- ===========================================================================
create or replace function public._create_appointment(
  p_salon_id uuid, p_service_id uuid, p_customer_id uuid, p_start_at timestamptz,
  p_source public.booking_source, p_use_preferences boolean, p_note text, p_idempotency_key text,
  p_notify boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_staff_id uuid;
  v_existing public.appointments;
  v_dur record;
  v_id uuid;
  v_token text;
  v_service_end timestamptz;
  v_block_end timestamptz;
  v_constraint text;
begin
  -- serialize bookings per staff member (exclusion constraint is the final guard)
  select id into v_staff_id from public.staff_members
    where salon_id = p_salon_id and is_active order by created_at limit 1 for update;
  if v_staff_id is null then
    raise exception 'Salon nima aktivnega frizerja.' using errcode = 'SF404';
  end if;

  if p_idempotency_key is not null then
    select * into v_existing from public.appointments
      where salon_id = p_salon_id and idempotency_key = p_idempotency_key;
    if found then
      return jsonb_build_object('id', v_existing.id, 'startAt', v_existing.start_at,
        'serviceEndAt', v_existing.service_end_at, 'durationMinutes', v_existing.duration_minutes,
        'priceCents', v_existing.price_cents, 'idempotentReplay', true);
    end if;
  end if;

  select * into v_dur from public._resolve_service_duration(p_salon_id, p_service_id, p_customer_id, p_use_preferences);
  if v_dur is null or v_dur.duration_minutes is null then
    raise exception 'Storitev ne obstaja.' using errcode = 'SF404';
  end if;

  v_service_end := p_start_at + make_interval(mins => v_dur.duration_minutes);
  v_block_end := v_service_end + make_interval(mins => v_dur.buffer_minutes);

  if exists (
    select 1 from public.blocked_times bt
    where bt.staff_id = v_staff_id
      and tstzrange(bt.start_at, bt.end_at, '[)') && tstzrange(p_start_at, v_block_end, '[)')
  ) then
    raise exception 'Termin ni več prost.' using errcode = 'SF409';
  end if;

  v_token := encode(extensions.gen_random_bytes(32), 'hex');

  begin
    insert into public.appointments (
      salon_id, staff_id, customer_id, service_id, start_at, service_end_at, block_end_at,
      duration_minutes, buffer_minutes, price_cents, status, booking_source, customer_note,
      cancellation_token_hash, idempotency_key
    ) values (
      p_salon_id, v_staff_id, p_customer_id, p_service_id, p_start_at, v_service_end, v_block_end,
      v_dur.duration_minutes, v_dur.buffer_minutes, v_dur.price_cents, 'confirmed', p_source, p_note,
      encode(extensions.digest(v_token, 'sha256'), 'hex'), p_idempotency_key
    ) returning id into v_id;
  exception when unique_violation then
    -- A concurrent request with the same idempotency key won the race:
    -- return its booking instead of an error.
    get stacked diagnostics v_constraint = constraint_name;
    if p_idempotency_key is null or v_constraint <> 'appointments_salon_id_idempotency_key_key' then
      raise;
    end if;
    select * into v_existing from public.appointments
      where salon_id = p_salon_id and idempotency_key = p_idempotency_key;
    return jsonb_build_object('id', v_existing.id, 'startAt', v_existing.start_at,
      'serviceEndAt', v_existing.service_end_at, 'durationMinutes', v_existing.duration_minutes,
      'priceCents', v_existing.price_cents, 'idempotentReplay', true);
  end;

  if p_notify then
    perform public._enqueue_notifications(v_id, 'booking_confirmed', v_token);
  end if;

  return jsonb_build_object('id', v_id, 'startAt', p_start_at, 'serviceEndAt', v_service_end,
    'durationMinutes', v_dur.duration_minutes, 'priceCents', v_dur.price_cents, 'idempotentReplay', false);
end;
$$;

-- ===========================================================================
-- R3. Admin bookings for inactive services are rejected (consistent with
--     public booking and with service changes on existing appointments).
-- ===========================================================================
create or replace function public.admin_create_appointment(
  p_salon_id uuid, p_service_id uuid, p_customer_id uuid, p_start_at timestamptz,
  p_source public.booking_source default 'manual', p_note text default null,
  p_idempotency_key text default null, p_notify boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public._require_role(p_salon_id, '{owner,manager,employee}');
  if p_source = 'online' then
    raise exception 'Neveljaven vir rezervacije.' using errcode = 'SF422';
  end if;
  if not exists (select 1 from public.customers where id = p_customer_id and salon_id = p_salon_id) then
    raise exception 'Stranka ne obstaja.' using errcode = 'SF404';
  end if;
  if not exists (select 1 from public.services where id = p_service_id and salon_id = p_salon_id and is_active) then
    raise exception 'Storitev ne obstaja ali ni aktivna.' using errcode = 'SF404';
  end if;
  return public._create_appointment(p_salon_id, p_service_id, p_customer_id, p_start_at,
    p_source, true, p_note, p_idempotency_key, p_notify);
end;
$$;

-- ===========================================================================
-- R4. New customer + booking in ONE transaction.
-- Previously lib/booking inserted the customer in a separate request, so a
-- failed booking (409, 422 …) left an orphaned customer. Order inside:
--   lock staff -> idempotency replay -> find/create customer -> book.
-- Any error rolls back the customer insert as well.
-- ===========================================================================
create or replace function public.admin_create_appointment_new_customer(
  p_salon_id uuid, p_service_id uuid, p_start_at timestamptz,
  p_first_name text, p_last_name text, p_phone text, p_phone_normalized text, p_email text,
  p_source public.booking_source default 'manual', p_note text default null,
  p_idempotency_key text default null, p_notify boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing public.appointments;
  v_customer_id uuid;
  v_reused boolean := false;
  v_result jsonb;
begin
  perform public._require_role(p_salon_id, '{owner,manager,employee}');
  if p_source = 'online' then
    raise exception 'Neveljaven vir rezervacije.' using errcode = 'SF422';
  end if;
  if not exists (select 1 from public.services where id = p_service_id and salon_id = p_salon_id and is_active) then
    raise exception 'Storitev ne obstaja ali ni aktivna.' using errcode = 'SF404';
  end if;

  -- same lock as _create_appointment (re-entrant within this transaction)
  perform 1 from public.staff_members
    where salon_id = p_salon_id and is_active order by created_at limit 1 for update;

  if p_idempotency_key is not null then
    select * into v_existing from public.appointments
      where salon_id = p_salon_id and idempotency_key = p_idempotency_key;
    if found then
      return jsonb_build_object('id', v_existing.id, 'startAt', v_existing.start_at,
        'serviceEndAt', v_existing.service_end_at, 'durationMinutes', v_existing.duration_minutes,
        'priceCents', v_existing.price_cents, 'idempotentReplay', true, 'customerId', v_existing.customer_id,
        'customerReused', true);
    end if;
  end if;

  if p_phone_normalized is not null then
    select id into v_customer_id from public.customers
      where salon_id = p_salon_id and phone_normalized = p_phone_normalized;
    v_reused := v_customer_id is not null;
  end if;
  if v_customer_id is null then
    insert into public.customers (salon_id, first_name, last_name, phone, phone_normalized, email)
    values (p_salon_id, p_first_name, coalesce(p_last_name, ''), nullif(p_phone, ''), p_phone_normalized, nullif(p_email, ''))
    returning id into v_customer_id;
  end if;

  v_result := public._create_appointment(p_salon_id, p_service_id, v_customer_id, p_start_at,
    p_source, true, p_note, p_idempotency_key, p_notify);
  return v_result || jsonb_build_object('customerId', v_customer_id, 'customerReused', v_reused);
end;
$$;

-- ===========================================================================
-- R5. Consistent lock order (staff member -> appointment) when editing/moving.
-- ===========================================================================
create or replace function public.admin_update_appointment(
  p_appointment_id uuid,
  p_start_at timestamptz default null,
  p_service_id uuid default null,
  p_note text default null,
  p_update_note boolean default false,
  p_notify boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.appointments;
  v_start timestamptz;
  v_service uuid;
  v_duration integer;
  v_buffer integer;
  v_price integer;
  v_dur record;
  v_changed boolean;
  v_token text;
begin
  -- Lock order everywhere: staff member first, then the appointment row.
  select * into a from public.appointments where id = p_appointment_id;
  if a.id is null then
    raise exception 'Termin ne obstaja.' using errcode = 'SF404';
  end if;
  perform public._require_role(a.salon_id, '{owner,manager,employee}');
  perform 1 from public.staff_members where id = a.staff_id for update;
  select * into a from public.appointments where id = p_appointment_id for update;
  if a.status <> 'confirmed' then
    raise exception 'Urediti je mogoče samo potrjen termin.' using errcode = 'SF422';
  end if;

  v_start := coalesce(p_start_at, a.start_at);
  v_service := coalesce(p_service_id, a.service_id);
  v_duration := a.duration_minutes;
  v_buffer := a.buffer_minutes;
  v_price := a.price_cents;

  if v_service <> a.service_id then
    if not exists (select 1 from public.services where id = v_service and salon_id = a.salon_id and is_active) then
      raise exception 'Storitev ne obstaja.' using errcode = 'SF404';
    end if;
    select * into v_dur from public._resolve_service_duration(a.salon_id, v_service, a.customer_id, true);
    v_duration := v_dur.duration_minutes;
    v_buffer := v_dur.buffer_minutes;
    v_price := v_dur.price_cents;
  end if;

  v_changed := v_start <> a.start_at or v_service <> a.service_id;

  if v_changed and exists (
    select 1 from public.blocked_times bt
    where bt.staff_id = a.staff_id
      and tstzrange(bt.start_at, bt.end_at, '[)') &&
          tstzrange(v_start, v_start + make_interval(mins => v_duration + v_buffer), '[)')
  ) then
    raise exception 'Termin ni več prost.' using errcode = 'SF409';
  end if;

  if v_changed then
    v_token := encode(extensions.gen_random_bytes(32), 'hex');
  end if;

  update public.appointments
     set start_at = v_start,
         service_id = v_service,
         duration_minutes = v_duration,
         buffer_minutes = v_buffer,
         price_cents = v_price,
         service_end_at = v_start + make_interval(mins => v_duration),
         block_end_at = v_start + make_interval(mins => v_duration + v_buffer),
         customer_note = case when p_update_note then nullif(trim(p_note), '') else customer_note end,
         cancellation_token_hash = case when v_changed then encode(extensions.digest(v_token, 'sha256'), 'hex') else cancellation_token_hash end
   where id = p_appointment_id;

  if v_changed then
    perform public._cancel_pending_reminders(p_appointment_id);
    if p_notify then
      perform public._enqueue_notifications(p_appointment_id, 'booking_rescheduled', v_token);
    end if;
    insert into public.audit_logs (salon_id, actor_user_id, action, entity, entity_id, details)
    values (a.salon_id, auth.uid(), 'update', 'appointment', a.id, jsonb_build_object(
      'fromStart', a.start_at, 'toStart', v_start, 'fromService', a.service_id, 'toService', v_service));
  end if;

  return jsonb_build_object('id', a.id, 'startAt', v_start, 'serviceId', v_service,
    'durationMinutes', v_duration, 'bufferMinutes', v_buffer, 'priceCents', v_price, 'changed', v_changed);
end;
$$;

-- ===========================================================================
-- R6. Status transitions as an explicit state machine.
-- Before: no_show could be re-activated (without a blocked-time check) and
-- every active status could be set to any other. Now:
--   confirmed   -> in_progress | no_show (only once the start time has passed)
--   in_progress -> confirmed
-- completed / cancelled / no_show are final (history).
-- ===========================================================================
create or replace function public.admin_set_appointment_status(p_appointment_id uuid, p_status public.appointment_status)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.appointments;
begin
  select * into a from public.appointments where id = p_appointment_id;
  if a.id is null then
    raise exception 'Termin ne obstaja.' using errcode = 'SF404';
  end if;
  perform public._require_role(a.salon_id, '{owner,manager,employee}');
  select * into a from public.appointments where id = p_appointment_id for update;

  if not (
    (a.status = 'confirmed' and p_status = 'in_progress')
    or (a.status = 'confirmed' and p_status = 'no_show')
    or (a.status = 'in_progress' and p_status = 'confirmed')
  ) then
    raise exception 'Statusa ni mogoče spremeniti.' using errcode = 'SF422';
  end if;
  if p_status = 'no_show' and a.start_at > now() then
    raise exception 'Neprihod lahko označite šele po začetku termina.' using errcode = 'SF422';
  end if;

  update public.appointments set status = p_status where id = p_appointment_id;
  if p_status = 'no_show' then
    perform public._cancel_pending_reminders(p_appointment_id);
  end if;
end;
$$;

-- ===========================================================================
-- R7. Cancelling is idempotent for the salon: cancelling an already
-- cancelled appointment is a no-op (no second notification). Completed and
-- no-show appointments still cannot be cancelled. The public token flow keeps
-- its generic "link not valid" answer (public_cancel_booking only selects
-- confirmed appointments).
-- ===========================================================================
create or replace function public._cancel_appointment(p_appointment_id uuid, p_notify boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status public.appointment_status;
begin
  select status into v_status from public.appointments where id = p_appointment_id for update;
  if v_status = 'cancelled' then
    return;
  end if;
  if v_status is null or v_status not in ('confirmed', 'in_progress') then
    raise exception 'Termina ni mogoče odpovedati.' using errcode = 'SF422';
  end if;
  update public.appointments set status = 'cancelled', cancelled_at = now() where id = p_appointment_id;
  perform public._cancel_pending_reminders(p_appointment_id);
  if p_notify then
    perform public._enqueue_notifications(p_appointment_id, 'booking_cancelled');
  end if;
end;
$$;

-- ===========================================================================
-- R8. Audit: deleting a customer (personal data) is logged.
-- ===========================================================================
create or replace function public._audit_customer_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.audit_logs (salon_id, actor_user_id, action, entity, entity_id)
  values (old.salon_id, auth.uid(), 'delete', 'customer', old.id);
  return old;
end;
$$;
create trigger customers_audit_delete after delete on public.customers
  for each row execute function public._audit_customer_delete();

-- ===========================================================================
-- Privileges for new / replaced functions
-- ===========================================================================
revoke execute on function public.prevent_tenant_change() from public, anon, authenticated;
revoke execute on function public._audit_customer_delete() from public, anon, authenticated;
revoke execute on function public._create_appointment(uuid, uuid, uuid, timestamptz, public.booking_source, boolean, text, text, boolean) from public, anon, authenticated;
revoke execute on function public._cancel_appointment(uuid, boolean) from public, anon, authenticated;
revoke execute on function public.admin_create_appointment_new_customer(uuid, uuid, timestamptz, text, text, text, text, text, public.booking_source, text, text, boolean) from public, anon;
grant execute on function public.admin_create_appointment_new_customer(uuid, uuid, timestamptz, text, text, text, text, text, public.booking_source, text, text, boolean) to authenticated;
