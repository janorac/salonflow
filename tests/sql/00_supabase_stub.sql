-- Minimal emulation of the Supabase environment so migrations and RLS can be
-- tested on a plain PostgreSQL. NOT used in production.
create schema if not exists extensions;
create schema if not exists auth;

do $$ begin
  create role anon nologin;
  exception when duplicate_object then null; end $$;
do $$ begin
  create role authenticated nologin;
  exception when duplicate_object then null; end $$;
do $$ begin
  create role service_role nologin bypassrls;
  exception when duplicate_object then null; end $$;

grant usage on schema public, extensions, auth to anon, authenticated, service_role;

create table if not exists auth.users (
  id uuid primary key,
  email text
);

create or replace function auth.uid() returns uuid
language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant execute on function auth.uid() to anon, authenticated, service_role;

-- Supabase grants broad default privileges; emulate so REVOKEs are really tested.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
