-- =============================================
-- Legal Game — esquema (vive en el Supabase de Album Corp)
-- Todas las tablas y funciones llevan prefijo lg_ para no mezclarse.
-- Pegar completo en Supabase > SQL Editor y ejecutar.
-- =============================================

create extension if not exists pgcrypto with schema extensions;

-- ── Tablas ────────────────────────────────────
create table if not exists public.lg_config (
  id             int primary key default 1 check (id = 1),
  admin_pin_hash text not null
);

create table if not exists public.lg_people (
  id         bigserial primary key,
  name       text not null unique,
  sort       int  not null default 0,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.lg_rounds (
  id         bigserial primary key,
  number     int  not null,
  status     text not null default 'open' check (status in ('open','closed')),
  created_at timestamptz not null default now(),
  closed_at  timestamptz
);

create table if not exists public.lg_votes (
  id         bigserial primary key,
  round_id   bigint not null references public.lg_rounds(id) on delete cascade,
  person_id  bigint not null references public.lg_people(id) on delete cascade,
  device_id  uuid   not null,
  created_at timestamptz not null default now(),
  unique (round_id, device_id)
);

create index if not exists lg_votes_round_idx on public.lg_votes(round_id);

-- ── RLS: lectura pública, escritura solo vía funciones ──
alter table public.lg_config enable row level security;
alter table public.lg_people enable row level security;
alter table public.lg_rounds enable row level security;
alter table public.lg_votes  enable row level security;

drop policy if exists lg_people_read on public.lg_people;
create policy lg_people_read on public.lg_people for select to anon, authenticated using (true);
drop policy if exists lg_rounds_read on public.lg_rounds;
create policy lg_rounds_read on public.lg_rounds for select to anon, authenticated using (true);
drop policy if exists lg_votes_read on public.lg_votes;
create policy lg_votes_read on public.lg_votes for select to anon, authenticated using (true);
-- lg_config: sin políticas => nadie la lee desde el cliente.

-- ── Funciones ─────────────────────────────────
create or replace function public.lg_pin_ok(p_pin text)
returns boolean language sql stable security definer
set search_path = public, extensions as $$
  select exists (
    select 1 from lg_config
    where admin_pin_hash = extensions.crypt(coalesce(p_pin, ''), admin_pin_hash)
  );
$$;

create or replace function public.lg_admin_verify(p_pin text)
returns boolean language plpgsql security definer
set search_path = public, extensions as $$
begin
  perform pg_sleep(0.4); -- frena fuerza bruta
  return lg_pin_ok(p_pin);
end $$;

create or replace function public.lg_vote(p_round bigint, p_person bigint, p_device uuid)
returns void language plpgsql security definer
set search_path = public, extensions as $$
declare r lg_rounds;
begin
  select * into r from lg_rounds order by id desc limit 1;
  if r.id is null or r.id <> p_round or r.status <> 'open' then
    raise exception 'ronda_cerrada';
  end if;
  if not exists (select 1 from lg_people where id = p_person and active) then
    raise exception 'persona_invalida';
  end if;
  begin
    insert into lg_votes (round_id, person_id, device_id) values (p_round, p_person, p_device);
  exception when unique_violation then
    raise exception 'ya_votaste';
  end;
end $$;

create or replace function public.lg_admin_new_round(p_pin text)
returns public.lg_rounds language plpgsql security definer
set search_path = public, extensions as $$
declare r lg_rounds;
begin
  if not lg_pin_ok(p_pin) then raise exception 'pin_invalido'; end if;
  update lg_rounds set status = 'closed', closed_at = now() where status = 'open';
  insert into lg_rounds (number)
    values ((select coalesce(max(number), 0) + 1 from lg_rounds))
    returning * into r;
  return r;
end $$;

create or replace function public.lg_admin_close_round(p_pin text)
returns void language plpgsql security definer
set search_path = public, extensions as $$
begin
  if not lg_pin_ok(p_pin) then raise exception 'pin_invalido'; end if;
  update lg_rounds set status = 'closed', closed_at = now() where status = 'open';
end $$;

create or replace function public.lg_admin_reopen_round(p_pin text)
returns void language plpgsql security definer
set search_path = public, extensions as $$
begin
  if not lg_pin_ok(p_pin) then raise exception 'pin_invalido'; end if;
  update lg_rounds set status = 'open', closed_at = null
   where id = (select id from lg_rounds order by id desc limit 1);
end $$;

-- Reemplaza la lista de personas (una por elemento, en orden).
-- Las que ya no están se desactivan (no se borran, para conservar votos).
create or replace function public.lg_admin_set_people(p_pin text, p_names text[])
returns void language plpgsql security definer
set search_path = public, extensions as $$
declare i int := 0; n text;
begin
  if not lg_pin_ok(p_pin) then raise exception 'pin_invalido'; end if;
  update lg_people set active = false;
  foreach n in array p_names loop
    n := btrim(n);
    continue when n = '';
    i := i + 1;
    insert into lg_people (name, sort, active) values (n, i, true)
      on conflict (name) do update set sort = excluded.sort, active = true;
  end loop;
end $$;

-- Borra todas las rondas y votos (empezar de cero).
create or replace function public.lg_admin_reset(p_pin text)
returns void language plpgsql security definer
set search_path = public, extensions as $$
begin
  if not lg_pin_ok(p_pin) then raise exception 'pin_invalido'; end if;
  delete from lg_votes where true;
  delete from lg_rounds where true;
end $$;

revoke all on function public.lg_pin_ok(text) from public, anon, authenticated;
grant execute on function public.lg_admin_verify(text)              to anon, authenticated;
grant execute on function public.lg_vote(bigint, bigint, uuid)      to anon, authenticated;
grant execute on function public.lg_admin_new_round(text)           to anon, authenticated;
grant execute on function public.lg_admin_close_round(text)         to anon, authenticated;
grant execute on function public.lg_admin_reopen_round(text)        to anon, authenticated;
grant execute on function public.lg_admin_set_people(text, text[])  to anon, authenticated;
grant execute on function public.lg_admin_reset(text)               to anon, authenticated;

-- ── Realtime ──────────────────────────────────
do $$
declare t text;
begin
  foreach t in array array['lg_people','lg_rounds','lg_votes'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ── Personas a votar ──────────────────────────
insert into public.lg_people (name, sort) values
  ('Silenia Camargo',   1),
  ('Angélica Gomez',    2),
  ('Camila Saumeth',    3),
  ('Kelly Gomez',       4),
  ('Santiago Gomez',    5),
  ('Margarita Ulloque', 6),
  ('Nayeth Fayad',      7),
  ('Mayerlis Sierra',   8),
  ('Sara Zubieta',      9),
  ('Jorge Navarro',    10)
on conflict (name) do update set sort = excluded.sort, active = true;

-- ── PIN del host ──────────────────────────────
-- Cambia 'CAMBIA-ESTE-PIN' por tu PIN antes de ejecutar (o ejecuta solo esta línea luego para cambiarlo).
insert into public.lg_config (id, admin_pin_hash)
values (1, extensions.crypt('CAMBIA-ESTE-PIN', extensions.gen_salt('bf')))
on conflict (id) do update set admin_pin_hash = excluded.admin_pin_hash;
