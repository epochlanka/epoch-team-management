-- =====================================================================
-- EPOCH Team Management — part 6: profile photos + live in-app alerts
-- Run AFTER 005_push_notifications.sql.
-- =====================================================================

-- ---------- Profile photos ----------
-- Stored in the public `avatars` bucket as <user id>/<file>.jpg (resized to 256×256 in the app).
alter table public.profiles add column avatar_url text;
alter table public.profiles add constraint profiles_avatar_url_own_folder check (
  avatar_url is null
  or avatar_url like 'https://yghbownayafwyohinyzo.supabase.co/storage/v1/object/public/avatars/' || id::text || '/%'
);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

-- Everyone can view photos (public bucket). People manage their own folder; admins can manage anyone's.
create policy "avatars: list own or admin" on storage.objects for select to authenticated
  using (bucket_id = 'avatars' and ((storage.foldername(name))[1] = (select auth.uid())::text or (select public.is_admin())));
create policy "avatars: upload own or admin" on storage.objects for insert to authenticated
  with check (bucket_id = 'avatars' and (((storage.foldername(name))[1] = (select auth.uid())::text and (select public.is_active())) or (select public.is_admin())));
create policy "avatars: delete own or admin" on storage.objects for delete to authenticated
  using (bucket_id = 'avatars' and ((storage.foldername(name))[1] = (select auth.uid())::text or (select public.is_admin())));

-- ---------- Live alerts ----------
-- The app listens for new notifications while it is open (works on every phone and browser).
-- Row level security still applies: each person only receives their own.
alter publication supabase_realtime add table public.notifications;
