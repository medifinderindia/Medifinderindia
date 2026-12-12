alter table public.promotions
  add column if not exists wishlist_adds integer not null default 0;

create table if not exists public.featured_product_events (
  id bigint generated always as identity primary key,
  promotion_id uuid not null references public.promotions(id) on delete cascade,
  product_id bigint not null references public.medicines(id) on delete cascade,
  event_type text not null check (event_type in ('click','wishlist')),
  actor_key text not null,
  created_at timestamptz not null default now(),
  unique (promotion_id, product_id, event_type, actor_key)
);
alter table public.featured_product_events enable row level security;
revoke all on public.featured_product_events from public, anon, authenticated;

create or replace function public.track_featured_product_click(p_product_id bigint, p_session_key text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_promo record;
  v_inserted bigint;
  v_any boolean := false;
  v_actor text := left(trim(coalesce(p_session_key,'')),128);
begin
  if p_product_id is null or p_product_id <= 0 or length(v_actor) < 8 then
    return false;
  end if;
  for v_promo in
    select p.id
    from public.promotions p
    join public.featured_promotion_payments fp
      on fp.promotion_id=p.id and fp.merchant_id=p.merchant_id and fp.status='verified'
    where p.type='featured' and p.status='active' and p.is_active is true
      and p.start_date <= now() and p.end_date > now()
      and p.applicable_products @> array[p_product_id]::bigint[]
  loop
    v_inserted := null;
    insert into public.featured_product_events(promotion_id,product_id,event_type,actor_key)
    values(v_promo.id,p_product_id,'click',v_actor)
    on conflict do nothing returning id into v_inserted;
    if v_inserted is not null then
      update public.promotions set clicks=coalesce(clicks,0)+1 where id=v_promo.id;
      v_any := true;
    end if;
  end loop;
  return v_any;
end;
$$;
revoke all on function public.track_featured_product_click(bigint,text) from public;
grant execute on function public.track_featured_product_click(bigint,text) to anon, authenticated;

create or replace function public.track_featured_product_wishlist_add()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_promo record;
  v_inserted bigint;
begin
  for v_promo in
    select p.id
    from public.promotions p
    join public.featured_promotion_payments fp
      on fp.promotion_id=p.id and fp.merchant_id=p.merchant_id and fp.status='verified'
    where p.type='featured' and p.status='active' and p.is_active is true
      and p.start_date <= now() and p.end_date > now()
      and p.applicable_products @> array[new.medicine_id]::bigint[]
  loop
    v_inserted := null;
    insert into public.featured_product_events(promotion_id,product_id,event_type,actor_key)
    values(v_promo.id,new.medicine_id,'wishlist',new.user_id::text)
    on conflict do nothing returning id into v_inserted;
    if v_inserted is not null then
      update public.promotions set wishlist_adds=coalesce(wishlist_adds,0)+1 where id=v_promo.id;
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function public.track_featured_product_wishlist_add() from public, anon, authenticated;
drop trigger if exists trg_track_featured_product_wishlist_add on public.user_wishlist;
create trigger trg_track_featured_product_wishlist_add
after insert on public.user_wishlist
for each row execute function public.track_featured_product_wishlist_add();

create or replace function public.expire_featured_promotions()
returns integer
language plpgsql
set search_path = public, pg_temp
as $$
declare v_count integer;
begin
  update public.promotions
     set status='expired', is_active=false
   where type='featured' and status='active' and is_active is true
     and end_date <= now();
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.expire_featured_promotions() from public, anon, authenticated;

update public.promotions
   set status='expired', is_active=false
 where type='featured' and status='active' and is_active is true
   and end_date <= now();

do $$
begin
  if exists(select 1 from cron.job where jobname='expire-featured-promotions') then
    perform cron.unschedule(jobid) from cron.job where jobname='expire-featured-promotions';
  end if;
  perform cron.schedule('expire-featured-promotions','* * * * *',
    'select public.expire_featured_promotions();');
end;
$$;