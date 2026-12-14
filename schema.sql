-- AdPilot database. Run once: Supabase dashboard > SQL Editor > New query > paste > Run.

-- One row per campaign. `data` holds the whole campaign as JSON:
-- settings, ad groups, ads, keywords and daily stats.
create table if not exists campaigns (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  data jsonb not null,
  created_at timestamptz not null default now()
);

-- Change history, newest first in the app.
create table if not exists history (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  ts timestamptz not null default now(),
  by_name text not null,
  campaign text not null,
  change text not null
);

-- Signed-in users may use the tables; row-level security below still limits them to their own rows.
grant select, insert, update, delete on campaigns, history to authenticated;
grant usage on all sequences in schema public to authenticated;

-- Row-level security: each user can only read and write their own rows.
alter table campaigns enable row level security;
alter table history enable row level security;

create policy "own campaigns" on campaigns for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

create policy "own history" on history for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
