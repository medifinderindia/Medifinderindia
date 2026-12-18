-- Merchant KYC: enforce Auth-confirmed contact ownership and preserve support ticket references.
begin;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

alter table public.merchant_kyc_correction_tickets
  add column if not exists ticket_code text;

update public.merchant_kyc_correction_tickets
set ticket_code = 'MF-KYC-' || upper(substr(replace(id::text, '-', ''), 1, 8))
where ticket_code is null or btrim(ticket_code) = '';

alter table public.merchant_kyc_correction_tickets
  alter column ticket_code set not null;

create unique index if not exists merchant_kyc_correction_tickets_ticket_code_uidx
  on public.merchant_kyc_correction_tickets(ticket_code);

create or replace function private.set_merchant_kyc_ticket_code()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.ticket_code is null or btrim(new.ticket_code) = '' then
    new.ticket_code := 'MF-KYC-' || upper(substr(replace(new.id::text, '-', ''), 1, 8));
  end if;
  return new;
end;
$$;

drop trigger if exists merchant_kyc_ticket_code_before_insert on public.merchant_kyc_correction_tickets;
create trigger merchant_kyc_ticket_code_before_insert
before insert on public.merchant_kyc_correction_tickets
for each row execute function private.set_merchant_kyc_ticket_code();

create or replace function private.guard_merchant_kyc_contact_otp()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_email_confirmed_at timestamptz;
  v_phone text;
  v_phone_confirmed_at timestamptz;
  v_id text := upper(regexp_replace(coalesce(new.id_proof_number, ''), '\s+', '', 'g'));
  v_gst text := upper(regexp_replace(coalesce(new.gstin, ''), '\s+', '', 'g'));
  v_ifsc text := upper(regexp_replace(coalesce(new.ifsc_code, ''), '\s+', '', 'g'));
  v_phone_digits text := regexp_replace(coalesce(new.phone, ''), '[^0-9]', '', 'g');
begin
  if new.kyc_status = 'pending_review' and old.kyc_status is distinct from new.kyc_status then
    if v_uid is null then
      raise exception 'Sign in and verify your email and mobile number before KYC submission';
    end if;

    if new.auth_user_id is distinct from v_uid and new.user_id is distinct from v_uid then
      raise exception 'Only the account owner can submit this merchant KYC application';
    end if;

    select u.email, u.email_confirmed_at, u.phone, u.phone_confirmed_at
      into v_email, v_email_confirmed_at, v_phone, v_phone_confirmed_at
    from auth.users u
    where u.id = v_uid;

    if v_email_confirmed_at is null or lower(btrim(coalesce(new.email, ''))) <> lower(btrim(coalesce(v_email, ''))) then
      raise exception 'Verify the exact email address entered in Merchant KYC';
    end if;

    if v_phone_confirmed_at is null
       or length(v_phone_digits) <> 10
       or right(regexp_replace(coalesce(v_phone, ''), '[^0-9]', '', 'g'), 10) <> v_phone_digits then
      raise exception 'Verify the exact 10-digit mobile number entered in Merchant KYC';
    end if;

    if new.id_proof_type = 'Aadhaar' and v_id !~ '^[2-9][0-9]{11}$' then
      raise exception 'Aadhaar must contain exactly 12 digits';
    elsif new.id_proof_type = 'PAN' and v_id !~ '^[A-Z]{5}[0-9]{4}[A-Z]$' then
      raise exception 'PAN must match ABCDE1234F';
    elsif new.id_proof_type = 'Voter ID' and v_id !~ '^[A-Z]{3}[0-9]{7}$' then
      raise exception 'Voter ID must contain 3 letters followed by 7 digits';
    elsif new.id_proof_type = 'Passport' and v_id !~ '^[A-Z][0-9]{7}$' then
      raise exception 'Passport must match A1234567';
    else
      if new.id_proof_type not in ('Aadhaar', 'PAN', 'Voter ID', 'Passport') then
        raise exception 'Select a supported identity document type';
      end if;
    end if;

    if coalesce(new.gstin, '') <> '' and v_gst !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' then
      raise exception 'GSTIN must be a valid 15-character GST identification number';
    end if;

    if v_ifsc !~ '^[A-Z]{4}0[A-Z0-9]{6}$' then
      raise exception 'IFSC must contain 11 characters, for example SBIN0004521';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists merchants_kyc_contact_otp_guard on public.merchants;
create trigger merchants_kyc_contact_otp_guard
before update of kyc_status on public.merchants
for each row execute function private.guard_merchant_kyc_contact_otp();

create or replace function public.admin_review_merchant_kyc_correction(p_ticket_id uuid,p_decision text,p_admin_note text)
returns void language plpgsql security definer set search_path='public','pg_temp' as $$
declare t public.merchant_kyc_correction_tickets%rowtype; v_value text; v_admin uuid:=auth.uid();
begin
 if not public.is_admin() then raise exception 'Admin only'; end if;
 if p_decision not in('approved','rejected') then raise exception 'Decision must be approved or rejected'; end if;
 select * into t from public.merchant_kyc_correction_tickets where id=p_ticket_id for update;
 if not found then raise exception 'Correction ticket not found'; end if;
 if t.status<>'pending' then raise exception 'This ticket has already been reviewed'; end if;
 if p_decision='approved' then
  -- A corrected field value takes precedence; a replacement document URL is the value only for document fields.
  v_value:=coalesce(nullif(t.requested_value,''),nullif(t.document_url,''));
  if v_value is null then raise exception 'Ticket has no replacement value or document'; end if;
  if t.field_key in('latitude','longitude') then execute format('update public.merchants set %I=nullif($1,'''')::numeric,updated_at=now() where id=$2',t.field_key) using v_value,t.merchant_id;
  elsif t.field_key in('license_expiry','fssai_expiry') then execute format('update public.merchants set %I=nullif($1,'''')::date,updated_at=now() where id=$2',t.field_key) using v_value,t.merchant_id;
  else execute format('update public.merchants set %I=$1,updated_at=now() where id=$2',t.field_key) using v_value,t.merchant_id; end if;
  insert into public.merchant_kyc_audit_log(merchant_id,field_key,old_value,new_value,reason,changed_by,changed_by_admin,source_ticket_id)
  values(t.merchant_id,t.field_key,t.old_value,v_value,'Merchant request: '||t.reason||coalesce(' | Admin: '||nullif(p_admin_note,''),''),v_admin,true,t.id);
 end if;
 update public.merchant_kyc_correction_tickets set status=p_decision,admin_note=coalesce(p_admin_note,''),reviewed_at=now(),reviewed_by=v_admin where id=t.id;
 insert into public.merchant_notifications(merchant_id,title,message,type,category,reference_type,action_url)
 values(t.merchant_id,case when p_decision='approved' then 'KYC correction approved' else 'KYC correction rejected' end,
 case when p_decision='approved' then 'Your correction for '||t.field_label||' has been approved. Ticket: '||t.ticket_code else 'Your correction for '||t.field_label||' was not approved. Ticket: '||t.ticket_code||'. '||coalesce(p_admin_note,'') end,
 case when p_decision='approved' then 'success' else 'error' end,'kyc','kyc_correction','merchant.html');
end $$;

revoke all on function private.set_merchant_kyc_ticket_code() from public,anon,authenticated;
revoke all on function private.guard_merchant_kyc_contact_otp() from public,anon,authenticated;
revoke all on function public.admin_review_merchant_kyc_correction(uuid,text,text) from public,anon;
grant execute on function public.admin_review_merchant_kyc_correction(uuid,text,text) to authenticated;

commit;
