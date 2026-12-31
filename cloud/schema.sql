-- HQ's cloud (Supabase): logins, and spaces shared between people. HQ itself keeps working without it.
-- Nothing here is open to the outside: the tables live in a schema the API doesn't serve, and everything goes through the
-- functions below, which check on every call who is asking and what their role in that space allows.
-- No social media password or token ever comes here: those stay on the computer that does the posting.
create schema if not exists hq;
revoke all on schema hq from public, anon, authenticated;

create table hq.profiles (
  id uuid primary key references auth.users on delete cascade,
  name text not null check (length(name) between 1 and 80),
  email text not null,
  admin boolean not null default false,
  created_at timestamptz not null default now(),
  seen_at timestamptz
);
create table hq.spaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 120),
  rev bigint not null default 0,            -- counts every change in the space; each change carries its number
  posting_device text, posting_name text,   -- the one computer that posts
  created_by uuid references hq.profiles on delete set null,
  created_at timestamptz not null default now()
);
create table hq.members (
  space uuid not null references hq.spaces on delete cascade,
  person uuid not null references hq.profiles on delete cascade,
  role text not null check (role in ('owner', 'manager', 'editor', 'viewer')),
  joined_at timestamptz not null default now(),
  primary key (space, person)
);
create index on hq.members (person);
-- Posts, and one row called '@space' with the brand profile, account list and posting slots.
create table hq.posts (
  space uuid not null references hq.spaces on delete cascade,
  id text not null check (id ~ '^(@space|[0-9a-zA-Z_-]{1,64})$'),
  rev bigint not null,
  data jsonb not null default '{}',
  deleted boolean not null default false,
  by_person uuid references hq.profiles on delete set null,
  updated_at timestamptz not null default now(),
  primary key (space, id)
);
create index on hq.posts (space, rev);
create index on hq.posts (by_person);
create index on hq.spaces (created_by);
create table hq.files (
  space uuid not null references hq.spaces on delete cascade,
  file text not null check (file ~ '^[0-9a-f]{64}$'),
  size bigint not null check (size > 0 and size <= 50000000),
  created_at timestamptz not null default now(),
  primary key (space, file)
);
-- Codes are kept only as a fingerprint. kind: account (join HQ), space (join a space), reset (a new password).
create table hq.codes (
  id uuid primary key default gen_random_uuid(),
  hash text not null unique,
  kind text not null check (kind in ('account', 'space', 'reset')),
  space uuid references hq.spaces on delete cascade,
  role text check (role in ('manager', 'editor', 'viewer')),
  person uuid references hq.profiles on delete cascade,
  makes_admin boolean not null default false,
  note text,
  uses_left int not null default 1 check (uses_left >= 0),
  expires_at timestamptz not null,
  created_by uuid references hq.profiles on delete cascade,
  created_at timestamptz not null default now()
);
create index on hq.codes (space);
create index on hq.codes (person);
create index on hq.codes (created_by);
alter table hq.profiles enable row level security;
alter table hq.spaces enable row level security;
alter table hq.members enable row level security;
alter table hq.posts enable row level security;
alter table hq.files enable row level security;
alter table hq.codes enable row level security;

-- ---------- helpers ----------
create function hq.no(msg text) returns void language plpgsql set search_path = '' as $$
begin raise exception using errcode = 'P0001', message = msg; end $$;
-- The signed-in person. A login without a profile (made around the invite codes) can do nothing at all.
create function hq.who() returns uuid language plpgsql stable security definer set search_path = '' as $$
declare p uuid;
begin
  select id into p from hq.profiles where id = auth.uid();
  if p is null then perform hq.no('Sign in first'); end if;
  return p;
end $$;
create function hq.rank(r text) returns int language sql immutable set search_path = '' as $$
  select case r when 'owner' then 4 when 'manager' then 3 when 'editor' then 2 when 'viewer' then 1 else 0 end $$;
create function hq.role_in(s uuid) returns text language sql stable security definer set search_path = '' as $$
  select role from hq.members where space = s and person = auth.uid() $$;
create function hq.need(s uuid, lowest text) returns text language plpgsql stable security definer set search_path = '' as $$
declare r text;
begin
  perform hq.who();
  r := hq.role_in(s);
  if r is null then perform hq.no('You’re not in this space any more'); end if;
  if hq.rank(r) < hq.rank(lowest) then perform hq.no('Your role in this space doesn’t allow that'); end if;
  return r;
