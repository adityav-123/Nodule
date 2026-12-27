-- Apply after 202612270002_canvas.sql and before deploying the new canvas tools.
-- These are still ordinary items, covered by the existing owner and project RLS policies.
alter table public.items drop constraint if exists items_type_check;
alter table public.items add constraint items_type_check
  check (type in ('image', 'text', 'note', 'link', 'voice', 'file', 'frame', 'stroke', 'arrow'));
