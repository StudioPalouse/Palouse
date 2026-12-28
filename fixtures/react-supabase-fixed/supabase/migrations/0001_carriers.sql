-- Fixed: each table has row-level security, and its policy lets in only the person who owns the row.
create table carriers (
  id uuid primary key,
  owner_id uuid not null default auth.uid() references auth.users,
  name text not null,
  bank_account text
);
alter table carriers enable row level security;
create policy "owners only" on carriers for all to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
grant select, insert, update, delete on carriers to authenticated;

create table notes (
  id uuid primary key,
  owner_id uuid not null default auth.uid() references auth.users,
  carrier_id uuid references carriers,
  body text
);
alter table notes enable row level security;
create policy "owners only" on notes for all to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
grant select, insert, update, delete on notes to authenticated;