end $$;
create function hq.fingerprint(code text) returns text language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(regexp_replace(upper(coalesce(code, '')), '[^A-Z0-9]', '', 'g'), 'UTF8')), 'hex') $$;
-- 16 letters and digits (80 bits) without the ones that look alike.
create function hq.new_code() returns text language plpgsql volatile set search_path = '' as $$
declare a text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; b bytea := decode(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex'); o text := ''; i int := 0; n int;
begin
  -- skip the two uuid bytes that aren't random (6 and 8 of each)
  while length(replace(o, '-', '')) < 16 loop
    if i % 16 not in (6, 8) then
      n := get_byte(b, i) & 31;
      o := o || case when o <> '' and length(replace(o, '-', '')) % 4 = 0 then '-' else '' end || substr(a, n + 1, 1);
    end if;
    i := i + 1;
  end loop;
  return o;
end $$;
create function hq.bump(s uuid) returns bigint language sql volatile security definer set search_path = '' as $$
  update hq.spaces set rev = rev + 1 where id = s returning rev $$;

-- ---------- me ----------
create function public.hq_me() returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare p uuid := hq.who();
begin
  update hq.profiles set seen_at = now() where id = p and (seen_at is null or seen_at < now() - interval '1 hour');
  return (select jsonb_build_object('id', id, 'name', name, 'email', email, 'admin', admin) from hq.profiles where id = p);
end $$;
create function public.hq_set_name(p_name text) returns void language plpgsql security definer set search_path = '' as $$
declare p uuid := hq.who();
begin
  if length(trim(coalesce(p_name, ''))) not between 1 and 80 then perform hq.no('Give a name'); end if;
  update hq.profiles set name = trim(p_name) where id = p;
end $$;

-- ---------- spaces ----------
create function public.hq_create_space(p_name text, p_device text, p_device_name text) returns uuid language plpgsql security definer set search_path = '' as $$
declare p uuid := hq.who(); s uuid;
begin
  if (select count(*) from hq.members where person = p and role = 'owner') >= 25 then perform hq.no('25 shared spaces is the most one person can have'); end if;
  insert into hq.spaces (name, posting_device, posting_name, created_by) values (left(trim(p_name), 120), left(p_device, 64), left(p_device_name, 80), p) returning id into s;
  insert into hq.members (space, person, role) values (s, p, 'owner');
  return s;
end $$;
create function public.hq_people(p_space uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r text := hq.need(p_space, 'viewer');
begin
  return jsonb_build_object(
    'people', (select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'email', f.email, 'role', m.role, 'you', f.id = auth.uid(), 'seen', f.seen_at) order by hq.rank(m.role) desc, m.joined_at), '[]')
      from hq.members m join hq.profiles f on f.id = m.person where m.space = p_space),
    'codes', case when hq.rank(r) < 3 then '[]'::jsonb else (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'role', role, 'note', note, 'left', uses_left, 'expires', expires_at) order by created_at desc), '[]')
      from hq.codes where space = p_space and kind = 'space' and uses_left > 0 and expires_at > now()) end);
end $$;
create function public.hq_invite(p_space uuid, p_role text, p_note text) returns text language plpgsql security definer set search_path = '' as $$
declare r text := hq.need(p_space, 'manager'); c text := hq.new_code();
begin
  if p_role is null or p_role not in ('manager', 'editor', 'viewer') then perform hq.no('Pick a role'); end if;
  if p_role = 'manager' and r <> 'owner' then perform hq.no('Only the owner can add a manager'); end if;
  if (select count(*) from hq.codes where space = p_space and uses_left > 0 and expires_at > now()) >= 50 then perform hq.no('Too many open invites. Cancel some first'); end if;
  insert into hq.codes (hash, kind, space, role, note, expires_at, created_by) values (hq.fingerprint(c), 'space', p_space, p_role, left(p_note, 80), now() + interval '14 days', auth.uid());
  return c;
