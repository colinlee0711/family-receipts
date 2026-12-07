-- Family Receipts: cloud schema for Supabase (Postgres + Storage).
-- Privacy model (agreed with Colin): admins (Colin, SueLi) see and manage everything; members see only their own receipts.
-- Statements and statement lines are admin-only.

create table if not exists public.people (
  id uuid primary key,
  name text not null,
  role text not null default 'member' check (role in ('admin','member')),
  email text unique
);

create table if not exists public.cards (
  id uuid primary key,
  name text,
  last4 text not null check (last4 ~ '^[0-9]{4}$'),
  person_id uuid references public.people(id) on delete set null,
  main boolean not null default false
);

create table if not exists public.statements (
  id uuid primary key,
  label text,
  statement_date date,
  status text not null default 'open' check (status in ('open','closed')),
  file_key text,
  file_name text,
  created_at timestamptz not null default now(),
  closed_at timestamptz
);

create table if not exists public.lines (
  id uuid primary key,
  statement_id uuid not null references public.statements(id) on delete cascade,
  card_last4 text,
  date date not null,
  description text,
  amount numeric(12,2) not null,
  fx_note text,
  kind text not null default 'charge' check (kind in ('charge','credit','payment','fee')),
  status text not null default 'open' check (status in ('open','no_receipt')),
  note text
);
create index if not exists lines_statement_idx on public.lines(statement_id);

create table if not exists public.receipts (
  id uuid primary key,
  person_id uuid not null references public.people(id),
  card_id uuid references public.cards(id) on delete set null,
  date date not null,
  amount numeric(12,2) not null,
  currency text not null default 'SGD',
  amount_sgd numeric(12,2),
  sgd_from_statement boolean default false,
  merchant text,
  category text,
  note text,
  keep boolean not null default false,
  file_key text,
  file_name text,
  file_type text,
  hash text,
  line_id uuid references public.lines(id) on delete set null,
  match_score real,
  match_type text,
  match_unsure boolean default false,
  created_at timestamptz not null default now(),
  created_by uuid
);
create index if not exists receipts_person_idx on public.receipts(person_id);
create index if not exists receipts_line_idx on public.receipts(line_id);
create index if not exists receipts_date_idx on public.receipts(date);
create index if not exists cards_person_idx on public.cards(person_id);

create table if not exists public.settings (
  id text primary key,
  retention_months int not null default 3 check (retention_months in (1,3,6))
);

-- Helpers. security definer so policies can read people without recursion.
create or replace function public.my_person_id() returns uuid
  language sql stable security definer set search_path = public as
$$ select id from public.people where lower(email) = lower(auth.jwt() ->> 'email') limit 1 $$;

create or replace function public.is_admin() returns boolean
  language sql stable security definer set search_path = public as
$$ select exists(select 1 from public.people where lower(email) = lower(auth.jwt() ->> 'email') and role = 'admin') $$;

create or replace function public.is_member() returns boolean
  language sql stable security definer set search_path = public as
$$ select exists(select 1 from public.people where lower(email) = lower(auth.jwt() ->> 'email')) $$;

-- The first person to sign in becomes admin, only while the family list is empty.
create or replace function public.claim_admin(p_name text) returns uuid
  language plpgsql security definer set search_path = public as
$$
declare new_id uuid := gen_random_uuid();
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  lock table public.people in exclusive mode;
  if exists(select 1 from public.people) then raise exception 'family already set up'; end if;
  insert into public.people(id, name, role, email) values (new_id, p_name, 'admin', lower(auth.jwt() ->> 'email'));
  insert into public.settings(id, retention_months) values ('main', 3) on conflict do nothing;
  return new_id;
end $$;
revoke all on function public.claim_admin(text) from public, anon;
grant execute on function public.claim_admin(text) to authenticated;
revoke all on function public.my_person_id() from public, anon;
revoke all on function public.is_admin() from public, anon;
revoke all on function public.is_member() from public, anon;
grant execute on function public.my_person_id() to authenticated;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.is_member() to authenticated;

alter table public.people enable row level security;
alter table public.cards enable row level security;
alter table public.statements enable row level security;
alter table public.lines enable row level security;
alter table public.receipts enable row level security;
alter table public.settings enable row level security;

-- people, cards, settings: every family member can read; only admins change.
create policy people_read on public.people for select to authenticated using ((select public.is_member()));
create policy people_write on public.people for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy cards_read on public.cards for select to authenticated using ((select public.is_member()));
create policy cards_write on public.cards for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy settings_read on public.settings for select to authenticated using ((select public.is_member()));
create policy settings_write on public.settings for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

-- statements and lines: admin only.
create policy statements_admin on public.statements for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy lines_admin on public.lines for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

-- receipts: own rows, or everything for admins.
create policy receipts_own on public.receipts for all to authenticated
  using ((select public.is_admin()) or person_id = (select public.my_person_id()))
  with check ((select public.is_admin()) or person_id = (select public.my_person_id()));

-- Storage: one private bucket. receipts/<person_id>/<file>, statements/<file>.
insert into storage.buckets (id, name, public, file_size_limit)
values ('files', 'files', false, 26214400)
on conflict (id) do nothing;

create policy files_admin on storage.objects for all to authenticated
  using (bucket_id = 'files' and (select public.is_admin()))
  with check (bucket_id = 'files' and (select public.is_admin()));
create policy files_own_receipts on storage.objects for all to authenticated
  using (bucket_id = 'files' and (storage.foldername(name))[1] = 'receipts' and (storage.foldername(name))[2] = (select public.my_person_id())::text)
  with check (bucket_id = 'files' and (storage.foldername(name))[1] = 'receipts' and (storage.foldername(name))[2] = (select public.my_person_id())::text);

-- v0.2: statements photographed as several pages
alter table public.statements add column if not exists page_keys text[];
