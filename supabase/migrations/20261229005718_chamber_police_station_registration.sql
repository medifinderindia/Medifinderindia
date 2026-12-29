alter table public.chambers add column if not exists police_station text;
alter table public.chamber_partner_profiles add column if not exists police_station text;

create or replace function public.create_chamber_registration_v2(
 p_chamber_name text,
 p_phone text,
 p_email text,
 p_address_line1 text,
 p_locality text,
 p_city text,
 p_district text,
 p_state text,
 p_pincode text,
 p_police_station text,
 p_latitude numeric default null,
 p_longitude numeric default null,
 p_logo_url text default null,
 p_about text default null
) returns public.chambers
language plpgsql
security definer
set search_path = ''
as $function$
declare
 v_uid uuid := auth.uid();
 v_row public.chambers;
begin
 if v_uid is null then raise exception 'Authentication required'; end if;
 if exists(select 1 from public.chambers c where c.owner_user_id=v_uid) then raise exception 'A chamber is already registered for this account'; end if;
 if length(trim(coalesce(p_chamber_name,'')))<3 then raise exception 'Enter a valid chamber name'; end if;
 if p_phone !~ '^[6-9][0-9]{9}$' then raise exception 'Enter a valid 10-digit Indian phone number'; end if;
 if p_email !~* '^[A-Z0-9._%+-]+@[A-Z0-9.-]+[.][A-Z]{2,}$' then raise exception 'Enter a valid email address'; end if;
 if length(trim(coalesce(p_address_line1,'')))<3 or length(trim(coalesce(p_city,'')))<2 or length(trim(coalesce(p_district,'')))<2 or length(trim(coalesce(p_state,'')))<2 or length(trim(coalesce(p_police_station,'')))<2 then raise exception 'Complete the chamber address including police station'; end if;
 if p_pincode !~ '^[1-9][0-9]{5}$' then raise exception 'Enter a valid 6-digit PIN code'; end if;
 if (p_latitude is null) <> (p_longitude is null) then raise exception 'Both map coordinates are required together'; end if;
 if p_latitude is not null and (p_latitude < -90 or p_latitude > 90 or p_longitude < -180 or p_longitude > 180) then raise exception 'Invalid map coordinates'; end if;
 if p_logo_url is not null and p_logo_url not like 'https://rnpbglinkpsikeszcjcl.supabase.co/storage/v1/object/public/chamber-profile-assets/'||v_uid::text||'/%' then raise exception 'Invalid chamber logo URL'; end if;
 insert into public.chambers(owner_user_id,chamber_name,phone,email,address_line1,locality,city,district,state,pincode,police_station,latitude,longitude,logo_url,about,status,admin_verified)
 values(v_uid,trim(p_chamber_name),p_phone,lower(trim(p_email)),trim(p_address_line1),nullif(trim(coalesce(p_locality,'')),''),trim(p_city),trim(p_district),trim(p_state),p_pincode,trim(p_police_station),p_latitude,p_longitude,p_logo_url,nullif(trim(coalesce(p_about,'')),''),'pending',false)
 returning * into v_row;
 return v_row;
end;
$function$;

revoke all on function public.create_chamber_registration_v2(text,text,text,text,text,text,text,text,text,text,numeric,numeric,text,text) from public;
revoke all on function public.create_chamber_registration_v2(text,text,text,text,text,text,text,text,text,text,numeric,numeric,text,text) from anon;
grant execute on function public.create_chamber_registration_v2(text,text,text,text,text,text,text,text,text,text,numeric,numeric,text,text) to authenticated;