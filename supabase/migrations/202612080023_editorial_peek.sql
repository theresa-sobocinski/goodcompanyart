-- Extend only The Peek's style-first configuration; existing templates unchanged.
begin;
insert into public.art_styles(id,name) values ('editorial','Editorial') on conflict (id) do nothing;
update public.designs set name='The Peek', style_id='editorial',
  metadata=metadata || '{"description":"Contemporary editorial painting with bold color and a playful furniture peek."}'::jsonb
where id='character-1';
alter table public.artwork_templates drop constraint artwork_templates_style_first_configuration;
alter table public.artwork_templates add constraint artwork_templates_style_first_configuration check (
  input_order<>'style-first' or (
    generation_prompt is not null and generation_prompt ~ '[^[:space:]]'
    and cardinality(reference_paths)=1 and cardinality(reference_hashes)=1
    and cardinality(reference_hashes)=cardinality(reference_paths)
    and quality in ('medium','high') and size='1024x1536' and output_format='png'
    and normalization_background is not null and (
      normalization_background='#FAF9F5' or (
        design_id='character-1' and reference_version='editorial-peek-reference-v1'
        and prompt_version in ('editorial-peek-v1','editorial-peek-v1-final')
        and normalization_background='#C78D25'
      )
    )
  )
);
commit;