-- Snapshot report TAT on each booking and start the SLA at actual sample collection, not booking slot time.
alter table public.lab_bookings add column if not exists expected_report_hours integer;
update public.lab_bookings b set expected_report_hours = coalesce(t.report_hours,24) from public.lab_tests t where t.id=b.test_id and b.expected_report_hours is null;
alter table public.lab_bookings add constraint lab_bookings_expected_report_hours_check check (expected_report_hours is null or expected_report_hours between 1 and 168);
-- Also let only the booking owner read the exact uploaded report object from the private collector-docs bucket.
create or replace function public.collector_upload_report(p_id uuid, p_path text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  cid uuid := public.my_collector_id();
  b public.lab_bookings%rowtype;
  hrs int;
  due timestamptz;
  g numeric;
  c numeric;
  v_rate numeric := 4;
  v_rate_type text := 'percent';
  v_payment_mode text;
begin
  if cid is null then raise exception 'Not a collector'; end if;
  if p_path is null
     or left(p_path, length(auth.uid()::text) + 1) <> auth.uid()::text || '/'
     or lower(p_path) not like '%.pdf' then
    raise exception 'Invalid PDF report path';
  end if;
  select * into b from public.lab_bookings where id = p_id and collector_id = cid for update;
  if not found then raise exception 'Booking not found'; end if;
  if b.status not in ('Sample Collected','Processing') then raise exception 'Mark the sample as collected first'; end if;
  if b.report_url is not null then raise exception 'Report already uploaded'; end if;
  if b.sample_collected_at is null then raise exception 'Sample collection timestamp is missing. Mark the sample as collected again through the partner portal.'; end if;

  select coalesce(b.expected_report_hours, t.report_hours, 24) into hrs from public.lab_tests t where t.id = b.test_id;
  hrs := greatest(1, least(168, coalesce(hrs, 24)));
  due := b.sample_collected_at + make_interval(hours => hrs);
  if now() < due then
    raise exception 'Report upload opens at %', to_char(due at time zone 'Asia/Kolkata','DD Mon YYYY HH12:MI AM');
  end if;

  g := greatest(0, coalesce(b.test_price, 0));
  select r.rate_type, r.rate into v_rate_type, v_rate
  from public.commission_rules r
  where r.partner_type='lab' and r.is_active=true
    and (r.partner_id is null or r.partner_id = b.collector_id::text)
  order by (r.partner_id is not null) desc, r.created_at desc
  limit 1;
  v_rate := greatest(0, coalesce(v_rate,4));
  if v_rate_type = 'flat' then c := least(g, round(v_rate,2));
  else c := least(g, round(g * least(v_rate,100) / 100, 2)); end if;
  v_payment_mode := case when regexp_replace(lower(trim(coalesce(nullif(b.payment_method,''),nullif(b.payment_mode,''),'cash'))),'[_-]+',' ','g') in ('cash','cod','cash on delivery') then 'COD' else 'Online' end;

  update public.lab_bookings set report_url = p_path, report_uploaded_at = now(), report_status = 'pending_admin',
         status = 'Completed', completed_at = now() where id = p_id;
  insert into public.collector_earnings(collector_id, booking_uuid, booking_ref, patient_name, test_name, gross_amount, commission_pct, commission_amount, net_amount, payment_mode)
  values (cid, b.id, b.booking_id, b.patient_name, b.test_name, g, v_rate, c, greatest(0,g-c), v_payment_mode)
  on conflict (booking_uuid) do nothing;
  return jsonb_build_object('ok', true, 'gross', g, 'commission_rate', v_rate,
                            'commission', c, 'net', greatest(0,g-c),
                            'payment_mode', v_payment_mode, 'report_due_at', due);
end
$function$;

drop policy if exists lab_report_customer_read_own on storage.objects;
create policy lab_report_customer_read_own
on storage.objects for select to authenticated
using (
  bucket_id = 'collector-docs'
  and exists (
    select 1 from public.lab_bookings b
    where b.report_url = objects.name
      and b.user_id = (select auth.uid())
      and b.report_url is not null
  )
);
