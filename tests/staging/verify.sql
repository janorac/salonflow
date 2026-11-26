-- SalonFlow – preverjanje na pravem Supabase projektu (staging).
-- Vse teče v ENI transakciji, ki se na koncu namerno razveljavi (RAISE EXCEPTION):
-- v bazi ne ostanejo testni uporabniki, saloni, rezervacije ali obvestila.
-- Rezultat je v besedilu napake: "STAGING RESULT: <n> ok, <m> FAIL | ...".
-- Ne preverja sočasnosti (zahteva več hkratnih povezav) – glej tests/sql/concurrency.sh.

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
  ua uuid := 'aaaaaaaa-5a1f-4000-8000-00000000000a';
  ub uuid := 'bbbbbbbb-5a1f-4000-8000-00000000000b';
  ue uuid := 'eeeeeeee-5a1f-4000-8000-00000000000e';
  sa uuid; sb uuid; svc uuid; svc_b uuid; cust uuid; cust_noemail uuid;
  t0 timestamptz; res jsonb; res2 jsonb; tok text; appt uuid; appt2 uuid; n int; b boolean; s text;
  c1 record; v_topic text;
begin
  -- ---------------------------------------------------------------- setup (postgres)
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values ('00000000-0000-0000-0000-000000000000', ua, 'authenticated', 'authenticated', 'staging-a@salonflow.test', '', now(), now(), now(), '{}', '{}'),
         ('00000000-0000-0000-0000-000000000000', ub, 'authenticated', 'authenticated', 'staging-b@salonflow.test', '', now(), now(), now(), '{}', '{}'),
         ('00000000-0000-0000-0000-000000000000', ue, 'authenticated', 'authenticated', 'staging-e@salonflow.test', '', now(), now(), now(), '{}', '{}');

  -- monday 10:00 Ljubljana, at least 9 days ahead (inside max advance, past min notice)
  t0 := ((date_trunc('week', (now() at time zone 'Europe/Ljubljana') + interval '9 days') + interval '7 days 10 hours') at time zone 'Europe/Ljubljana');

  -- owner A creates salon A, owner B creates salon B (real auth.uid() from JWT claims)
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  sa := public.create_salon('Staging A', 'staging-a-' || substr(md5(random()::text), 1, 6), 'Ana');
  insert into public.services (salon_id, name, price_cents, default_duration_minutes, buffer_minutes) values (sa, 'Moško striženje', 1800, 30, 5) returning id into svc;
  insert into public.customers (salon_id, first_name, last_name, phone, phone_normalized, email) values (sa, 'Petra', 'Zasebna', '041 555 111', '+38641555111', 'petra@example.com') returning id into cust;
  insert into public.customers (salon_id, first_name, phone, phone_normalized) values (sa, 'Brez', '041 555 222', '+38641555222') returning id into cust_noemail;
  insert into public.customer_service_preferences (salon_id, customer_id, service_id, custom_duration_minutes) values (sa, cust, svc, 20);
  perform set_config('role', 'none', true);
  insert into public.salon_memberships (salon_id, user_id, role) values (sa, ue, 'employee');

  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  sb := public.create_salon('Staging B', 'staging-b-' || substr(md5(random()::text), 1, 6), 'Bor');
  insert into public.services (salon_id, name, price_cents, default_duration_minutes) values (sb, 'Brada', 1000, 20) returning id into svc_b;

  -- ---------------------------------------------------------------- 7. RLS isolation (user B -> salon A)
  b := (select count(*) from public.customers where salon_id = sa) = 0 and (select count(*) from public.salons where id = sa) = 0;
  if b then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL B sees salon A data'); end if;
  update public.customers set first_name = 'X' where id = cust; get diagnostics n = row_count;
  if n = 0 then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL B updated A customer'); end if;
  s := pg_temp.err(format($q$insert into public.customers (salon_id, first_name) values (%L, 'Vsiljivec')$q$, sa));
  if s = '42501' then ok := ok + 1; else bad := bad + 1; r := array_append(r, ('FAIL B insert into A: ' || s)); end if;
  s := pg_temp.err(format($q$select public.admin_calendar_data(%L, now(), now() + interval '1 day')$q$, sa));
  if s = 'SF403' then ok := ok + 1; else bad := bad + 1; r := array_append(r, ('FAIL B calendar A: ' || s)); end if;
  s := pg_temp.err(format($q$select public.admin_create_appointment(%L, %L, %L, %L)$q$, sa, svc, cust, t0));
  if s = 'SF403' then ok := ok + 1; else bad := bad + 1; r := array_append(r, ('FAIL B books in A: ' || s)); end if;
  s := pg_temp.err(format($q$update public.salon_memberships set role = 'owner' where salon_id = %L$q$, sa));
  if s = '42501' then ok := ok + 1; else bad := bad + 1; r := array_append(r, ('FAIL membership writable: ' || s)); end if;
  s := pg_temp.err($q$select payload from public.notification_outbox limit 1$q$);
  if s = '42501' then ok := ok + 1; else bad := bad + 1; r := array_append(r, ('FAIL outbox payload readable: ' || s)); end if;
  foreach s in array array[
    $q$select public.public_create_booking('x', gen_random_uuid(), now(), 'a', 'b', '1', '+38640000000', null, null, false, null)$q$,
    $q$select * from public.claim_notifications(10, '{sms}')$q$,
    $q$select public.rate_limit_hit('k', 1, 1)$q$,
    $q$select public.public_booking_by_token(repeat('a', 64))$q$,
    $q$select * from public.rate_limit_buckets$q$] loop
    if pg_temp.err(s) = '42501' then ok := ok + 1; else bad := bad + 1; r := array_append(r, ('FAIL authenticated may run: ' || left(s, 50))); end if;
  end loop;

  -- employee of A cannot change prices
  perform set_config('request.jwt.claims', json_build_object('sub', ue, 'role', 'authenticated')::text, true);
  update public.services set price_cents = 1 where id = svc; get diagnostics n = row_count;
  if n = 0 then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL employee changed price'); end if;
  if (select count(*) from public.customers where salon_id = sa) = 2 then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL employee cannot read own salon'); end if;

  -- ---------------------------------------------------------------- 12. anon
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  perform set_config('role', 'anon', true);
  foreach s in array array[
    'select * from public.customers', 'select * from public.appointments', 'select status from public.notification_outbox',
    $q$select public.public_salon('x')$q$, $q$select public.is_salon_member(gen_random_uuid())$q$] loop
    if pg_temp.err(s) = '42501' then ok := ok + 1; else bad := bad + 1; r := array_append(r, ('FAIL anon may run: ' || left(s, 50))); end if;
  end loop;

  -- ---------------------------------------------------------------- public booking (trusted server = service_role)
  perform set_config('role', 'service_role', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  res := public.public_create_booking((select slug from public.salons where id = sa), svc, t0, 'Petra', 'Zasebna', '041 555 111', '+38641555111', 'petra@example.com', null, false, 'pub:staging-1');
  appt := (res->>'id')::uuid; tok := res->>'cancelToken';
  if tok ~ '^[0-9a-f]{64}$' and (res->>'durationMinutes')::int = 30 then ok := ok + 1; else bad := bad + 1; r := array_append(r, ('FAIL public booking: ' || res::text)); end if;
  -- 4. public flow ignores the individual duration (identity not verified): 30 + 5
  if (select duration_minutes = 30 and buffer_minutes = 5 and block_end_at - start_at = interval '35 minutes' from public.appointments where id = appt) then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL public duration'); end if;
  -- 9. replay
  res2 := public.public_create_booking((select slug from public.salons where id = sa), svc, t0, 'Petra', 'Zasebna', '041 555 111', '+38641555111', null, null, false, 'pub:staging-1');
  if res2->>'id' = appt::text and (res2->>'idempotentReplay')::boolean and not res2 ? 'cancelToken' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL replay'); end if;
  -- 1. overlap is rejected by the exclusion constraint (deterministic version of the race test)
  s := pg_temp.err(format($q$select public.public_create_booking(%L, %L, %L, 'Druga', 'Oseba', '041 555 333', '+38641555333', null, null, false, 'pub:staging-2')$q$,
       (select slug from public.salons where id = sa), svc, t0 + interval '30 minutes'));
  if s = '23P01' then ok := ok + 1; else bad := bad + 1; r := array_append(r, ('FAIL overlap inside buffer: ' || s)); end if;
  if (select count(*) from public.appointments where salon_id = sa and status = 'confirmed') = 1 then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL second booking stored'); end if;
  -- minimum notice
  s := pg_temp.err(format($q$select public.public_create_booking(%L, %L, now() + interval '10 minutes', 'A', 'B', '041 555 444', '+38641555444', null, null, false, null)$q$,
       (select slug from public.salons where id = sa), svc));
  if s = 'SF422' then ok := ok + 1; else bad := bad + 1; r := array_append(r, ('FAIL min notice: ' || s)); end if;
  -- outbox in the same transaction: SMS + e-mail with token, SMS reminder without token
  if (select count(*) filter (where channel = 'sms' and template_key = 'booking_confirmed' and payload ? 'cancelToken') = 1
         and count(*) filter (where channel = 'email' and template_key = 'booking_confirmed') = 1
         and count(*) filter (where template_key = 'reminder' and not payload ? 'cancelToken') = 1
      from public.notification_outbox where appointment_id = appt) then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL outbox rows'); end if;
  -- token view has no personal data
  if not (public.public_booking_by_token(tok)::text ~ 'Petra|Zasebna|555|petra@') and public.public_booking_by_token(tok)->>'status' = 'confirmed' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL token view'); end if;
  -- public salon/availability carry no customer data
  if not (public.public_availability_data((select slug from public.salons where id = sa), svc, t0 - interval '1 day', t0 + interval '1 day')::text ~ 'Petra|555|@|customer') then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL availability leaks'); end if;

  -- ---------------------------------------------------------------- admin (owner A)
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  -- 4. verified customer -> individual duration (20 + 5)
  res := public.admin_create_appointment(sa, svc, cust, t0 + interval '2 hours', 'phone', null, 'staging-admin-1');
  appt2 := (res->>'id')::uuid;
  if (res->>'durationMinutes')::int = 20 and not res ? 'cancelToken' then ok := ok + 1; else bad := bad + 1; r := array_append(r, ('FAIL individual duration: ' || res::text)); end if;
  -- 2. blocked time
  perform public.admin_add_blocked_time(sa, t0 + interval '4 hours', t0 + interval '5 hours', 'Kosilo');
  s := pg_temp.err(format($q$select public.admin_create_appointment(%L, %L, %L, %L)$q$, sa, svc, cust_noemail, t0 + interval '4 hours 15 minutes'));
  if s = 'SF409' then ok := ok + 1; else bad := bad + 1; r := array_append(r, ('FAIL booking in blocked time: ' || s)); end if;
  -- 11. no e-mail address -> no e-mail notification
  res := public.admin_create_appointment(sa, svc, cust_noemail, t0 + interval '6 hours', 'manual', null, 'staging-admin-2');
  if (select count(*) filter (where channel = 'email') = 0 and count(*) filter (where channel = 'sms') >= 1
      from public.notification_outbox where appointment_id = (res->>'id')::uuid) then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL e-mail without address'); end if;
  -- 5. changing the service default keeps history
  update public.services set default_duration_minutes = 60, price_cents = 9900 where id = svc;
  if (select duration_minutes = 30 and price_cents = 1800 from public.appointments where id = appt) then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL history changed'); end if;
  -- status machine: completed is final
  perform public.admin_complete_appointment(appt2, t0 + interval '2 hours', t0 + interval '2 hours 22 minutes');
  s := pg_temp.err(format($q$select public.admin_cancel_appointment(%L)$q$, appt2));
  if s = 'SF422' then ok := ok + 1; else bad := bad + 1; r := array_append(r, ('FAIL cancel completed: ' || s)); end if;
  -- tenant immutability
  s := pg_temp.err(format($q$update public.customers set salon_id = %L where id = %L$q$, sb, cust));
  if s in ('SF422', '42501') then ok := ok + 1; else bad := bad + 1; r := array_append(r, ('FAIL tenant move: ' || s)); end if;

  -- ---------------------------------------------------------------- realtime (real realtime.send + RLS on realtime.messages)
  v_topic := 'salon:' || sa || ':calendar';
  perform set_config('realtime.topic', v_topic, true);
  begin
    n := (select count(*) from realtime.messages m where m.topic = v_topic and m.extension = 'broadcast');
    if n > 0 then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL no broadcast for member'); end if;
    if not exists (select 1 from realtime.messages m where m.topic = v_topic and m.payload::text ~ 'Petra|Zasebna|555|@') then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL broadcast has personal data'); end if;
    perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
    n := (select count(*) from realtime.messages m where m.topic = v_topic);
    if n = 0 then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL other salon reads broadcast'); end if;
  exception when others then
    bad := bad + 1; r := array_append(r, ('FAIL realtime check: ' || sqlstate || ' ' || sqlerrm));
  end;

  -- ---------------------------------------------------------------- 6. cancel with token frees the slot
  perform set_config('role', 'service_role', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform public.public_cancel_booking(tok);
  s := pg_temp.err(format($q$select public.public_cancel_booking(%L)$q$, tok));
  if s = 'SF404' then ok := ok + 1; else bad := bad + 1; r := array_append(r, ('FAIL second cancel: ' || s)); end if;
  res := public.public_create_booking((select slug from public.salons where id = sa), svc, t0, 'Nova', 'Stranka', '041 555 555', '+38641555555', null, null, false, 'pub:staging-3');
  if res ? 'id' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL slot not freed'); end if;

  -- ---------------------------------------------------------------- 8. outbox worker functions
  update public.notification_outbox set scheduled_at = now() - interval '1 second' where salon_id in (sa, sb) and status = 'pending' and template_key <> 'reminder';
  select * into c1 from public.claim_notifications(100, '{email}') limit 1;
  if c1.id is not null and c1.claim_token is not null and c1.attempts = 1 then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL claim'); end if;
  if not public.mark_notification_sent(c1.id, gen_random_uuid(), 'x') then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL foreign claim token'); end if;
  s := public.mark_notification_failed(c1.id, c1.claim_token, 'provider down', true);
  if s = 'retry' and (select status = 'failed' and scheduled_at > now() from public.notification_outbox where id = c1.id) then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL retry'); end if;
  -- cancelled appointment: its unsent confirmation becomes obsolete
  if exists (select 1 from public.notification_outbox where appointment_id = appt and template_key = 'booking_confirmed' and status = 'cancelled'
             and error_message like 'obsolete:%' and not payload ? 'cancelToken')
     and exists (select 1 from public.notification_outbox where appointment_id = appt and template_key = 'booking_cancelled')
     then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL obsolete confirmation after cancel'); end if;
  select * into c1 from public.claim_notifications(100, '{sms}') limit 1;
  b := public.mark_notification_sent(c1.id, c1.claim_token, 'infobip-1');
  if b and (select status = 'sent' and not payload ? 'cancelToken' from public.notification_outbox where id = c1.id) then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL mark sent'); end if;
  if not (public.notification_outbox_stats()::text ~ '@|\+386') then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL stats leak'); end if;

  -- ---------------------------------------------------------------- 10. time zone data on this server
  if ('2026-03-29 10:00'::timestamp at time zone 'Europe/Ljubljana') = '2026-03-29 08:00Z'::timestamptz
     and ('2026-10-25 10:00'::timestamp at time zone 'Europe/Ljubljana') = '2026-10-25 09:00Z'::timestamptz then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL tz data'); end if;

  perform set_config('role', 'none', true);
  raise exception 'STAGING RESULT: % ok, % FAIL | %', ok, bad, array_to_string(r, ' | ');
end
$test$;
