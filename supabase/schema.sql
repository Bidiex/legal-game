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

-- =============================================
-- Temporizador por ronda + sesión del juego
-- (redefine funciones anteriores; ejecutar después de todo lo de arriba)
-- =============================================
alter table public.lg_rounds add column if not exists ends_at timestamptz;
alter table public.lg_rounds add column if not exists duration_s int;

create table if not exists public.lg_settings (
  id            int primary key default 1 check (id = 1),
  round_seconds int not null default 0 check (round_seconds between 0 and 600),
  game_active   boolean not null default false
);
alter table public.lg_settings add column if not exists game_active boolean not null default false;
insert into public.lg_settings (id) values (1) on conflict (id) do nothing;
alter table public.lg_settings enable row level security;
drop policy if exists lg_settings_read on public.lg_settings;
create policy lg_settings_read on public.lg_settings for select to anon, authenticated using (true);

do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'lg_settings') then
    alter publication supabase_realtime add table public.lg_settings;
  end if;
end $$;

-- ¿Está abierto el juego? Si el host lo terminó, los invitados no pueden leer nada.
create or replace function public.lg_game_active()
returns boolean language sql stable security definer
set search_path = public as $$
  select coalesce((select game_active from lg_settings where id = 1), false);
$$;

drop policy if exists lg_people_read on public.lg_people;
create policy lg_people_read on public.lg_people for select to anon, authenticated using (public.lg_game_active());
drop policy if exists lg_rounds_read on public.lg_rounds;
create policy lg_rounds_read on public.lg_rounds for select to anon, authenticated using (public.lg_game_active());
drop policy if exists lg_votes_read on public.lg_votes;
create policy lg_votes_read on public.lg_votes for select to anon, authenticated using (public.lg_game_active());

create or replace function public.lg_server_now()
returns timestamptz language sql stable as $$ select now() $$;

create or replace function public.lg_admin_set_active(p_pin text, p_active boolean)
returns void language plpgsql security definer
set search_path = public, extensions as $$
begin
  if not lg_pin_ok(p_pin) then raise exception 'pin_invalido'; end if;
  update lg_settings set game_active = coalesce(p_active, false) where id = 1;
  if not coalesce(p_active, false) then
    update lg_rounds set status = 'closed', closed_at = now() where status = 'open';
  end if;
end $$;

create or replace function public.lg_admin_set_timer(p_pin text, p_seconds int)
returns void language plpgsql security definer
set search_path = public, extensions as $$
begin
  if not lg_pin_ok(p_pin) then raise exception 'pin_invalido'; end if;
  if p_seconds is null or p_seconds < 0 or p_seconds > 600 then raise exception 'tiempo_invalido'; end if;
  update lg_settings set round_seconds = p_seconds where id = 1;
end $$;

drop function if exists public.lg_admin_new_round(text);
create or replace function public.lg_admin_new_round(p_pin text, p_seconds int default null)
returns public.lg_rounds language plpgsql security definer
set search_path = public, extensions as $$
declare r lg_rounds; s int;
begin
  if not lg_pin_ok(p_pin) then raise exception 'pin_invalido'; end if;
  s := coalesce(p_seconds, (select round_seconds from lg_settings where id = 1), 0);
  update lg_rounds set status = 'closed', closed_at = now() where status = 'open';
  insert into lg_rounds (number, ends_at, duration_s)
    values ((select coalesce(max(number), 0) + 1 from lg_rounds),
            case when s > 0 then now() + make_interval(secs => s) end,
            nullif(s, 0))
    returning * into r;
  return r;
end $$;

drop function if exists public.lg_admin_reopen_round(text);
create or replace function public.lg_admin_reopen_round(p_pin text, p_seconds int default null)
returns void language plpgsql security definer
set search_path = public, extensions as $$
declare s int;
begin
  if not lg_pin_ok(p_pin) then raise exception 'pin_invalido'; end if;
  s := coalesce(p_seconds, (select round_seconds from lg_settings where id = 1), 0);
  update lg_rounds set status = 'open', closed_at = null,
         ends_at = case when s > 0 then now() + make_interval(secs => s) end,
         duration_s = nullif(s, 0)
   where id = (select id from lg_rounds order by id desc limit 1);
end $$;

