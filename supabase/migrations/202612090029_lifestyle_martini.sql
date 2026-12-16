-- Replace only the original Oil Portrait; preserve approved history and all other designs.
begin;
insert into public.art_styles (id,name) values ('lifestyle','Lifestyle') on conflict (id) do nothing;
update public.designs set name='The Martini', style_id='lifestyle',
  metadata=metadata || '{"description":"An impressionist cocktail-bar portrait with a martini balanced on your pet’s head."}'::jsonb
where id='oil-0';
commit;