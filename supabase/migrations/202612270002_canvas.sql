-- Apply after 202612270001_initial_schema.sql.
-- Editing an item should move its project to the top of the recent list.
create function public.touch_project_from_item()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.projects
  set updated_at = now()
  where id = new.project_id and user_id = new.user_id;
  return new;
end;
$$;

create trigger items_touch_project_after_insert
  after insert on public.items
  for each row execute function public.touch_project_from_item();
create trigger items_touch_project_after_update
  after update of x, y, width, height, z_index, content, deleted_at on public.items
  for each row execute function public.touch_project_from_item();

revoke execute on function public.touch_project_from_item() from public, anon, authenticated;

-- A single transaction copies the project and its text/note items together.
-- Media copying will be added with the upload phase.
create function public.duplicate_project(source_project_id uuid)
returns public.projects
language plpgsql
security invoker
set search_path = ''
as $$
declare
  source public.projects;
  copied_project public.projects;
begin
  select * into source
  from public.projects
  where id = source_project_id and user_id = auth.uid() and deleted_at is null;
  if not found then
    raise exception 'Project not found or inaccessible';
  end if;

  if exists (
    select 1 from public.items
    where project_id = source_project_id and deleted_at is null
      and type not in ('text', 'note')
  ) then
    raise exception 'This project has media items that cannot be copied yet';
  end if;

  insert into public.projects (user_id, title, pinned)
  values (auth.uid(), left(source.title, 195) || ' copy', false)
  returning * into copied_project;

  insert into public.items (project_id, user_id, type, x, y, width, height, z_index, content)
  select copied_project.id, auth.uid(), type, x, y, width, height, z_index, content
  from public.items
  where project_id = source_project_id and deleted_at is null;

  select * into copied_project from public.projects where id = copied_project.id;
  return copied_project;
end;
$$;

revoke all on function public.duplicate_project(uuid) from public, anon;
grant execute on function public.duplicate_project(uuid) to authenticated;