create or replace function public.lg_admin_extend_round(p_pin text, p_seconds int)
returns void language plpgsql security definer
set search_path = public, extensions as $$
begin
  if not lg_pin_ok(p_pin) then raise exception 'pin_invalido'; end if;
  if p_seconds is null or p_seconds <= 0 or p_seconds > 600 then raise exception 'tiempo_invalido'; end if;
  update lg_rounds
     set ends_at = greatest(ends_at, now()) + make_interval(secs => p_seconds),
         duration_s = duration_s + p_seconds
   where id = (select id from lg_rounds order by id desc limit 1)
     and status = 'open' and ends_at is not null;
end $$;

-- Cierra la ronda si su tiempo venció. La llama cualquier cliente; no hace nada si no venció.
create or replace function public.lg_close_if_expired()
returns void language sql security definer
set search_path = public, extensions as $$
  update lg_rounds set status = 'closed', closed_at = ends_at
   where status = 'open' and ends_at is not null and now() > ends_at + interval '1 second';
$$;

create or replace function public.lg_vote(p_round bigint, p_person bigint, p_device uuid)
returns void language plpgsql security definer
set search_path = public, extensions as $$
declare r lg_rounds;
begin
  if not lg_game_active() then raise exception 'juego_cerrado'; end if;
  select * into r from lg_rounds order by id desc limit 1;
  if r.id is null or r.id <> p_round or r.status <> 'open'
     or (r.ends_at is not null and now() > r.ends_at + interval '1 second') then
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

grant execute on function public.lg_game_active()                       to anon, authenticated;
grant execute on function public.lg_server_now()                        to anon, authenticated;
grant execute on function public.lg_admin_set_active(text, boolean)     to anon, authenticated;
grant execute on function public.lg_admin_set_timer(text, int)          to anon, authenticated;
grant execute on function public.lg_admin_new_round(text, int)          to anon, authenticated;
grant execute on function public.lg_admin_reopen_round(text, int)       to anon, authenticated;
grant execute on function public.lg_admin_extend_round(text, int)       to anon, authenticated;
grant execute on function public.lg_close_if_expired()                  to anon, authenticated;
grant execute on function public.lg_vote(bigint, bigint, uuid)          to anon, authenticated;