end $$;
create function public.hq_cancel_code(p_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare p uuid := hq.who(); c hq.codes;
begin
  select * into c from hq.codes where id = p_id;
  if c.id is null then return; end if;
  if c.kind = 'space' then
    if hq.need(c.space, 'manager') <> 'owner' and c.role = 'manager' then perform hq.no('Only the owner can do that'); end if;
  elsif not (select admin from hq.profiles where id = p) then perform hq.no('Only the HQ admin can do that'); end if;
  delete from hq.codes where id = p_id;
end $$;
-- Takes a code once. A code from someone who has since lost the right to give it doesn't work any more.
create function hq.take(p_code text, p_kinds text[]) returns hq.codes language plpgsql security definer set search_path = '' as $$
declare c hq.codes;
begin
  update hq.codes set uses_left = uses_left - 1 where hash = hq.fingerprint(p_code) and kind = any(p_kinds) and uses_left > 0 and expires_at > now() returning * into c;
  if c.id is null or (c.kind = 'space' and not exists (select 1 from hq.members where space = c.space and person = c.created_by and hq.rank(role) >= case c.role when 'manager' then 4 else 3 end)) then
    perform hq.no('That code doesn’t work. It may be used, cancelled or out of date');
  end if;
  return c;
end $$;
create function public.hq_join(p_code text) returns uuid language plpgsql security definer set search_path = '' as $$
declare p uuid := hq.who(); c hq.codes;
begin
  c := hq.take(p_code, array['space']);
  if exists (select 1 from hq.members where space = c.space and person = p) then perform hq.no('You’re already in this space'); end if;
  insert into hq.members (space, person, role) values (c.space, p, c.role);
  return c.space;
end $$;
create function public.hq_set_role(p_space uuid, p_person uuid, p_role text) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform hq.need(p_space, 'owner');
  if p_role is null or p_role not in ('owner', 'manager', 'editor', 'viewer') then perform hq.no('Pick a role'); end if;
  perform 1 from hq.spaces where id = p_space for update; -- one at a time, so two owners can't step down together
  if p_role <> 'owner' and not exists (select 1 from hq.members where space = p_space and role = 'owner' and person <> p_person) then perform hq.no('A space needs an owner. Make someone else the owner first'); end if;
  update hq.members set role = p_role where space = p_space and person = p_person;
end $$;
create function public.hq_remove(p_space uuid, p_person uuid) returns void language plpgsql security definer set search_path = '' as $$
declare r text := hq.need(p_space, 'viewer'); theirs text;
begin
  perform 1 from hq.spaces where id = p_space for update;
  select role into theirs from hq.members where space = p_space and person = p_person;
  if theirs is null then return; end if;
  if p_person <> auth.uid() and (hq.rank(r) < 3 or hq.rank(theirs) >= hq.rank(r)) and r <> 'owner' then perform hq.no('Your role in this space doesn’t allow that'); end if;
  if theirs = 'owner' and not exists (select 1 from hq.members where space = p_space and role = 'owner' and person <> p_person) then perform hq.no('A space needs an owner. Make someone else the owner, or stop sharing it'); end if;
  delete from hq.members where space = p_space and person = p_person;
end $$;
create function public.hq_delete_space(p_space uuid) returns void language plpgsql security definer set search_path = '' as $$
begin perform hq.need(p_space, 'owner'); delete from hq.spaces where id = p_space; end $$;
create function public.hq_set_posting(p_space uuid, p_device text, p_device_name text) returns void language plpgsql security definer set search_path = '' as $$
begin perform hq.need(p_space, 'owner'); update hq.spaces set posting_device = left(p_device, 64), posting_name = left(p_device_name, 80) where id = p_space; end $$;

-- ---------- posts ----------
-- Everything new since last time, in one call. p_since: { "<space>": <last number seen> }.
create function public.hq_sync(p_since jsonb) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare me jsonb := public.hq_me();
begin
  return jsonb_build_object('me', me, 'spaces', (select coalesce(jsonb_agg(x.o), '[]') from (
    select jsonb_build_object('id', s.id, 'name', s.name, 'role', m.role, 'rev', s.rev, 'posting_device', s.posting_device, 'posting_name', s.posting_name,
      'people', (select count(*) from hq.members n where n.space = s.id),
      'posts', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'rev', p.rev, 'data', p.data, 'deleted', p.deleted, 'by', p.name) order by p.rev), '[]')
        from (select q.*, f.name from hq.posts q left join hq.profiles f on f.id = q.by_person where q.space = s.id and q.rev > coalesce((p_since ->> s.id::text)::bigint, 0) order by q.rev limit 200) p)) o
    from hq.members m join hq.spaces s on s.id = m.space where m.person = auth.uid() order by s.created_at) x));
end $$;
-- Saves one post. p_base = the number of the version the change was made on: if the post has moved on since, nothing is
-- written and the newer version comes back, so nobody's work is overwritten unseen.
create function public.hq_save(p_space uuid, p_id text, p_base bigint, p_data jsonb, p_deleted boolean, p_device text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r text := hq.need(p_space, 'editor'); cur hq.posts; n bigint; held text[] := array['approved', 'scheduled', 'publishing', 'published', 'failed']; poster text;
begin
  if p_id = '@space' and hq.rank(r) < 3 then perform hq.no('Only the owner or a manager can change this'); end if;
  select posting_device into poster from hq.spaces where id = p_space for update; -- one change at a time in a space
  select * into cur from hq.posts where space = p_space and id = p_id;
  if cur.id is not null and cur.rev <> p_base then
    return jsonb_build_object('clash', true, 'id', cur.id, 'rev', cur.rev, 'data', cur.data, 'deleted', cur.deleted, 'by', (select name from hq.profiles where id = cur.by_person));
  end if;
  if cur.id is null and p_base <> 0 then perform hq.no('This post isn’t in the space any more'); end if;
  if p_data is null or jsonb_typeof(p_data) <> 'object' or pg_column_size(p_data) > 300000 then perform hq.no('This post is too big to share'); end if;
  if r = 'editor' then
    if coalesce(cur.data ->> 'stage', '') = any(held) or (coalesce(p_data ->> 'stage', '') = any(held)) then perform hq.no('Only the owner or a manager can approve, schedule or change an approved post'); end if;
  end if;
  if p_id = '@space' and p_deleted then perform hq.no('That can’t be deleted'); end if;
  -- Sending: only the computer that posts for this space may take a post, and only once.
  if p_data -> 'meta:cook' ->> 'status' = 'sending' and (poster is distinct from p_device or coalesce(cur.data -> 'meta:cook' ->> 'status', '') in ('sending', 'sent', 'approve') and (cur.data -> 'meta:cook' ->> 'back') is null) then
    perform hq.no('Another computer posts for this space');
  end if;
  if cur.id is null and (select count(*) from hq.posts where space = p_space) >= 5000 then perform hq.no('This space is full'); end if;
  n := hq.bump(p_space);
  insert into hq.posts (space, id, rev, data, deleted, by_person) values (p_space, p_id, n, p_data, coalesce(p_deleted, false), auth.uid())
    on conflict (space, id) do update set rev = n, data = excluded.data, deleted = excluded.deleted, by_person = excluded.by_person, updated_at = now();
  if p_id = '@space' and length(trim(coalesce(p_data ->> 'name', ''))) between 1 and 120 then update hq.spaces set name = trim(p_data ->> 'name') where id = p_space; end if;
  return jsonb_build_object('rev', n);
end $$;

-- ---------- files ----------
insert into storage.buckets (id, name, public, file_size_limit) values ('hq', 'hq', false, 50000000) on conflict (id) do nothing;
-- Room for a file: false = it's there already. The whole project holds 900 MB (the free plan stops at 1 GB).
create function public.hq_add_file(p_space uuid, p_file text, p_size bigint) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform hq.need(p_space, 'editor');
  if exists (select 1 from storage.objects where bucket_id = 'hq' and name = p_space || '/' || p_file) then return false; end if;
  perform pg_advisory_xact_lock(4848);
  if (select coalesce(sum(size), 0) from hq.files) + p_size > 900000000 then perform hq.no('The shared file storage is full'); end if;
  insert into hq.files (space, file, size) values (p_space, p_file, p_size) on conflict (space, file) do update set size = excluded.size, created_at = now();
  return true;
end $$;
-- Files nobody needs any more: not on any post, or only on posts that went out over two weeks ago. (Each computer keeps
-- the copy it has.)
create function public.hq_old_files(p_space uuid) returns text[] language plpgsql stable security definer set search_path = '' as $$
begin
  perform hq.need(p_space, 'manager');
  return (select coalesce(array_agg(f.file), '{}') from hq.files f where f.space = p_space and f.created_at < now() - interval '2 days' and not exists (
    select 1 from hq.posts p where p.space = p_space and not p.deleted and strpos(p.data::text, f.file) > 0
      and not (p.data ->> 'stage' = 'published' and p.updated_at < now() - interval '14 days')));
end $$;
create function public.hq_drop_files(p_space uuid, p_files text[]) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform hq.need(p_space, 'manager');
  delete from hq.files f where f.space = p_space and f.file = any(p_files) and not exists (select 1 from storage.objects where bucket_id = 'hq' and name = p_space || '/' || f.file);
end $$;
-- May this person do that with the file "<space>/<file>"?
create function public.hq_may_file(p_name text, p_least text) returns boolean language plpgsql stable security definer set search_path = '' as $$
declare s uuid;
begin
  if p_name !~ '^[0-9a-f-]{36}/[0-9a-f]{64}$' then return false; end if;
  s := split_part(p_name, '/', 1)::uuid;
  return exists (select 1 from hq.members where space = s and person = auth.uid() and hq.rank(role) >= hq.rank(p_least))
    and (p_least <> 'editor' or exists (select 1 from hq.files where space = s and file = split_part(p_name, '/', 2)));
exception when invalid_text_representation then return false;
end $$;
create policy "hq files: members read" on storage.objects for select to authenticated using (bucket_id = 'hq' and public.hq_may_file(name, 'viewer'));
create policy "hq files: editors add" on storage.objects for insert to authenticated with check (bucket_id = 'hq' and public.hq_may_file(name, 'editor'));
create policy "hq files: managers clear" on storage.objects for delete to authenticated using (bucket_id = 'hq' and public.hq_may_file(name, 'manager'));

-- ---------- the HQ admin (the person who sends HQ out) ----------
create function hq.need_admin() returns void language plpgsql stable security definer set search_path = '' as $$
begin if not exists (select 1 from hq.profiles where id = hq.who() and admin) then perform hq.no('Only the HQ admin can do that'); end if; end $$;
create function public.hq_admin() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform hq.need_admin();
  return jsonb_build_object(
    'people', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'email', email, 'admin', admin, 'since', created_at, 'seen', seen_at) order by created_at), '[]') from hq.profiles),
    'codes', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'note', note, 'left', uses_left, 'expires', expires_at) order by created_at desc), '[]') from hq.codes where kind = 'account' and uses_left > 0 and expires_at > now()),
    'bytes', (select coalesce(sum(size), 0) from hq.files));
