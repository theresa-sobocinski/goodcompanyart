-- Allow medium releases without modifying any existing immutable snapshots.
begin;
alter table public.artwork_templates drop constraint artwork_templates_style_first_configuration;
alter table public.artwork_templates add constraint artwork_templates_style_first_configuration check (
  input_order<>'style-first' or (
    generation_prompt is not null and generation_prompt ~ '[^[:space:]]'
    and cardinality(reference_paths)=1 and cardinality(reference_hashes)=1
    and cardinality(reference_hashes)=cardinality(reference_paths)
    and quality in ('medium','high') and size='1024x1536' and output_format='png'
    and normalization_background is not null and normalization_background='#FAF9F5'
  )
);
comment on column public.artwork_templates.normalization_background is 'Optional #RRGGBB normalization color. Style-first uses #FAF9F5, medium or high quality and portrait size 1024x1536.';
commit;