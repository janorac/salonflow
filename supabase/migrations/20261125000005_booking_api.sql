-- SalonFlow Faza 5: read helpers for the booking service layer / Admin API.

-- One appointment in the same JSON shape as admin_calendar_data items
-- (plus customer email and visit). Members of the owning salon only.
create or replace function public.admin_get_appointment(p_appointment_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_salon_id uuid;
  v_result jsonb;
begin
  select salon_id into v_salon_id from public.appointments where id = p_appointment_id;
  if v_salon_id is null then
    raise exception 'Termin ne obstaja.' using errcode = 'SF404';
  end if;
  perform public._require_role(v_salon_id, '{owner,manager,employee}');

  select jsonb_build_object(
    'id', a.id, 'salonId', a.salon_id, 'startAt', a.start_at, 'serviceEndAt', a.service_end_at, 'blockEndAt', a.block_end_at,
    'durationMinutes', a.duration_minutes, 'bufferMinutes', a.buffer_minutes, 'priceCents', a.price_cents,
    'status', a.status, 'source', a.booking_source, 'note', a.customer_note,
    'createdAt', a.created_at, 'updatedAt', a.updated_at, 'cancelledAt', a.cancelled_at,
    'customer', jsonb_build_object('id', c.id, 'firstName', c.first_name, 'lastName', c.last_name, 'phone', c.phone, 'email', c.email),
    'service', jsonb_build_object('id', s.id, 'name', s.name),
    'visit', (select jsonb_build_object('actualStartAt', v.actual_start_at, 'actualEndAt', v.actual_end_at,
                                        'actualDurationMinutes', v.actual_duration_minutes, 'finalPriceCents', v.final_price_cents)
              from public.visits v where v.appointment_id = a.id)
  ) into v_result
  from public.appointments a
  join public.customers c on c.id = a.customer_id
  join public.services s on s.id = a.service_id
  where a.id = p_appointment_id;
  return v_result;
end;
$$;

-- Lookup used for idempotent replays before any pre-check runs.
create or replace function public.admin_find_by_idempotency_key(p_salon_id uuid, p_key text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v jsonb;
begin
  perform public._require_role(p_salon_id, '{owner,manager,employee}');
  select jsonb_build_object('id', a.id, 'startAt', a.start_at, 'serviceEndAt', a.service_end_at,
                            'durationMinutes', a.duration_minutes, 'priceCents', a.price_cents, 'idempotentReplay', true)
    into v
    from public.appointments a
   where a.salon_id = p_salon_id and a.idempotency_key = p_key;
  return v;
end;
$$;

revoke execute on function public.admin_get_appointment(uuid) from public, anon;
revoke execute on function public.admin_find_by_idempotency_key(uuid, text) from public, anon;
grant execute on function public.admin_get_appointment(uuid) to authenticated;
grant execute on function public.admin_find_by_idempotency_key(uuid, text) to authenticated;
