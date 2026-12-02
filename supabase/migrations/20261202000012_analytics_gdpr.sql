-- Faza 8: statistika, GDPR (izvoz, anonimizacija, hramba), indeksi za tuje ključe.
-- Only adds columns, indexes and functions; existing rows are not modified.

-- ===========================================================================
-- 1. Indexes covering the composite (salon_id, x_id) foreign keys (Supabase advisor
--    "unindexed_foreign_keys") and the analytics / retention access paths.
-- ===========================================================================
create index if not exists appointments_salon_customer_idx on public.appointments(salon_id, customer_id, start_at desc);
create index if not exists appointments_salon_service_idx on public.appointments(salon_id, service_id);
create index if not exists appointments_salon_staff_idx on public.appointments(salon_id, staff_id, start_at);
create index if not exists blocked_times_salon_staff_idx on public.blocked_times(salon_id, staff_id);
create index if not exists csp_salon_customer_idx on public.customer_service_preferences(salon_id, customer_id);
create index if not exists csp_salon_service_idx on public.customer_service_preferences(salon_id, service_id);
create index if not exists inventory_movements_salon_product_idx on public.inventory_movements(salon_id, product_id);
create index if not exists notification_outbox_salon_appointment_idx on public.notification_outbox(salon_id, appointment_id);
create index if not exists schedule_exceptions_salon_staff_idx on public.schedule_exceptions(salon_id, staff_id, exception_date);
create index if not exists staff_members_user_idx on public.staff_members(user_id);
create index if not exists visits_salon_appointment_idx on public.visits(salon_id, appointment_id);
create index if not exists visits_salon_customer_idx on public.visits(salon_id, customer_id);
create index if not exists visits_salon_service_idx on public.visits(salon_id, service_id);
create index if not exists working_hours_salon_staff_idx on public.working_hours(salon_id, staff_id);
create index if not exists notification_outbox_created_idx on public.notification_outbox(created_at);

-- ===========================================================================
-- 2. Columns
-- ===========================================================================
alter table public.customers add column if not exists anonymized_at timestamptz;
alter table public.salon_settings add column if not exists retention_months integer not null default 24
  check (retention_months between 12 and 120);

comment on column public.customers.anonymized_at is 'GDPR: kdaj so bili osebni podatki stranke odstranjeni (ročno ali po politiki hrambe).';
comment on column public.salon_settings.retention_months is 'GDPR: po koliko mesecih brez obiska se podatki stranke anonimizirajo.';

-- anonymized_at is set only by the anonymization functions (never directly by the app user)
create or replace function public._guard_customer_anonymized()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.anonymized_at is distinct from old.anonymized_at and current_user in ('authenticated', 'anon') then
    raise exception 'Polja anonymized_at ni mogoče spreminjati neposredno.' using errcode = 'SF403';
  end if;
  return new;
end;
$$;
drop trigger if exists customers_guard_anonymized on public.customers;
create trigger customers_guard_anonymized before update on public.customers
  for each row execute function public._guard_customer_anonymized();

create or replace function public._guard_customer_anonymized_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.anonymized_at is not null and current_user in ('authenticated', 'anon') then
    raise exception 'Polja anonymized_at ni mogoče nastaviti neposredno.' using errcode = 'SF403';
  end if;
  return new;
end;
$$;
drop trigger if exists customers_guard_anonymized_insert on public.customers;
create trigger customers_guard_anonymized_insert before insert on public.customers
  for each row execute function public._guard_customer_anonymized_insert();

-- no new booking for an anonymized profile (whichever path tries it)
create or replace function public._guard_appointment_customer_active()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (select 1 from public.customers c where c.id = new.customer_id and c.anonymized_at is not null) then
    raise exception 'Podatki te stranke so bili odstranjeni. Ustvarite novo stranko.' using errcode = 'SF422';
  end if;
  return new;
end;
$$;
drop trigger if exists appointments_guard_customer_active on public.appointments;
create trigger appointments_guard_customer_active before insert on public.appointments
  for each row execute function public._guard_appointment_customer_active();

