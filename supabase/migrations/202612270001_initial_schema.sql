-- Run this once in a new Supabase project (or through Supabase CLI migrations).
create extension if not exists pgcrypto;

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null default 'Untitled project' check (char_length(btrim(title)) between 1 and 200),
  pinned boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (id, user_id)
);

create table public.items (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  type text not null check (type in ('image', 'text', 'note', 'link', 'voice', 'file')),
  x double precision not null default 0,
  y double precision not null default 0,
  width double precision not null default 320 check (width > 0),
  height double precision not null default 180 check (height > 0),
  z_index integer not null default 0,
  content jsonb not null default '{}'::jsonb check (jsonb_typeof(content) = 'object'),
  storage_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint items_project_owner_fk foreign key (project_id, user_id)
    references public.projects (id, user_id) on delete cascade
);

create index projects_by_recent on public.projects (user_id, pinned desc, updated_at desc)
  where deleted_at is null;
create index projects_trash on public.projects (user_id, deleted_at desc)
  where deleted_at is not null;
create index items_by_project on public.items (project_id, deleted_at, z_index);

create function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger projects_touch_updated_at before update on public.projects
  for each row execute function public.touch_updated_at();
create trigger items_touch_updated_at before update on public.items
  for each row execute function public.touch_updated_at();

alter table public.projects enable row level security;
alter table public.items enable row level security;

revoke all on public.projects, public.items from public, anon;
grant select, insert, update on public.projects, public.items to authenticated;
revoke execute on function public.touch_updated_at() from public, anon, authenticated;

create policy "Users read their projects" on public.projects
  for select to authenticated using (user_id = (select auth.uid()));
create policy "Users create their projects" on public.projects
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "Users update their projects" on public.projects
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "Users read their items" on public.items
  for select to authenticated using (user_id = (select auth.uid()));
create policy "Users create items in their projects" on public.items
  for insert to authenticated with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.user_id = (select auth.uid()) and p.deleted_at is null
    )
  );
create policy "Users update items in their projects" on public.items
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.user_id = (select auth.uid())
    )
  );

insert into storage.buckets (id, name, public)
values ('project-files', 'project-files', false)
on conflict (id) do update set public = false;

-- Paths must be {user_id}/{project_id}/{file_name}. The project must belong
-- to the signed-in user. owner_id also prevents a user from claiming files
-- created by a different principal under a matching path.
create policy "Users read their project files" on storage.objects
  for select to authenticated using (
    bucket_id = 'project-files'
    and owner_id = (select auth.uid()::text)
    and (storage.foldername(name))[1] = (select auth.uid()::text)
    and exists (
      select 1 from public.projects p
      where p.id::text = (storage.foldername(name))[2]
        and p.user_id = (select auth.uid())
    )
  );
create policy "Users upload to active projects" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'project-files'
    and owner_id = (select auth.uid()::text)
    and array_length(storage.foldername(name), 1) = 2
    and (storage.foldername(name))[1] = (select auth.uid()::text)
    and exists (
      select 1 from public.projects p
      where p.id::text = (storage.foldername(name))[2]
        and p.user_id = (select auth.uid()) and p.deleted_at is null
    )
  );
create policy "Users replace their project files" on storage.objects
  for update to authenticated
  using (
    bucket_id = 'project-files'
    and owner_id = (select auth.uid()::text)
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  )
  with check (
    bucket_id = 'project-files'
    and owner_id = (select auth.uid()::text)
    and array_length(storage.foldername(name), 1) = 2
    and (storage.foldername(name))[1] = (select auth.uid()::text)
    and exists (
      select 1 from public.projects p
      where p.id::text = (storage.foldername(name))[2]
        and p.user_id = (select auth.uid()) and p.deleted_at is null
    )
  );
create policy "Users remove their project files" on storage.objects
  for delete to authenticated using (
    bucket_id = 'project-files'
    and owner_id = (select auth.uid()::text)
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );
