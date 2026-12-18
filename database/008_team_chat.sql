-- =====================================================================
-- EPOCH Team Management — part 8: team chat
-- Channels (# General, # Sales, 🔒 Partners) and private direct messages.
-- * Direct messages are private: only the two people in them can read them.
-- * Channels marked admins_only are visible to admins only.
-- * Alerts: a direct message, or an @mention in a channel, creates a notification
--   (which also pops up on phones). Nobody is alerted while reading that chat.
-- Run AFTER 007_payroll_alerts.sql.
-- =====================================================================

create table public.chat_rooms (
  id              uuid primary key default gen_random_uuid(),
  kind            text not null check (kind in ('channel', 'direct')),
  name            text check (kind = 'direct' or char_length(trim(name)) between 1 and 40),
  description     text,
  admins_only     boolean not null default false,
  dm_key          text unique,  -- "<smaller id>:<larger id>" for direct messages
  created_by      uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at      timestamptz not null default now(),
  last_message_at timestamptz
);

create table public.chat_members (
  room_id      uuid not null references public.chat_rooms(id) on delete cascade,
  user_id      uuid not null references public.profiles(id) on delete cascade,
  last_read_at timestamptz not null default now(),
  primary key (room_id, user_id)
);
create index on public.chat_members (user_id);

create table public.chat_messages (
  id         uuid primary key default gen_random_uuid(),
  room_id    uuid not null references public.chat_rooms(id) on delete cascade,
  sender_id  uuid references public.profiles(id) on delete set null default auth.uid(),
  body       text check (char_length(body) <= 4000),
  file_path  text,
  file_name  text,
  file_type  text,
  file_size  bigint,
  created_at timestamptz not null default now(),
  edited_at  timestamptz,
  deleted_at timestamptz,
  check (deleted_at is not null or nullif(trim(body), '') is not null or file_path is not null)
);
create index on public.chat_messages (room_id, created_at desc);
create index on public.chat_messages (sender_id);
create index on public.chat_rooms (created_by);

alter table public.chat_rooms enable row level security;
alter table public.chat_members enable row level security;
alter table public.chat_messages enable row level security;

-- ---------- Who can see a room ----------
create or replace function public.can_access_room(p_room uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_active() and exists (
    select 1 from public.chat_rooms r
     where r.id = p_room and (
       (r.kind = 'channel' and (not r.admins_only or public.is_admin()))
       or (r.kind = 'direct' and exists (select 1 from public.chat_members m where m.room_id = r.id and m.user_id = auth.uid()))
     ));
$$;

-- Chat files are stored as <room id>/<file>
create or replace function public.chat_can_access_path(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  return public.can_access_room(split_part(p_name, '/', 1)::uuid);
exception when others then
  return false;
end $$;

-- ---------- Messages: who wrote it, what may change ----------
create or replace function public.chat_messages_before_write() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.sender_id  := auth.uid();
    new.created_at := now();
    new.edited_at  := null;
    new.deleted_at := null;
    if new.file_path is not null and split_part(new.file_path, '/', 1) <> new.room_id::text then
      raise exception 'Invalid attachment';
    end if;
    return new;
  end if;

  -- UPDATE: only the text can be edited (by the writer), or the message removed
  if new.room_id is distinct from old.room_id or new.sender_id is distinct from old.sender_id
     or new.created_at is distinct from old.created_at
     or (new.file_path is distinct from old.file_path and new.deleted_at is null) then
    raise exception 'Only the message text can be changed';
  end if;
  if old.deleted_at is not null then raise exception 'This message was deleted'; end if;
  if auth.uid() is distinct from old.sender_id then
    -- Admins may remove (not edit) messages in channels
    if not public.is_admin() or new.deleted_at is null
       or (select kind from public.chat_rooms where id = old.room_id) <> 'channel' then
      raise exception 'You can only change your own messages';
    end if;
  end if;
  if new.deleted_at is not null then
    new.deleted_at := now(); new.body := null; new.file_path := null; new.file_name := null; new.file_type := null; new.file_size := null;
  elsif new.body is distinct from old.body then
    new.edited_at := now();
  end if;
  return new;
end $$;
create trigger chat_messages_before_write before insert or update on public.chat_messages
  for each row execute function public.chat_messages_before_write();

-- ---------- After a message: update the room, alert people ----------
create or replace function public.chat_messages_after_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_room    public.chat_rooms;
  v_sender  public.profiles;
  v_preview text;
  v_link    text := '#/chat/' || new.room_id;
  v_all     boolean;
  r         record;
begin
  select * into v_room from public.chat_rooms where id = new.room_id;
  select * into v_sender from public.profiles where id = new.sender_id;
  update public.chat_rooms set last_message_at = new.created_at where id = new.room_id;
  insert into public.chat_members (room_id, user_id, last_read_at) values (new.room_id, new.sender_id, now())
  on conflict (room_id, user_id) do update set last_read_at = now();

  v_preview := coalesce(nullif(left(regexp_replace(coalesce(new.body, ''), '\s+', ' ', 'g'), 120), ''), '📎 ' || coalesce(new.file_name, 'File'));

  for r in
    select p.id, p.full_name, m.last_read_at
      from public.profiles p
      left join public.chat_members m on m.room_id = new.room_id and m.user_id = p.id
     where p.status = 'active' and p.id <> new.sender_id
       and (
         (v_room.kind = 'direct' and m.user_id is not null)
         or (v_room.kind = 'channel' and (not v_room.admins_only or p.role = 'admin'))
       )
  loop
    -- Skip people reading this chat right now
    continue when r.last_read_at is not null and r.last_read_at > now() - interval '1 minute';

    if v_room.kind = 'direct' then
      -- One alert per conversation until they read it (no flood of alerts)
      continue when exists (select 1 from public.notifications n where n.user_id = r.id and n.link = v_link
                             and n.read_at is null and n.created_at > now() - interval '10 minutes');
      insert into public.notifications (user_id, title, body, link)
      values (r.id, '💬 ' || coalesce(nullif(v_sender.full_name, ''), 'New message'), v_preview, v_link);
    else
      v_all := v_sender.role = 'admin' and coalesce(new.body, '') ~* '@(everyone|all)\M';
      if v_all or coalesce(new.body, '') ~* ('@' || regexp_replace(split_part(r.full_name, ' ', 1), '\W', '', 'g') || '\M') then
        insert into public.notifications (user_id, title, body, link)
        values (r.id, '@ ' || coalesce(nullif(v_sender.full_name, ''), 'Someone') || ' in #' || v_room.name, v_preview, v_link);
      end if;
    end if;
  end loop;
  return null;
end $$;
create trigger chat_messages_after_insert after insert on public.chat_messages
  for each row execute function public.chat_messages_after_insert();

-- ---------- Actions the app calls ----------
-- Open (or create) a private chat with someone
create or replace function public.chat_open_direct(p_other uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_key text; v_room uuid;
begin
  if not public.is_active() then raise exception 'Not signed in'; end if;
  if p_other = auth.uid() then raise exception 'Choose someone else'; end if;
  if not exists (select 1 from public.profiles where id = p_other and status = 'active') then
    raise exception 'That person is not an active team member';
  end if;
  v_key := least(auth.uid()::text, p_other::text) || ':' || greatest(auth.uid()::text, p_other::text);
  insert into public.chat_rooms (kind, dm_key, created_by) values ('direct', v_key, auth.uid())
  on conflict (dm_key) do nothing;
  select id into v_room from public.chat_rooms where dm_key = v_key;
  insert into public.chat_members (room_id, user_id, last_read_at)
  values (v_room, auth.uid(), now()), (v_room, p_other, now())
  on conflict (room_id, user_id) do nothing;
  return v_room;
end $$;

-- I have read this chat up to now
create or replace function public.chat_mark_read(p_room uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.can_access_room(p_room) then return; end if;
  insert into public.chat_members (room_id, user_id, last_read_at) values (p_room, auth.uid(), now())
  on conflict (room_id, user_id) do update set last_read_at = now();
end $$;

-- My chat list: rooms with the latest message and my unread count
create or replace function public.chat_overview()
returns table (room_id uuid, kind text, name text, description text, admins_only boolean, other_user uuid,
               last_message_at timestamptz, last_body text, last_file text, last_sender uuid, unread bigint)
language sql stable security definer set search_path = '' as $$
  with me as (select id, created_at from public.profiles where id = auth.uid() and status = 'active'),
  rooms as (
    select r.* from public.chat_rooms r, me
     where (r.kind = 'channel' and (not r.admins_only or public.is_admin()))
        or (r.kind = 'direct' and exists (select 1 from public.chat_members m where m.room_id = r.id and m.user_id = me.id))
  )
  select r.id, r.kind, r.name, r.description, r.admins_only,
         (select m.user_id from public.chat_members m where m.room_id = r.id and m.user_id <> (select id from me) limit 1),
         r.last_message_at, lm.body, lm.file_name, lm.sender_id,
         (select count(*) from public.chat_messages x
           where x.room_id = r.id and x.deleted_at is null and x.sender_id is distinct from (select id from me)
             and x.created_at > coalesce((select m.last_read_at from public.chat_members m where m.room_id = r.id and m.user_id = (select id from me)),
                                         (select created_at from me)))
    from rooms r
    left join lateral (select body, file_name, sender_id from public.chat_messages
                        where room_id = r.id and deleted_at is null order by created_at desc limit 1) lm on true
   where r.kind = 'channel' or r.last_message_at is not null or r.created_by = (select id from me);
$$;

-- ---------- Security ----------
create policy "chat rooms: read if allowed" on public.chat_rooms for select to authenticated
  using ((select public.can_access_room(id)));
create policy "chat rooms: admins add channels" on public.chat_rooms for insert to authenticated
  with check ((select public.is_admin()) and kind = 'channel');
create policy "chat rooms: admins edit channels" on public.chat_rooms for update to authenticated
  using ((select public.is_admin()) and kind = 'channel') with check ((select public.is_admin()) and kind = 'channel');
create policy "chat rooms: admins delete channels" on public.chat_rooms for delete to authenticated
  using ((select public.is_admin()) and kind = 'channel');

create policy "chat members: read rooms I can see" on public.chat_members for select to authenticated
  using ((select public.can_access_room(room_id)));

create policy "chat messages: read if allowed" on public.chat_messages for select to authenticated
  using ((select public.can_access_room(room_id)));
create policy "chat messages: send if allowed" on public.chat_messages for insert to authenticated
  with check ((select public.can_access_room(room_id)));
create policy "chat messages: change if allowed" on public.chat_messages for update to authenticated
  using ((select public.can_access_room(room_id))) with check ((select public.can_access_room(room_id)));

revoke all on public.chat_rooms, public.chat_members, public.chat_messages from anon;
grant select, insert, update, delete on public.chat_rooms to authenticated;
grant select on public.chat_members to authenticated;
revoke insert, update, delete on public.chat_members from authenticated;
grant select, insert, update on public.chat_messages to authenticated;
revoke delete on public.chat_messages from authenticated;

revoke execute on function public.can_access_room(uuid), public.chat_can_access_path(text), public.chat_messages_before_write(),
  public.chat_messages_after_insert(), public.chat_open_direct(uuid), public.chat_mark_read(uuid), public.chat_overview() from public, anon;
grant execute on function public.can_access_room(uuid), public.chat_can_access_path(text), public.chat_open_direct(uuid),
  public.chat_mark_read(uuid), public.chat_overview() to authenticated;
revoke execute on function public.chat_messages_before_write(), public.chat_messages_after_insert() from authenticated;

-- Team directory for chat: names, job titles and photos only (no bank details, phone or pay)
create or replace function public.chat_directory()
returns table (id uuid, full_name text, job_title text, role text, avatar_url text)
language sql stable security definer set search_path = '' as $$
  select p.id, coalesce(nullif(p.full_name, ''), split_part(p.email, '@', 1)), p.position, p.role, p.avatar_url
    from public.profiles p
   where public.is_active() and p.status = 'active'
   order by p.role, p.full_name;
$$;
revoke execute on function public.chat_directory() from public, anon;
grant execute on function public.chat_directory() to authenticated;

-- ---------- Files ----------
insert into storage.buckets (id, name, public, file_size_limit)
values ('chat-files', 'chat-files', false, 10485760)
on conflict (id) do nothing;
create policy "chat files: read if in chat" on storage.objects for select to authenticated
  using (bucket_id = 'chat-files' and (select public.chat_can_access_path(name)));
create policy "chat files: upload if in chat" on storage.objects for insert to authenticated
  with check (bucket_id = 'chat-files' and (select public.chat_can_access_path(name)));
create policy "chat files: delete own or admin" on storage.objects for delete to authenticated
  using (bucket_id = 'chat-files' and (owner = (select auth.uid()) or (select public.is_admin())));

-- ---------- Live updates ----------
alter publication supabase_realtime add table public.chat_messages;

-- ---------- Starting channels ----------
insert into public.chat_rooms (kind, name, description, admins_only, created_by) values
  ('channel', 'General', 'Everyone at EPOCH', false, null),
  ('channel', 'Sales', 'Leads, demos and sales talk', false, null),
  ('channel', 'Partners', 'Hishma, Ravindu and Hansa only', true, null);
