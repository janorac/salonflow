-- Salončić – preverjanje statistike in GDPR (migraciji 12 in 13) na pravem Supabase projektu (staging).
-- Vse teče v ENI transakciji, ki se na koncu namerno razveljavi (RAISE EXCEPTION): v bazi ne ostanejo
-- testni uporabniki, saloni, stranke, rezervacije, obvestila ali revizijski zapisi.
-- Rezultat je v besedilu napake: "ANALYTICS/GDPR RESULT: <n> ok, <m> FAIL | ...".

create or replace function pg_temp.err(p_sql text) returns text language plpgsql as $f$
begin
  execute p_sql;
  return 'none';
exception when others then
  return sqlstate;
end $f$;

do $test$
declare
  r text[] := '{}';
  ok int := 0; bad int := 0;
  tz constant text := 'Europe/Ljubljana';
  ua uuid := 'aaaaaaaa-a1a1-4000-8000-0000000000f1';
  ub uuid := 'bbbbbbbb-a1a1-4000-8000-0000000000f2';
  ue uuid := 'eeeeeeee-a1a1-4000-8000-0000000000f3';
  sa uuid; sb uuid; st uuid; svc uuid; c1 uuid; c2 uuid; cb uuid; svcb uuid; stb uuid;
  v_today date; v_first date; v_prev_first date; v_prev_last date;
  a1 uuid; a2 uuid; a3 uuid; a4 uuid; a5 uuid; a6 uuid;
  res jsonb; s text; n int; t record; anon_before int; anon_after int;
  markers text[] := array['gdpr-stg@example.si', '+38640999123', '040 999 123', 'Gdprstaging', 'TAJNO-OPOMBA', 'tipkan-stg@example.si', 'Obiskzapis'];
  m text;