-- =============================================
-- Participantes con foto (los crea el host uno a uno)
-- La foto se guarda ya recortada y comprimida (JPEG ~256px) como data URL.
-- photo_v sube cada vez que cambia la foto: los clientes solo descargan
-- las fotos nuevas y el resto lo sacan de su caché.
-- =============================================
alter table public.lg_people add column if not exists photo   text;
alter table public.lg_people add column if not exists photo_v int not null default 0;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'lg_people_photo_chk') then
    alter table public.lg_people add constraint lg_people_photo_chk check (
      photo is null or (length(photo) <= 400000 and photo ~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$')
    );
  end if;
end $$;

drop function if exists public.lg_admin_set_people(text, text[]);

-- Crea un participante. Si ya existió y fue quitado, lo recupera (conserva sus votos).
create or replace function public.lg_admin_add_person(p_pin text, p_name text, p_photo text default null)
returns public.lg_people language plpgsql security definer
set search_path = public, extensions as $$
declare n text := btrim(coalesce(p_name, '')); r lg_people;
begin
  if not lg_pin_ok(p_pin) then raise exception 'pin_invalido'; end if;
  if n = '' or length(n) > 60 then raise exception 'nombre_invalido'; end if;
  if exists (select 1 from lg_people where lower(name) = lower(n) and active) then
    raise exception 'nombre_repetido';
  end if;
  insert into lg_people (name, sort, active, photo, photo_v)
    values (n, (select coalesce(max(sort), 0) + 1 from lg_people where active), true, p_photo, 1)
    on conflict (name) do update
      set active = true, sort = excluded.sort, photo = excluded.photo, photo_v = lg_people.photo_v + 1
    returning * into r;
  return r;
end $$;

-- Edita nombre y/o foto. p_photo null = deja la foto; p_clear_photo = la quita.
create or replace function public.lg_admin_update_person(
  p_pin text, p_id bigint, p_name text, p_photo text default null, p_clear_photo boolean default false)
returns void language plpgsql security definer
set search_path = public, extensions as $$
declare n text := btrim(coalesce(p_name, ''));
begin
  if not lg_pin_ok(p_pin) then raise exception 'pin_invalido'; end if;
  if n = '' or length(n) > 60 then raise exception 'nombre_invalido'; end if;
  if exists (select 1 from lg_people where lower(name) = lower(n) and id <> p_id) then
    raise exception 'nombre_repetido';
  end if;
  update lg_people set
    name    = n,
    photo   = case when p_clear_photo then null when p_photo is not null then p_photo else photo end,
    photo_v = case when p_clear_photo or p_photo is not null then photo_v + 1 else photo_v end
  where id = p_id and active;
  if not found then raise exception 'persona_invalida'; end if;
end $$;

-- Quita a un participante del juego (no se borra, para conservar los votos).
create or replace function public.lg_admin_remove_person(p_pin text, p_id bigint)
returns void language plpgsql security definer
set search_path = public, extensions as $$
begin
  if not lg_pin_ok(p_pin) then raise exception 'pin_invalido'; end if;
  update lg_people set active = false where id = p_id;
end $$;

-- Mueve a un participante una posición arriba (-1) o abajo (+1).
create or replace function public.lg_admin_move_person(p_pin text, p_id bigint, p_dir int)
returns void language plpgsql security definer
set search_path = public, extensions as $$
declare me lg_people; other lg_people;
begin
  if not lg_pin_ok(p_pin) then raise exception 'pin_invalido'; end if;
  select * into me from lg_people where id = p_id and active;
  if me.id is null then raise exception 'persona_invalida'; end if;
  if p_dir < 0 then
    select * into other from lg_people where active and (sort, id) < (me.sort, me.id) order by sort desc, id desc limit 1;
  else
    select * into other from lg_people where active and (sort, id) > (me.sort, me.id) order by sort, id limit 1;
  end if;
  if other.id is null then return; end if;
  if other.sort = me.sort then
    other.sort := me.sort + case when p_dir < 0 then -1 else 1 end;
  end if;
  update lg_people set sort = other.sort where id = me.id;
  update lg_people set sort = me.sort    where id = other.id;
end $$;

grant execute on function public.lg_admin_add_person(text, text, text)                     to anon, authenticated;
grant execute on function public.lg_admin_update_person(text, bigint, text, text, boolean) to anon, authenticated;
grant execute on function public.lg_admin_remove_person(text, bigint)                      to anon, authenticated;
grant execute on function public.lg_admin_move_person(text, bigint, int)                   to anon, authenticated;

-- =============================================
-- Intro de ronda: la pantalla "¡Ronda N!" no le quita tiempo a la votación.
-- La cuenta regresiva arranca en starts_at (unos segundos después de abrir la
-- ronda); ends_at = starts_at + duración. Ejecutar después de todo lo de arriba.
-- =============================================
alter table public.lg_rounds add column if not exists starts_at timestamptz;

create or replace function public.lg_admin_new_round(p_pin text, p_seconds int default null)
returns public.lg_rounds language plpgsql security definer
set search_path = public, extensions as $$
declare r lg_rounds; s int; intro interval := interval '4 seconds';
begin
  if not lg_pin_ok(p_pin) then raise exception 'pin_invalido'; end if;
  s := coalesce(p_seconds, (select round_seconds from lg_settings where id = 1), 0);
  update lg_rounds set status = 'closed', closed_at = now() where status = 'open';
  insert into lg_rounds (number, starts_at, ends_at, duration_s)
    values ((select coalesce(max(number), 0) + 1 from lg_rounds),
            case when s > 0 then now() + intro end,
            case when s > 0 then now() + intro + make_interval(secs => s) end,
            nullif(s, 0))
    returning * into r;
  return r;
end $$;

-- Reabrir no muestra la intro: el tiempo corre de inmediato.
create or replace function public.lg_admin_reopen_round(p_pin text, p_seconds int default null)
returns void language plpgsql security definer
set search_path = public, extensions as $$
declare s int;
begin
  if not lg_pin_ok(p_pin) then raise exception 'pin_invalido'; end if;
  s := coalesce(p_seconds, (select round_seconds from lg_settings where id = 1), 0);
  update lg_rounds set status = 'open', closed_at = null,
         starts_at = case when s > 0 then now() end,
         ends_at = case when s > 0 then now() + make_interval(secs => s) end,
         duration_s = nullif(s, 0)
   where id = (select id from lg_rounds order by id desc limit 1);
end $$;

grant execute on function public.lg_admin_new_round(text, int)    to anon, authenticated;
grant execute on function public.lg_admin_reopen_round(text, int) to anon, authenticated;
