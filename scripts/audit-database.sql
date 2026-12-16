-- Read-only hosted Supabase audit. Execute with an explicitly verified project
-- and a read-only transaction/CLI. Outputs contain catalogs and aggregates only.
-- Never select raw storage paths, Cron commands, payloads, PII or Vault values.

select 'schema' as check_name,
  count(*) as application_tables,
  count(*) filter(where not relrowsecurity) as tables_without_rls
from pg_class where relnamespace='public'::regnamespace and relkind in ('r','p');

select 'constraints_needing_validation' as check_name,conrelid::regclass::text as table_name,conname
from pg_constraint where connamespace='public'::regnamespace and not convalidated order by 2,3;

select 'browser_function_access' as check_name,p.oid::regprocedure::text as signature,p.prosecdef,
  has_function_privilege('anon',p.oid,'EXECUTE') as anonymous_execute,
  has_function_privilege('authenticated',p.oid,'EXECUTE') as authenticated_execute,p.proconfig
from pg_proc p where p.pronamespace='public'::regnamespace
  and not exists(select 1 from pg_depend d where d.classid='pg_proc'::regclass and d.objid=p.oid and d.deptype='e')
  and (has_function_privilege('anon',p.oid,'EXECUTE') or has_function_privilege('authenticated',p.oid,'EXECUTE'))
order by signature;

select 'unsafe_browser_views' as check_name,c.relname
from pg_class c where c.relnamespace='public'::regnamespace and c.relkind='v'
  and (has_table_privilege('anon',c.oid,'SELECT') or has_table_privilege('authenticated',c.oid,'SELECT'))
  and not coalesce(c.reloptions @> array['security_invoker=true'],false);

select 'schema_create' as check_name,has_schema_privilege('anon','public','CREATE') as anonymous_create,
  has_schema_privilege('authenticated','public','CREATE') as authenticated_create;

select 'buckets' as check_name,id,public,file_size_limit,allowed_mime_types from storage.buckets order by id;
select 'storage_policies' as check_name,policyname,roles,cmd
from pg_policies where schemaname='storage' and tablename='objects' order by policyname;

select 'storage_growth' as check_name,bucket_id,count(*) as objects,
  coalesce(sum(case when metadata->>'size' ~ '^[0-9]+$' then (metadata->>'size')::numeric else 0 end),0) as bytes,
  count(*) filter(where metadata->>'size' is null or metadata->>'size' !~ '^[0-9]+$') as unknown_size_objects
from storage.objects group by bucket_id order by bucket_id;

-- Unreferenced is a review candidate, NOT permission to delete: in-flight
-- uploads and external/manual references may not yet be committed to these tables.
with references_in_database(bucket,path) as (
  select 'pet-photos',unnest(array[original_storage_path,processed_storage_path,thumbnail_storage_path]) from public.pet_photos
  union all select 'pet-photos',path from public.photo_upload_receipts
  union all select 'artworks',unnest(array[master_storage_path,preview_storage_path,print_source->>'originalGenerated',print_source->>'thumbnail']) from public.artworks
  union all select 'artworks',unnest(array[master_storage_path,preview_storage_path,original_generated_storage_path,thumbnail_storage_path]) from public.artwork_versions
  union all select 'artworks',storage_path from public.print_files
  union all select 'artworks',storage_path from public.fulfillment_assets
  union all select 'artworks',sample_path from public.artwork_templates
  union all select 'artworks',unnest(reference_paths) from public.artwork_templates
)
select 'unreferenced_storage_review' as check_name,o.bucket_id,count(*) as objects,
  coalesce(sum(case when o.metadata->>'size' ~ '^[0-9]+$' then (o.metadata->>'size')::numeric else 0 end),0) as bytes
from storage.objects o where o.bucket_id in ('artworks','pet-photos')
  and not exists(select 1 from references_in_database r where r.bucket=o.bucket_id and r.path=o.name)
group by o.bucket_id order by o.bucket_id;

select 'database_size' as check_name,pg_database_size(current_database()) as bytes;
select 'largest_application_tables' as check_name,relname,pg_total_relation_size(relid) as bytes,
  n_live_tup,n_dead_tup,last_autovacuum,last_autoanalyze
from pg_stat_user_tables where schemaname='public' order by bytes desc limit 10;

select 'upload_receipts' as check_name,status,count(*) as receipts,
  count(*) filter(where expires_at<now()) as expired,
  count(*) filter(where status='processing' and expires_at<now() and lease_until<now()) as stranded
from public.photo_upload_receipts group by status order by status;

select 'artworks' as queue,generation_status as status,count(*) as jobs from public.artworks group by generation_status
union all select 'photos',validation_status,count(*) from public.pet_photos group by validation_status
union all select 'print',status,count(*) from public.print_preparation_jobs group by status
union all select 'email',status,count(*) from public.customer_communication_jobs group by status
union all select 'analytics',status,count(*) from public.analytics_delivery_jobs group by status
union all select 'webhooks',status,count(*) from public.webhook_events group by status order by 1,2;

select 'order_state_consistency' as check_name,
  (select count(*) from public.gallery_orders o join public.payments p on p.order_id=o.id where o.status<>'paid') as payment_without_paid_order,
  (select count(*) from public.gallery_orders o where o.status='paid' and o.cart_id is not null
    and not exists(select 1 from public.payments p where p.order_id=o.id)) as paid_cart_without_payment,
  (select count(*) from public.print_fulfillments f where not exists(select 1 from public.payments p where p.order_id=f.order_id)) as fulfillment_without_payment,
  (select count(*) from public.payments p join public.checkout_sessions c on c.order_id=p.order_id
    where p.status is distinct from c.payment_status) as payment_projection_mismatch;

-- Requires pg_cron/pg_net/supabase_vault; skip these statements if extensions
-- are absent. A successful Cron SQL run does NOT prove HTTP or worker success.
select 'extensions' as check_name,extname from pg_extension
where extname in ('pg_cron','pg_net','supabase_vault','pg_stat_statements') order by extname;
select 'cron' as check_name,jobid,jobname,schedule,active from cron.job order by jobid;
select 'cron_runs_24h' as check_name,status,count(*) as runs,max(start_time) as last_start
from cron.job_run_details where start_time>now()-interval '24 hours' group by status order by status;
select 'cron_http_24h' as check_name,status_code,timed_out,count(*) as responses,max(created) as last_response
from net._http_response where created>now()-interval '24 hours' group by status_code,timed_out order by status_code;
select 'vault_access' as check_name,count(*) as named_secrets,
  has_table_privilege('anon','vault.decrypted_secrets','SELECT') as anonymous_decrypt,
  has_table_privilege('authenticated','vault.decrypted_secrets','SELECT') as authenticated_decrypt,
  has_table_privilege('service_role','vault.decrypted_secrets','SELECT') as service_decrypt from vault.secrets;
select 'browser_vault_functions' as check_name,oid::regprocedure::text as signature from pg_proc
where pronamespace='vault'::regnamespace
  and (has_function_privilege('anon',oid,'EXECUTE') or has_function_privilege('authenticated',oid,'EXECUTE'));