begin
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values ('00000000-0000-0000-0000-000000000000', ua, 'authenticated', 'authenticated', 'stats-a@saloncic.test', '', now(), now(), now(), '{}', '{}'),
         ('00000000-0000-0000-0000-000000000000', ub, 'authenticated', 'authenticated', 'stats-b@saloncic.test', '', now(), now(), now(), '{}', '{}'),
         ('00000000-0000-0000-0000-000000000000', ue, 'authenticated', 'authenticated', 'stats-e@saloncic.test', '', now(), now(), now(), '{}', '{}');

  v_today := (now() at time zone tz)::date;
  v_first := date_trunc('month', v_today)::date;
  v_prev_first := (v_first - interval '1 month')::date;
  v_prev_last := v_first - 1;

  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  sa := public.create_salon('Stats A', 'stats-a-' || substr(md5(random()::text), 1, 6), 'Ana');
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  sb := public.create_salon('Stats B', 'stats-b-' || substr(md5(random()::text), 1, 6), 'Bor');
  perform set_config('role', 'none', true);
  insert into public.salon_memberships (salon_id, user_id, role) values (sa, ue, 'employee');
  select id into st from public.staff_members where salon_id = sa and is_active;
  select id into stb from public.staff_members where salon_id = sb and is_active;
  insert into public.services (salon_id, name, price_cents, default_duration_minutes, buffer_minutes) values (sa, 'Striženje', 2000, 30, 5) returning id into svc;
  insert into public.services (salon_id, name, price_cents, default_duration_minutes, buffer_minutes) values (sb, 'Striženje B', 9900, 30, 0) returning id into svcb;
  insert into public.customers (salon_id, first_name, last_name, phone, phone_normalized, email, notes, marketing_consent, marketing_consent_at)
    values (sa, 'Gdprstaging', 'Priimek', '040 999 123', '+38640999123', 'gdpr-stg@example.si', 'TAJNO-OPOMBA', true, now()) returning id into c1;
  insert into public.customers (salon_id, first_name, phone_normalized) values (sa, 'Druga', '+38640999124') returning id into c2;
  insert into public.customers (salon_id, first_name, phone_normalized) values (sb, 'Tuja', '+38640999125') returning id into cb;
  insert into public.customer_service_preferences (salon_id, customer_id, service_id, custom_duration_minutes, notes) values (sa, c1, svc, 40, 'TAJNO-OPOMBA');

  -- ------------------------------------------------------------------ data with known answers
  -- a1: last day of previous month 23:30 local (UTC is still that day) – completed, final price 25,50 €
  insert into public.appointments (salon_id, staff_id, customer_id, service_id, start_at, service_end_at, block_end_at, duration_minutes, buffer_minutes, price_cents, status, booking_source, customer_note, notify_email)
    values (sa, st, c1, svc, (v_prev_last + time '23:00') at time zone tz, (v_prev_last + time '23:30') at time zone tz, (v_prev_last + time '23:35') at time zone tz, 30, 5, 2000, 'completed', 'online', 'TAJNO-OPOMBA', 'tipkan-stg@example.si')
    returning id into a1;
  insert into public.visits (salon_id, appointment_id, customer_id, service_id, actual_start_at, actual_end_at, final_price_cents, notes)
    values (sa, a1, c1, svc, (v_prev_last + time '23:00') at time zone tz, (v_prev_last + time '23:42') at time zone tz, 2550, 'Obiskzapis');
  -- a2: first day of this month 00:15 local (UTC = previous day!) – completed, no visit row -> booked price
  insert into public.appointments (salon_id, staff_id, customer_id, service_id, start_at, service_end_at, block_end_at, duration_minutes, buffer_minutes, price_cents, status, booking_source)
    values (sa, st, c2, svc, (v_first + time '00:15') at time zone tz, (v_first + time '00:45') at time zone tz, (v_first + time '00:50') at time zone tz, 30, 5, 2000, 'completed', 'manual')
    returning id into a2;
  -- a3 cancelled, a4 no-show (previous month)
  insert into public.appointments (salon_id, staff_id, customer_id, service_id, start_at, service_end_at, block_end_at, duration_minutes, buffer_minutes, price_cents, status, booking_source)
    values (sa, st, c1, svc, (v_prev_last + time '10:00') at time zone tz, (v_prev_last + time '10:30') at time zone tz, (v_prev_last + time '10:35') at time zone tz, 30, 5, 2000, 'cancelled', 'online')
    returning id into a3;
  insert into public.appointments (salon_id, staff_id, customer_id, service_id, start_at, service_end_at, block_end_at, duration_minutes, buffer_minutes, price_cents, status, booking_source)
    values (sa, st, c2, svc, (v_prev_last + time '11:00') at time zone tz, (v_prev_last + time '11:30') at time zone tz, (v_prev_last + time '11:35') at time zone tz, 30, 5, 2000, 'no_show', 'phone')
    returning id into a4;
  -- a5: future confirmed booking for c1 (must never count as revenue)
  insert into public.appointments (salon_id, staff_id, customer_id, service_id, start_at, service_end_at, block_end_at, duration_minutes, buffer_minutes, price_cents, status, booking_source)
    values (sa, st, c1, svc, (v_today + 2 + time '10:00') at time zone tz, (v_today + 2 + time '10:30') at time zone tz, (v_today + 2 + time '10:35') at time zone tz, 30, 5, 2000, 'confirmed', 'online')
    returning id into a5;
  -- DST end 2026-10-25 (03:00 CEST -> 02:00 CET): 22:30 UTC on 24 Oct is 00:30 local on 25 Oct; 21:59 UTC is 23:59 on 24 Oct
  insert into public.appointments (salon_id, staff_id, customer_id, service_id, start_at, service_end_at, block_end_at, duration_minutes, buffer_minutes, price_cents, status, booking_source)
    values (sa, st, c2, svc, '2026-10-24 22:30+00', '2026-10-24 23:00+00', '2026-10-24 23:05+00', 30, 5, 1000, 'completed', 'manual'),
           (sa, st, c2, svc, '2026-10-24 21:00+00', '2026-10-24 21:30+00', '2026-10-24 21:35+00', 30, 5, 700, 'completed', 'manual'),
           (sa, st, c2, svc, '2026-10-25 01:30+00', '2026-10-25 02:00+00', '2026-10-25 02:05+00', 30, 5, 300, 'completed', 'manual');
  -- salon B: a large completed visit that must never appear in A's figures
  insert into public.appointments (salon_id, staff_id, customer_id, service_id, start_at, service_end_at, block_end_at, duration_minutes, buffer_minutes, price_cents, status, booking_source)
    values (sb, stb, cb, svcb, (v_prev_last + time '12:00') at time zone tz, (v_prev_last + time '12:30') at time zone tz, (v_prev_last + time '12:30') at time zone tz, 30, 0, 9900, 'completed', 'manual');
  -- notifications with personal data (payload incl. a cancel token) for c1
  insert into public.notification_outbox (salon_id, appointment_id, channel, recipient, template_key, payload, status, sent_at)
    values (sa, a1, 'email', 'gdpr-stg@example.si', 'booking_confirmed', jsonb_build_object('customerFirstName', 'Gdprstaging', 'cancelToken', repeat('a', 64)), 'sent', now()),
           (sa, a1, 'email', 'tipkan-stg@example.si', 'reminder', jsonb_build_object('customerFirstName', 'Gdprstaging'), 'failed', null);

  -- ------------------------------------------------------------------ 1. statistics: previous month
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  res := public.admin_analytics(sa, v_prev_first, v_prev_last);
  if (res->'totals'->>'visits')::int = 1 then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL prev visits ' || (res->'totals'->>'visits')); end if;
  if (res->'totals'->>'revenueCents')::int = 2550 then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL prev revenue (final price) ' || (res->'totals'->>'revenueCents')); end if;
  if (res->'totals'->>'cancelled')::int = 1 and (res->'totals'->>'noShow')::int = 1 then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL prev cancel/noshow'); end if;
  if (res->'totals'->>'booked')::int = 2 then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL prev booked ' || (res->'totals'->>'booked')); end if;
  if (res->'totals'->>'avgActualMinutes')::int = 42 then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL avg actual ' || coalesce(res->'totals'->>'avgActualMinutes', 'null')); end if;
  if (res->'days'->-1->>'date') = v_prev_last::text then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL 23:30 on the last day belongs to that day'); end if;
  if not (res::text like '%9900%') then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL salon B data in A'); end if;

  -- ------------------------------------------------------------------ 2. this month: first-day 00:15 counts here; future booking is not revenue
  res := public.admin_analytics(sa, v_first, v_today + 5);
  if (res->'totals'->>'visits')::int = 1 and (res->'totals'->>'revenueCents')::int = 2000 then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL this month ' || (res->'totals')::text); end if;
  if (res->'totals'->>'booked')::int = 2 then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL future booking counted as booked ' || (res->'totals'->>'booked')); end if;
  if (res->'days'->0->>'date') = v_first::text then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL 00:15 local on the 1st (previous day in UTC)'); end if;
  if (select sum((d->>'revenueCents')::int) from jsonb_array_elements(res->'days') d) = (res->'totals'->>'revenueCents')::int then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL daily sum <> total'); end if;
  if (select coalesce(sum((x->>'revenueCents')::int), 0) from jsonb_array_elements(res->'services') x) = (res->'totals'->>'revenueCents')::int then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL service sum <> total'); end if;

  -- ------------------------------------------------------------------ 3. DST day boundaries
  res := public.admin_analytics(sa, '2026-10-25', '2026-10-25');
  if (res->'totals'->>'visits')::int = 2 and (res->'totals'->>'revenueCents')::int = 1300 then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL DST day 25.10. ' || (res->'totals')::text); end if;
  res := public.admin_analytics(sa, '2026-10-24', '2026-10-24');
  if (res->'totals'->>'visits')::int = 1 and (res->'totals'->>'revenueCents')::int = 700 then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL DST day 24.10. ' || (res->'totals')::text); end if;

  -- ------------------------------------------------------------------ 4. roles and isolation
  perform set_config('request.jwt.claims', json_build_object('sub', ue, 'role', 'authenticated')::text, true);
  s := pg_temp.err(format('select public.admin_analytics(%L, %L, %L)', sa, v_prev_first, v_prev_last));
  if s = 'SF403' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL employee sees statistics: ' || s); end if;
  s := pg_temp.err(format('select public.admin_export_customer(%L)', c1));
  if s = 'SF403' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL employee export: ' || s); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  s := pg_temp.err(format('select public.admin_analytics(%L, %L, %L)', sa, v_prev_first, v_prev_last));
  if s = 'SF403' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL salon B reads A statistics: ' || s); end if;
  s := pg_temp.err(format('select public.admin_anonymize_customer(%L)', c1));
  if s = 'SF403' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL salon B anonymizes A customer: ' || s); end if;
  res := public.admin_analytics(sb, v_prev_first, v_prev_last);
  if (res->'totals'->>'revenueCents')::int = 9900 and (res->'totals'->>'visits')::int = 1 then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL B own statistics'); end if;
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  perform set_config('role', 'anon', true);
  s := pg_temp.err(format('select public.admin_analytics(%L, %L, %L)', sa, v_prev_first, v_prev_last));
  if s = '42501' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL anon statistics: ' || s); end if;

  -- ------------------------------------------------------------------ 5. export completeness
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  res := public.admin_export_customer(c1);
  if res->'customer'->>'email' = 'gdpr-stg@example.si' and res->'customer'->>'phone' = '040 999 123' and res->'customer'->>'notes' = 'TAJNO-OPOMBA'
     and (res->'customer'->>'marketingConsent')::boolean then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL export customer fields'); end if;
  if jsonb_array_length(res->'appointments') = 3 and jsonb_array_length(res->'servicePreferences') = 1 and jsonb_array_length(res->'notifications') = 2 then ok := ok + 1;
  else bad := bad + 1; r := array_append(r, 'FAIL export counts'); end if;
  if res::text like '%tipkan-stg@example.si%' and res::text like '%Obiskzapis%' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL export lacks typed e-mail or visit notes'); end if;
  if res::text not like '%cancelToken%' and res::text not like '%' || repeat('a', 64) || '%' and res::text not like '%9900%' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL export leaks tokens or other salon'); end if;

  -- ------------------------------------------------------------------ 6. anonymization
  s := pg_temp.err(format('select public.admin_anonymize_customer(%L)', c1));
  if s = 'SF422' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL anonymize with a future booking: ' || s); end if;
  perform public.admin_cancel_appointment(a5, false);
  res := public.admin_anonymize_customer(c1);
  if (res->>'anonymized')::boolean then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL anonymize'); end if;
  perform set_config('role', 'none', true);
  -- no marker left anywhere in schema public (all tables, incl. outbox payloads and audit details)
  foreach m in array markers loop
    for t in select c.relname from pg_class c join pg_namespace ns on ns.oid = c.relnamespace where ns.nspname = 'public' and c.relkind = 'r' loop
      execute format('select count(*) from public.%I x where to_jsonb(x)::text ilike %L', t.relname, '%' || m || '%') into n;
      if n > 0 then bad := bad + 1; r := array_append(r, format('FAIL %s still in public.%s', m, t.relname)); end if;
    end loop;
  end loop;
  ok := ok + 1;
  if (select count(*) from public.appointments where customer_id = c1) = 3 and (select final_price_cents from public.visits where appointment_id = a1) = 2550 then ok := ok + 1;
  else bad := bad + 1; r := array_append(r, 'FAIL history not kept'); end if;
  if not exists (select 1 from public.notification_outbox where appointment_id = a1 and status in ('pending', 'processing', 'failed')) then ok := ok + 1;
  else bad := bad + 1; r := array_append(r, 'FAIL unsent notification left'); end if;
  if exists (select 1 from public.audit_logs where entity_id = c1 and action = 'anonymize') and exists (select 1 from public.audit_logs where entity_id = c1 and action = 'export') then ok := ok + 1;
  else bad := bad + 1; r := array_append(r, 'FAIL audit'); end if;
  -- statistics unchanged after anonymization
  perform set_config('role', 'authenticated', true);
  res := public.admin_analytics(sa, v_prev_first, v_prev_last);
  if (res->'totals'->>'revenueCents')::int = 2550 then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL statistics changed by anonymization'); end if;
  -- no new booking for the anonymized profile
  s := pg_temp.err(format('select public.admin_create_appointment(%L, %L, %L, %L, %L, null, %L, false)', sa, svc, c1, (v_today + 3 + time '10:00') at time zone tz, 'phone', 'stg-anon'));
  if s = 'SF422' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL booking for anonymized profile: ' || s); end if;
  -- the hairdresser cannot fake / undo anonymized_at
  s := pg_temp.err(format('update public.customers set anonymized_at = null where id = %L', c1));
  if s = 'SF403' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL anonymized_at writable: ' || s); end if;

  -- ------------------------------------------------------------------ 7. retention: dry-run changes nothing; SMS cannot be switched on by the salon
  perform set_config('role', 'none', true);
  update public.customers set created_at = now() - interval '30 months' where id = c2;
  update public.appointments set start_at = start_at - interval '30 months', service_end_at = service_end_at - interval '30 months',
         block_end_at = block_end_at - interval '30 months', created_at = now() - interval '30 months' where customer_id = c2;
  select count(*) into anon_before from public.customers where anonymized_at is not null;
  perform set_config('role', 'service_role', true);
  res := public.apply_data_retention();
  perform set_config('role', 'none', true);
  select count(*) into anon_after from public.customers where anonymized_at is not null;
  if (res->>'dryRun')::boolean and (res->>'customersAnonymized')::int >= 1 and anon_before = anon_after then ok := ok + 1;
  else bad := bad + 1; r := array_append(r, 'FAIL retention dry-run ' || res::text); end if;
  perform set_config('role', 'authenticated', true);
  s := pg_temp.err(format('update public.salon_settings set sms_enabled = true where salon_id = %L', sa));
  if s = '42501' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL salon enables SMS: ' || s); end if;
  s := pg_temp.err('select public.apply_data_retention(1, false)');
  if s = '42501' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL authenticated runs retention: ' || s); end if;

  perform set_config('role', 'none', true);
  raise exception 'ANALYTICS/GDPR RESULT: % ok, % FAIL | %', ok, bad, array_to_string(r, ' | ');
end
$test$;
