-- Apply after 202612270003_canvas_tools.sql before deploying structured canvas cards.
-- Existing item and project ownership RLS policies also cover these types.
alter table public.items drop constraint if exists items_type_check;
alter table public.items add constraint items_type_check
  check (type in ('image', 'text', 'note', 'link', 'voice', 'file', 'frame', 'stroke', 'arrow', 'table', 'todo', 'checklist', 'code'));
