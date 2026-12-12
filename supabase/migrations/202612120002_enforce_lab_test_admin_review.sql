-- Ensure every partner-created or partner-edited lab test requires explicit admin review.
-- This migration is intentionally committed with the feature branch and is NOT applied to production here.

create or replace function public.protect_lab_tests()
returns trigger
language plpgsql
set search_path to 'public', 'extensions', 'pg_temp'
as $function$
declare
  cid uuid;
  content_changed boolean := false;
begin
  if current_user in ('authenticated', 'anon') and not public.is_admin() then
    cid := public.my_collector_id();
    if cid is null then
      raise exception 'Only registered collectors can manage tests';
    end if;

    if tg_op = 'UPDATE' and old.collector_id is distinct from cid then
      raise exception 'Not your test';
    end if;

    if not exists (
      select 1 from public.sample_collectors
      where id = cid and kyc_status = 'verified'
    ) then
      raise exception 'KYC verification required before publishing tests';
    end if;

    new.collector_id := cid;

    if tg_op = 'INSERT' then
      new.approval_status := 'pending_review';
      new.rejection_reason := null;
      new.active := false;
      new.submitted_at := now();
    else
      content_changed :=
        (to_jsonb(new) - array['active','approval_status','rejection_reason','updated_at','submitted_at'])
        is distinct from
        (to_jsonb(old) - array['active','approval_status','rejection_reason','updated_at','submitted_at']);

      -- Partner accounts cannot approve/reject their own listings or clear an admin decision.
      new.approval_status := old.approval_status;
      new.rejection_reason := old.rejection_reason;

      if content_changed then
        new.approval_status := 'pending_review';
        new.rejection_reason := null;
        new.active := false;
        new.submitted_at := now();
      elsif old.approval_status is distinct from 'approved' then
        new.active := false;
      end if;
    end if;
  elsif tg_op = 'UPDATE' and new.collector_id is not null then
    if old.approval_status is distinct from new.approval_status
       and new.approval_status in ('approved','rejected') then
      insert into public.notifications(user_id, type, title, message)
      select sc.auth_user_id,
             'test',
             case when new.approval_status = 'approved' then 'Test approved' else 'Test rejected' end,
             coalesce(new.test_name,new.name,'Your test') ||
             case when new.approval_status = 'approved' then ' is approved. You may switch it live.'
                  else ' was rejected. Reason: ' || coalesce(nullif(new.rejection_reason,''),'not specified') end
      from public.sample_collectors sc
      where sc.id = new.collector_id and sc.auth_user_id is not null;
    end if;
  end if;

  return new;
end
$function$;

-- Recreate the trigger explicitly so the guarded function is guaranteed to be attached.
drop trigger if exists trg_protect_lab_tests on public.lab_tests;
create trigger trg_protect_lab_tests
before insert or update on public.lab_tests
for each row execute function public.protect_lab_tests();
