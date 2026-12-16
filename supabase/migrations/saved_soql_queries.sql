begin;
set local lock_timeout = '2s';
create table public.saved_soql_queries (
  id uuid not null default gen_random_uuid (),
  user_id uuid not null,
  soql text not null,
  created_at timestamp with time zone null default now(),
  updated_at timestamp with time zone null default now(),
  constraint saved_soql_queries_pkey primary key (id),
  constraint saved_soql_queries_user_id_fkey foreign KEY (user_id) references auth.users (id) on delete CASCADE,
  constraint saved_soql_queries_soql_len check (char_length(soql) between 1 and 20000)
) TABLESPACE pg_default;

create index IF not exists idx_saved_soql_user on public.saved_soql_queries using btree (user_id, created_at desc) TABLESPACE pg_default;

create trigger trg_saved_soql_touch BEFORE
update on saved_soql_queries for EACH row
execute function public.touch_updated_at();
-- saved_soql_queries：仅本人可读写自己记下的查询
alter table public.saved_soql_queries enable row level security;
create policy "saved_soql_select" on public.saved_soql_queries
  as PERMISSIVE for SELECT to authenticated
  using (auth.uid() = user_id);
create policy "saved_soql_insert" on public.saved_soql_queries
  as PERMISSIVE for INSERT to authenticated
  with check (auth.uid() = user_id);
create policy "saved_soql_update" on public.saved_soql_queries
  as PERMISSIVE for UPDATE to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
create policy "saved_soql_delete" on public.saved_soql_queries
  as PERMISSIVE for DELETE to authenticated
  using (auth.uid() = user_id);
grant select,insert,update,delete on public.saved_soql_queries to authenticated;
commit;
