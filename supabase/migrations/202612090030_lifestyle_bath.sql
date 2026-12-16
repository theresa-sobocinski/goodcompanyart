-- Add Bath alongside Martini; do not replace or alter any existing design/template.
begin;
insert into public.designs (id,style_id,name,metadata)
values ('lifestyle-0','lifestyle','The Bath',
  '{"description":"A curious peek from a blue-and-white shower curtain, painted in rich, cool-toned oils."}'::jsonb);
commit;