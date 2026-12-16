-- Replace only the stable Gesture design with The Rouge. Approved assets stay immutable.
begin;
update public.designs set name='The Rouge',
  metadata=metadata || '{"description":"Three playful observational studies in vermilion red, French blue, and olive pencil."}'::jsonb
where id='sketchbook-2';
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
        and prompt_version in ('editorial-peek-v1','editorial-peek-v1-final') and normalization_background='#C78D25'
      ) or (
        design_id='sketchbook-0' and reference_version='ink-wash-reference-v1'
        and prompt_version in ('ink-wash-v1','ink-wash-v1-final') and normalization_background='#F7F7F7'
      ) or (
        design_id='sketchbook-2' and reference_version='rouge-reference-v1'
        and prompt_version in ('rouge-three-studies-v1','rouge-three-studies-v1-final') and normalization_background='#FFFFFF'
      )
    )
  )
);
commit;
