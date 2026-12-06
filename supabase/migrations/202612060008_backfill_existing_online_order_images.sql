-- Backfill image URLs for existing FamGateway online orders created before migration 7.
-- Keep item order stable and prefer the medicine's primary image, then alternates.
update public.order_items oi
set product_image = coalesce(
      nullif(btrim(oi.product_image),''),
      nullif(btrim(oi.image_url),''),
      nullif(btrim(m.image_url),''),
      nullif(btrim(m.image_url_2),''),
      nullif(btrim(m.image_url_3),''),
      nullif(btrim(m.image_url_4),'')
    ),
    image_url = coalesce(
      nullif(btrim(oi.image_url),''),
      nullif(btrim(oi.product_image),''),
      nullif(btrim(m.image_url),''),
      nullif(btrim(m.image_url_2),''),
      nullif(btrim(m.image_url_3),''),
      nullif(btrim(m.image_url_4),'')
    )
from public.medicines m
join public.orders o on o.created_at > now() - interval '30 days'
where m.id::text = oi.medicine_id::text
  and o.order_id = oi.order_id
  and upper(coalesce(o.payment_mode,'')) like '%UPI%'
  and coalesce(nullif(btrim(oi.product_image),''),nullif(btrim(oi.image_url),'')) is null;

with patched as (
  select
    o.order_id,
    jsonb_agg(
      case
        when coalesce(nullif(btrim(i.value->>'image_url'),''),nullif(btrim(i.value->>'product_image'),''),nullif(btrim(m.image_url),''),nullif(btrim(m.image_url_2),''),nullif(btrim(m.image_url_3),''),nullif(btrim(m.image_url_4),'')) is null
          then i.value
        else jsonb_set(
          jsonb_set(i.value,'{image_url}',to_jsonb(coalesce(nullif(btrim(i.value->>'image_url'),''),nullif(btrim(i.value->>'product_image'),''),nullif(btrim(m.image_url),''),nullif(btrim(m.image_url_2),''),nullif(btrim(m.image_url_3),''),nullif(btrim(m.image_url_4),''))),true),
          '{product_image}',to_jsonb(coalesce(nullif(btrim(i.value->>'product_image'),''),nullif(btrim(i.value->>'image_url'),''),nullif(btrim(m.image_url),''),nullif(btrim(m.image_url_2),''),nullif(btrim(m.image_url_3),''),nullif(btrim(m.image_url_4),''))),true
        )
      end order by i.ordinality
    ) as items_with_images
  from public.orders o
  cross join lateral jsonb_array_elements(o.items) with ordinality as i(value,ordinality)
  left join lateral (
    select m.image_url,m.image_url_2,m.image_url_3,m.image_url_4
    from public.medicines m
    where m.id::text = coalesce(i.value->>'medicine_id',i.value->>'id')
    limit 1
  ) m on true
  where o.created_at > now() - interval '30 days'
    and upper(coalesce(o.payment_mode,'')) like '%UPI%'
    and jsonb_typeof(o.items)='array'
  group by o.order_id
)
update public.orders o
set items = p.items_with_images,
    items_img = coalesce(
      nullif(btrim(o.items_img),''),
      (select coalesce(nullif(btrim(x.value->>'image_url'),''),nullif(btrim(x.value->>'product_image'),''))
       from jsonb_array_elements(p.items_with_images) with ordinality as x(value,ordinality)
       where coalesce(nullif(btrim(x.value->>'image_url'),''),nullif(btrim(x.value->>'product_image'),'')) is not null
       order by x.ordinality limit 1),
      ''
    )
from patched p
where o.order_id=p.order_id
  and (coalesce(o.items_img,'')='' or exists(
    select 1 from jsonb_array_elements(p.items_with_images) x
    where coalesce(nullif(btrim(x->>'image_url'),''),nullif(btrim(x->>'product_image'),'')) is not null
  ));
