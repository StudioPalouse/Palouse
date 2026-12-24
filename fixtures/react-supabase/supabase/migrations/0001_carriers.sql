-- Planted for Milestone 2: no row-level security.
create table carriers (id uuid primary key, name text not null, bank_account text);

-- Planted for Milestone 2: security is on, but the policy lets everyone in.
create table notes (id uuid primary key, carrier_id uuid references carriers, body text);
alter table notes enable row level security;
create policy "anyone" on notes using (true);