end $$;
create function public.hq_account_code(p_note text, p_uses int) returns text language plpgsql security definer set search_path = '' as $$
declare c text := hq.new_code();
begin
  perform hq.need_admin();
  insert into hq.codes (hash, kind, note, uses_left, expires_at, created_by) values (hq.fingerprint(c), 'account', left(p_note, 80), least(greatest(coalesce(p_uses, 1), 1), 100), now() + interval '30 days', auth.uid());
  return c;
end $$;
create function public.hq_reset_code(p_person uuid) returns text language plpgsql security definer set search_path = '' as $$
declare c text := hq.new_code();
begin
  perform hq.need_admin();
  if not exists (select 1 from hq.profiles where id = p_person) then perform hq.no('No such person'); end if;
  delete from hq.codes where kind = 'reset' and person = p_person;
  insert into hq.codes (hash, kind, person, expires_at, created_by) values (hq.fingerprint(c), 'reset', p_person, now() + interval '2 days', auth.uid());
  return c;
end $$;

-- ---------- only for the "account" function (signing up and new passwords) ----------
create function public.hq_take_code(p_code text) returns uuid language plpgsql security definer set search_path = '' as $$
begin return (hq.take(p_code, array['account', 'space'])).id; end $$;
create function public.hq_give_back(p_id uuid) returns void language sql security definer set search_path = '' as $$
  update hq.codes set uses_left = uses_left + 1 where id = p_id $$;
create function public.hq_welcome(p_id uuid, p_person uuid, p_name text, p_email text) returns void language plpgsql security definer set search_path = '' as $$
declare c hq.codes;
begin
  select * into c from hq.codes where id = p_id;
  insert into hq.profiles (id, name, email, admin) values (p_person, trim(p_name), lower(trim(p_email)), coalesce(c.makes_admin, false));
  if c.kind = 'space' then insert into hq.members (space, person, role) values (c.space, p_person, c.role); end if;
end $$;
-- A login that was made around the invite codes (no profile) must not keep that email from its owner.
create function public.hq_stray_login(p_email text) returns uuid language sql stable security definer set search_path = '' as $$
  select u.id from auth.users u where lower(u.email) = lower(trim(p_email)) and not exists (select 1 from hq.profiles p where p.id = u.id) $$;
create function public.hq_take_reset(p_email text, p_code text) returns uuid language plpgsql security definer set search_path = '' as $$
declare c hq.codes;
begin
  if not exists (select 1 from hq.codes k join hq.profiles f on f.id = k.person where k.hash = hq.fingerprint(p_code) and k.kind = 'reset' and f.email = lower(trim(p_email))) then perform hq.no('That code doesn’t work with this email'); end if;
  c := hq.take(p_code, array['reset']);
  delete from auth.sessions where user_id = c.person; -- signed out everywhere
  return c.person;
end $$;

-- Who may call what: nobody without a login; the last group only the "account" function.
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig, p.proname as name, n.nspname as ns from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'hq' or (n.nspname = 'public' and p.proname like 'hq\_%') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.ns = 'public' then
      if f.name in ('hq_take_code', 'hq_give_back', 'hq_welcome', 'hq_stray_login', 'hq_take_reset') then execute format('grant execute on function %s to service_role', f.sig);
      else execute format('grant execute on function %s to authenticated', f.sig); end if;
    end if;
  end loop;
end $$;
