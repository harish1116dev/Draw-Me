-- Allow logging "Remove BG" jobs in public.sketches (effort = 'removebg').
alter table public.sketches drop constraint if exists sketches_effort_check;
alter table public.sketches add constraint sketches_effort_check
  check (effort in ('fast', 'medium', 'perfect', 'removebg'));
