-- Rollback of 20261202000012_analytics_gdpr.sql (staging only, with the owner's approval).
-- NOTE: anonymization already performed cannot be undone (the data is gone); this only removes the
-- new functions, triggers, columns and indexes. Dropping anonymized_at loses the marker, not data.
drop function if exists public.apply_data_retention(integer, boolean);
drop function if exists public.admin_anonymize_customer(uuid);
drop function if exists public._anonymize_customer(uuid, uuid, text);
drop function if exists public.admin_export_customer(uuid);
drop function if exists public.admin_analytics(uuid, date, date);
drop trigger if exists customers_guard_anonymized on public.customers;
drop trigger if exists customers_guard_anonymized_insert on public.customers;
drop trigger if exists appointments_guard_customer_active on public.appointments;
drop function if exists public._guard_appointment_customer_active();
drop function if exists public._guard_customer_anonymized();
drop function if exists public._guard_customer_anonymized_insert();
alter table public.salon_settings drop column if exists retention_months;
alter table public.customers drop column if exists anonymized_at;
drop index if exists public.appointments_salon_customer_idx;
drop index if exists public.appointments_salon_service_idx;
drop index if exists public.appointments_salon_staff_idx;
drop index if exists public.blocked_times_salon_staff_idx;
drop index if exists public.csp_salon_customer_idx;
drop index if exists public.csp_salon_service_idx;
drop index if exists public.inventory_movements_salon_product_idx;
drop index if exists public.notification_outbox_salon_appointment_idx;
drop index if exists public.schedule_exceptions_salon_staff_idx;
drop index if exists public.staff_members_user_idx;
drop index if exists public.visits_salon_appointment_idx;
drop index if exists public.visits_salon_customer_idx;
drop index if exists public.visits_salon_service_idx;
drop index if exists public.working_hours_salon_staff_idx;
drop index if exists public.notification_outbox_created_idx;