-- ===========================================================================
-- 3. Statistics (owner / manager). One query per figure, all filtered by salon,
--    local dates in the salon's time zone, range ≤ 366 days.
-- ===========================================================================
create or replace function public.admin_analytics(p_salon_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz text;
  v_from timestamptz;
  v_to timestamptz;
  v_result jsonb;
begin
  perform public._require_role(p_salon_id, '{owner,manager}');
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then
    raise exception 'Izberite obdobje do enega leta.' using errcode = 'SF422';
  end if;
  select timezone into v_tz from public.salons where id = p_salon_id;
  v_from := p_from::timestamp at time zone v_tz;
  v_to := (p_to + 1)::timestamp at time zone v_tz;

  with a as (
    select a.id, a.customer_id, a.service_id, a.status, a.booking_source, a.price_cents, a.duration_minutes,
           (a.start_at at time zone v_tz)::date as d,
           v.final_price_cents, v.actual_duration_minutes
      from public.appointments a
      left join public.visits v on v.salon_id = a.salon_id and v.appointment_id = a.id
     where a.salon_id = p_salon_id and a.start_at >= v_from and a.start_at < v_to
  ), done as (
    select *, coalesce(final_price_cents, price_cents) as revenue from a where status = 'completed'
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to,
    'totals', jsonb_build_object(
      'booked', (select count(*) from a where status <> 'cancelled'),
      'visits', (select count(*) from done),
      'revenueCents', (select coalesce(sum(revenue), 0) from done),
      'cancelled', (select count(*) from a where status = 'cancelled'),
      'noShow', (select count(*) from a where status = 'no_show'),
      'online', (select count(*) from a where booking_source = 'online' and status <> 'cancelled'),
      'avgActualMinutes', (select round(avg(actual_duration_minutes)) from done where actual_duration_minutes is not null),
      'newCustomers', (select count(*) from public.customers c
                        where c.salon_id = p_salon_id and c.created_at >= v_from and c.created_at < v_to)
    ),
    'days', coalesce((
      select jsonb_agg(jsonb_build_object('date', d, 'visits', visits, 'revenueCents', revenue, 'booked', booked) order by d)
        from (select d, count(*) filter (where status = 'completed') visits,
                     coalesce(sum(coalesce(final_price_cents, price_cents)) filter (where status = 'completed'), 0) revenue,
                     count(*) filter (where status <> 'cancelled') booked
                from a group by d) x), '[]'::jsonb),
    'services', coalesce((
      select jsonb_agg(jsonb_build_object('serviceId', s.id, 'name', s.name, 'visits', x.visits, 'booked', x.booked,
                                          'revenueCents', x.revenue, 'avgActualMinutes', x.avg_actual,
                                          'defaultMinutes', s.default_duration_minutes)
                       order by x.visits desc, x.booked desc, s.name)
        from (select service_id, count(*) filter (where status = 'completed') visits,
                     count(*) filter (where status <> 'cancelled') booked,
                     coalesce(sum(coalesce(final_price_cents, price_cents)) filter (where status = 'completed'), 0) revenue,
                     round(avg(actual_duration_minutes) filter (where status = 'completed')) avg_actual
                from a group by service_id) x
        join public.services s on s.salon_id = p_salon_id and s.id = x.service_id), '[]'::jsonb),
    'customers', coalesce((
      select jsonb_agg(jsonb_build_object('customerId', c.id, 'name', trim(c.first_name || ' ' || c.last_name),
                                          'visits', x.visits, 'revenueCents', x.revenue, 'lastVisit', x.last_d,
                                          'anonymized', c.anonymized_at is not null)
                       order by x.visits desc, x.revenue desc)
        from (select customer_id, count(*) visits, sum(revenue) revenue, max(d) last_d
                from done group by customer_id order by count(*) desc, sum(revenue) desc limit 10) x
        join public.customers c on c.salon_id = p_salon_id and c.id = x.customer_id), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$$;

-- ===========================================================================
-- 4. GDPR – export of one customer's data (right of access / portability)
-- ===========================================================================
create or replace function public.admin_export_customer(p_customer_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.customers;
  v_tz text;
begin
  select * into v_c from public.customers where id = p_customer_id;
  if not found then
    raise exception 'Stranka ne obstaja.' using errcode = 'SF404';
  end if;
  perform public._require_role(v_c.salon_id, '{owner,manager}');
  select s.timezone into v_tz from public.salons s where s.id = v_c.salon_id;

  insert into public.audit_logs (salon_id, actor_user_id, action, entity, entity_id)
  values (v_c.salon_id, auth.uid(), 'export', 'customer', v_c.id);

  return jsonb_build_object(
    'exportedAt', now(),
    'salon', (select jsonb_build_object('name', s.name, 'address', s.address, 'phone', s.phone, 'email', s.email)
                from public.salons s where s.id = v_c.salon_id),
    'customer', jsonb_build_object(
      'firstName', v_c.first_name, 'lastName', v_c.last_name, 'phone', v_c.phone, 'email', v_c.email,
      'notes', v_c.notes, 'marketingConsent', v_c.marketing_consent, 'marketingConsentAt', v_c.marketing_consent_at,
      'createdAt', v_c.created_at, 'updatedAt', v_c.updated_at, 'anonymizedAt', v_c.anonymized_at),
    'servicePreferences', coalesce((
      select jsonb_agg(jsonb_build_object('service', s.name, 'customDurationMinutes', p.custom_duration_minutes,
                                          'customBufferMinutes', p.custom_buffer_minutes, 'notes', p.notes) order by s.name)
        from public.customer_service_preferences p join public.services s on s.id = p.service_id
       where p.customer_id = v_c.id), '[]'::jsonb),
    'appointments', coalesce((
      select jsonb_agg(jsonb_build_object(
               'start', to_char(a.start_at at time zone v_tz, 'YYYY-MM-DD"T"HH24:MI'),
               'service', s.name, 'durationMinutes', a.duration_minutes, 'priceCents', a.price_cents,
               'status', a.status, 'source', a.booking_source, 'customerNote', a.customer_note, 'createdAt', a.created_at,
               'visit', case when v.id is null then null else jsonb_build_object(
                 'actualStart', v.actual_start_at, 'actualEnd', v.actual_end_at, 'finalPriceCents', v.final_price_cents,
                 'notes', v.notes) end)
             order by a.start_at)
        from public.appointments a
        join public.services s on s.id = a.service_id
        left join public.visits v on v.appointment_id = a.id
       where a.customer_id = v_c.id), '[]'::jsonb),
    'notifications', coalesce((
      select jsonb_agg(jsonb_build_object('channel', o.channel, 'type', o.template_key, 'recipient', o.recipient,
                                          'status', o.status, 'scheduledAt', o.scheduled_at, 'sentAt', o.sent_at)
                       order by o.created_at)
        from public.notification_outbox o join public.appointments a on a.id = o.appointment_id
       where a.customer_id = v_c.id), '[]'::jsonb)
  );
end;
$$;

-- ===========================================================================
-- 5. GDPR – anonymization (right to erasure). History (dates, services, prices,
--    durations) stays for the salon's statistics; nothing identifies the person.
--    Single implementation used by the admin action and by the retention job.
-- ===========================================================================
create or replace function public._anonymize_customer(p_customer_id uuid, p_actor uuid, p_reason text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.customers;
begin
  -- Same lock order as every booking function (staff row first): a booking for this customer that
  -- runs at the same time either commits before the check below (and blocks anonymization) or waits.
  perform 1 from public.staff_members st
    where st.salon_id = (select c.salon_id from public.customers c where c.id = p_customer_id)
    order by st.id for update;
  select * into v_c from public.customers where id = p_customer_id for update;
  if not found then
    raise exception 'Stranka ne obstaja.' using errcode = 'SF404';
  end if;
  if v_c.anonymized_at is not null then
    return false; -- already done (idempotent)
  end if;
  if exists (select 1 from public.appointments a
              where a.customer_id = v_c.id and a.status in ('confirmed', 'in_progress') and a.block_end_at > now()) then
    raise exception 'Stranka ima prihodnje termine. Najprej jih odpovejte.' using errcode = 'SF422';
  end if;

  update public.customers
     set first_name = 'Anonimizirana', last_name = 'stranka', phone = null, phone_normalized = null, email = null,
         notes = null, marketing_consent = false, marketing_consent_at = null, anonymized_at = now()
   where id = v_c.id;
  delete from public.customer_service_preferences where customer_id = v_c.id;
  update public.appointments set customer_note = null, cancellation_token_hash = null
   where customer_id = v_c.id and (customer_note is not null or cancellation_token_hash is not null);
  update public.visits set notes = null where customer_id = v_c.id and notes is not null;
  update public.notification_outbox o
     set recipient = 'anonimizirano', payload = '{}'::jsonb, error_message = null,
         status = case when o.status in ('pending', 'processing', 'failed') then 'cancelled'::public.notification_status else o.status end,
         claim_token = null, locked_at = null
    from public.appointments a
   where a.id = o.appointment_id and a.customer_id = v_c.id;

  insert into public.audit_logs (salon_id, actor_user_id, action, entity, entity_id, details)
  values (v_c.salon_id, p_actor, 'anonymize', 'customer', v_c.id, jsonb_build_object('reason', p_reason));
  return true;
end;
$$;

create or replace function public.admin_anonymize_customer(p_customer_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_salon uuid;
begin
  select salon_id into v_salon from public.customers where id = p_customer_id;
  if v_salon is null then
    raise exception 'Stranka ne obstaja.' using errcode = 'SF404';
  end if;
  perform public._require_role(v_salon, '{owner,manager}');
  return jsonb_build_object('anonymized', public._anonymize_customer(p_customer_id, auth.uid(), 'request'));
end;
$$;

-- ===========================================================================
-- 6. Retention (service_role; daily cron). Batch-limited, idempotent. DRY-RUN BY DEFAULT:
--    p_dry_run = true only counts what would happen; nothing is changed.
--    * customers without any appointment (past or future) in the last retention_months are
--      anonymized – appointments, visits and prices stay (accounting / statistics);
--    * notification contents (recipient, payload) older than 90 days are removed;
--    * audit log entries older than 36 months and stale rate-limit buckets are deleted.
-- ===========================================================================
create or replace function public.apply_data_retention(p_batch integer default 500, p_dry_run boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_customer uuid;
  v_customers integer := 0;
  v_outbox integer;
  v_audit integer;
  v_buckets integer;
  v_limit integer := greatest(1, least(coalesce(p_batch, 500), 5000));
begin
  if p_dry_run then
    select count(*) into v_customers from (
      select 1
        from public.customers c
        join public.salon_settings st on st.salon_id = c.salon_id
       where c.anonymized_at is null
         and c.created_at < now() - make_interval(months => st.retention_months)
         and not exists (select 1 from public.appointments a
                          where a.customer_id = c.id
                            and (a.start_at > now() - make_interval(months => st.retention_months)
                                 or a.created_at > now() - make_interval(months => st.retention_months)))
       limit v_limit) x;
    select count(*) into v_outbox from public.notification_outbox
     where created_at < now() - interval '90 days' and status in ('sent', 'failed', 'cancelled')
       and recipient not in ('odstranjeno', 'anonimizirano');
    select count(*) into v_audit from public.audit_logs where created_at < now() - interval '36 months';
    select count(*) into v_buckets from public.rate_limit_buckets where window_start < now() - interval '2 days';
    return jsonb_build_object('dryRun', true, 'customersAnonymized', v_customers, 'notificationsCleared', v_outbox,
                              'auditDeleted', v_audit, 'rateLimitDeleted', v_buckets);
  end if;

  for v_customer in
    select c.id
      from public.customers c
      join public.salon_settings st on st.salon_id = c.salon_id
     where c.anonymized_at is null
       and c.created_at < now() - make_interval(months => st.retention_months)
       and not exists (select 1 from public.appointments a
                        where a.customer_id = c.id
                          and (a.start_at > now() - make_interval(months => st.retention_months)
                               or a.created_at > now() - make_interval(months => st.retention_months)))
     order by c.created_at
     limit v_limit
  loop
    begin
      if public._anonymize_customer(v_customer, null, 'retention') then
        v_customers := v_customers + 1;
      end if;
    exception when sqlstate 'SF422' then
      null; -- got a new booking meanwhile: keep
    end;
  end loop;

  update public.notification_outbox
     set recipient = 'odstranjeno', payload = '{}'::jsonb, error_message = null
   where created_at < now() - interval '90 days'
     and status in ('sent', 'failed', 'cancelled')
     and recipient not in ('odstranjeno', 'anonimizirano');
  get diagnostics v_outbox = row_count;

  delete from public.audit_logs where created_at < now() - interval '36 months';
  get diagnostics v_audit = row_count;

  delete from public.rate_limit_buckets where window_start < now() - interval '2 days';
  get diagnostics v_buckets = row_count;

  return jsonb_build_object('dryRun', false, 'customersAnonymized', v_customers, 'notificationsCleared', v_outbox,
                            'auditDeleted', v_audit, 'rateLimitDeleted', v_buckets);
end;
$$;

-- ===========================================================================
-- 7. Privileges
-- ===========================================================================
revoke all on function public.admin_analytics(uuid, date, date) from public, anon;
revoke all on function public.admin_export_customer(uuid) from public, anon;
revoke all on function public.admin_anonymize_customer(uuid) from public, anon;
revoke all on function public._anonymize_customer(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.apply_data_retention(integer, boolean) from public, anon, authenticated;
revoke all on function public._guard_customer_anonymized() from public, anon, authenticated;
revoke all on function public._guard_customer_anonymized_insert() from public, anon, authenticated;
revoke all on function public._guard_appointment_customer_active() from public, anon, authenticated;
grant execute on function public.admin_analytics(uuid, date, date) to authenticated;
grant execute on function public.admin_export_customer(uuid) to authenticated;
grant execute on function public.admin_anonymize_customer(uuid) to authenticated;
grant execute on function public.apply_data_retention(integer, boolean) to service_role;
