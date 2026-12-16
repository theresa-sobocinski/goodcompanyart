-- Explicit full prompts with customer-first ordering; legacy NULL prompts unchanged.
begin;
alter table public.artwork_templates add constraint artwork_templates_customer_first_configuration check (
  input_order<>'customer-first' or generation_prompt is null or (
    generation_prompt ~ '[^[:space:]]'
    and cardinality(reference_paths)=1 and cardinality(reference_hashes)=1
    and quality in ('medium','high') and size='1024x1536' and output_format='png'
    and normalization_background is not null
  )
);
comment on column public.artwork_templates.generation_prompt is 'Private immutable complete prompt with explicit validated reference ordering; NULL preserves legacy prompt assembly.';
commit;