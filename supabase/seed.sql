-- Demo data for local development: a public, bookable demo salon.
-- The owner account is created through the app (sign up -> "Ustvari salon").
-- To attach your local user to the demo salon instead:
--   insert into public.salon_memberships (salon_id, user_id, role)
--   values ('00000000-0000-4000-8000-000000000001', '<your auth.users id>', 'owner');

insert into public.salons (id, name, slug, address, phone)
values ('00000000-0000-4000-8000-000000000001', 'Frizerski salon Demo', 'demo-salon', 'Slovenska cesta 1, Ljubljana', '+38612345678')
on conflict (id) do nothing;

insert into public.salon_settings (salon_id, privacy_notice)
values ('00000000-0000-4000-8000-000000000001',
        'Vaše podatke (ime, priimek, telefon, e-pošta) uporabljamo samo za izvedbo in opomnik rezervacije.')
on conflict (salon_id) do nothing;

insert into public.staff_members (id, salon_id, display_name)
values ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-000000000001', 'Demo frizer')
on conflict (id) do nothing;

insert into public.services (salon_id, name, description, price_cents, default_duration_minutes, buffer_minutes, sort_order)
select '00000000-0000-4000-8000-000000000001', v.name, v.descr, v.price, v.dur, v.buf, v.ord
from (values
  ('Moško striženje', 'Striženje s škarjami in strojčkom', 1800, 30, 5, 1),
  ('Žensko striženje', 'Striženje in oblikovanje', 3000, 45, 10, 2),
  ('Pranje las', null, 600, 10, 0, 3),
  ('Barvanje', 'Barvanje celotne dolžine', 5500, 90, 15, 4),
  ('Feniranje', null, 1500, 30, 5, 5),
  ('Brada', 'Oblikovanje brade', 1000, 15, 5, 6)
) as v(name, descr, price, dur, buf, ord)
where not exists (select 1 from public.services where salon_id = '00000000-0000-4000-8000-000000000001');

insert into public.working_hours (salon_id, staff_id, weekday, start_time, end_time)
select '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000a1', v.d, v.s::time, v.e::time
from (values (1, '08:00', '16:00'), (2, '08:00', '16:00'), (3, '08:00', '12:00'), (3, '13:00', '17:00'),
             (4, '08:00', '16:00'), (5, '08:00', '14:00')) as v(d, s, e)
where not exists (select 1 from public.working_hours where salon_id = '00000000-0000-4000-8000-000000000001');
