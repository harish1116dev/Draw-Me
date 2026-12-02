-- Allow the new "Full photo" option (draws the whole picture, background included).
-- 'removebg' stays allowed for sketches logged by the old background-remover option.
alter table public.sketches drop constraint if exists sketches_effort_check;
alter table public.sketches
  add constraint sketches_effort_check check (effort in ('fast', 'medium', 'perfect', 'removebg', 'full'));
