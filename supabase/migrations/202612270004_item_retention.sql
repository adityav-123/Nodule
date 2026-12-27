-- Canvas items are soft-deleted in the app. Purge their rows after 30 days.
-- Storage objects are queued here, then removed by the scheduled Edge Function
-- through the Storage API. Never delete from storage.objects with SQL.

create table public.canvas_storage_cleanup (
  path text primary key check (path <> ''),
  queued_at timestamptz not null default now()
);

alter table public.canvas_storage_cleanup enable row level security;
revoke all on public.canvas_storage_cleanup from public, anon, authenticated;
grant select, insert, delete on public.canvas_storage_cleanup to service_role;
grant delete on public.items to service_role;

create index items_expired_cleanup on public.items (deleted_at, id)
  where deleted_at is not null;
create index items_storage_path_lookup on public.items (storage_path)
  where storage_path is not null;
create index items_thumbnail_path_lookup on public.items ((content->>'thumbPath'))
  where content ? 'thumbPath';

create function public.purge_expired_canvas_items(batch_limit integer default 100)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  removed_count integer;
begin
  with candidates as (
    select id from public.items
    where deleted_at < now() - interval '30 days'
    order by deleted_at, id
    limit least(greatest(coalesce(batch_limit, 100), 1), 200)
    for update skip locked
  ), removed as (
    delete from public.items i using candidates c
    where i.id = c.id and i.deleted_at < now() - interval '30 days'
    returning i.user_id, i.project_id, i.storage_path, i.content
  ), paths as (
    select distinct file_path
    from removed r
    cross join lateral (values (r.storage_path), (r.content->>'thumbPath')) as f(file_path)
    where file_path is not null
      and file_path like r.user_id::text || '/' || r.project_id::text || '/%'
  ), queued as (
    insert into public.canvas_storage_cleanup (path)
    select file_path from paths
    on conflict (path) do nothing
    returning path
  )
  select (select count(*) from removed) into removed_count
  from (select count(*) from queued) as completed_queue;

  return removed_count;
end;
$$;

create function public.canvas_path_in_use(file_path text)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (
    select 1 from public.items
    where storage_path = file_path or content->>'thumbPath' = file_path
  );
$$;

revoke all on function public.purge_expired_canvas_items(integer) from public, anon, authenticated;
revoke all on function public.canvas_path_in_use(text) from public, anon, authenticated;
grant execute on function public.purge_expired_canvas_items(integer) to service_role;
grant execute on function public.canvas_path_in_use(text) to service_role;
