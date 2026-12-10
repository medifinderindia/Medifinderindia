begin;

alter table public.complaints
  add column if not exists order_id text,
  add column if not exists attachments jsonb not null default '[]'::jsonb;

create index if not exists complaints_order_id_idx on public.complaints(order_id);
create index if not exists complaints_user_created_idx on public.complaints(user_id, created_at desc);

alter table public.order_tracking_events
  add column if not exists latitude numeric(10,7),
  add column if not exists longitude numeric(10,7);

create index if not exists order_tracking_events_order_time_idx
  on public.order_tracking_events(order_id, event_time desc);

create table if not exists public.product_faqs (
  id uuid primary key default gen_random_uuid(),
  product_id text,
  category text not null default 'all',
  product_type text not null default 'all',
  question text not null,
  answer text not null,
  keywords text[] not null default '{}'::text[],
  answer_scope text not null default 'general',
  is_active boolean not null default true,
  sort_order integer not null default 100,
  source_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint product_faqs_answer_scope_check
    check (answer_scope in ('general','product_label','professional_required'))
);

create index if not exists product_faqs_active_category_idx
  on public.product_faqs(is_active, category, sort_order);
create index if not exists product_faqs_product_idx
  on public.product_faqs(product_id) where product_id is not null;

alter table public.product_faqs enable row level security;
grant select on public.product_faqs to anon, authenticated;
grant insert, update, delete on public.product_faqs to authenticated;

drop policy if exists product_faqs_public_read_active on public.product_faqs;
create policy product_faqs_public_read_active
  on public.product_faqs for select to anon, authenticated
  using (is_active = true);

drop policy if exists product_faqs_admin_manage on public.product_faqs;
create policy product_faqs_admin_manage
  on public.product_faqs for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

insert into public.product_faqs
  (category, product_type, question, answer, keywords, answer_scope, sort_order)
values
('medicine','medicine','How do I use this medicine?','Use this medicine only as directed by your doctor or pharmacist and follow the instructions on the original pack or leaflet. This chat cannot prescribe a dose or change your treatment.','{"use","how to use","directions","take","usage"}','professional_required',10),
('medicine','medicine','What dose should I take?','Please follow the exact dose written by your prescribing doctor or pharmacist. Do not start, stop, double, or change a dose based on chatbot advice.','{"dose","dosage","how many","quantity","dose amount"}','professional_required',20),
('medicine','medicine','What are the side effects?','Possible side effects depend on the exact product and the person taking it. Read the product leaflet and ask a doctor or pharmacist. Seek urgent medical help for severe or allergic symptoms.','{"side effect","adverse effect","reaction","allergy"}','professional_required',30),
('medicine','medicine','Can I take it during pregnancy or breastfeeding?','Do not use a medicine during pregnancy or breastfeeding without checking with your doctor or pharmacist. They need to review the exact product and your circumstances.','{"pregnancy","pregnant","breastfeeding","lactation"}','professional_required',40),
('medicine','medicine','Can children take this medicine?','Children may need a different medicine or dose. Use only after a doctor or pharmacist confirms it is suitable for the child’s age and weight.','{"child","children","baby","infant","kids"}','professional_required',50),
('medicine','medicine','What if I miss a dose?','Check the leaflet or ask your pharmacist for the missed-dose instructions for this exact medicine. Do not take a double dose unless your prescriber specifically tells you to.','{"missed dose","forgot dose","skip dose"}','professional_required',60),
('medicine','medicine','Can I take it with my other medicines?','Some medicines interact with other medicines, supplements, or food. Ask your doctor or pharmacist to check the full list before combining them.','{"interaction","other medicine","combine","together"}','professional_required',70),
('medicine','medicine','How should I store this medicine?','Follow the storage instructions printed on the original pack or leaflet. Do not use a product if its packaging is damaged or its storage history is uncertain.','{"storage","store","refrigerate","temperature","keep"}','product_label',80),
('medicine','medicine','Does this medicine require a prescription?','Check the Prescription Required field on this product page. If it is marked required, upload a valid prescription before ordering.','{"prescription","rx","doctor prescription"}','product_label',90),
('medicine','medicine','Can I stop taking this medicine when I feel better?','Do not stop a prescribed medicine or change the course without speaking to your prescribing doctor or pharmacist.','{"stop","discontinue","course","feel better"}','professional_required',100),
('instrument','instrument','How do I use this health device?','Follow the manufacturer’s user manual supplied with the device. If a reading seems unusual or you are unsure how to operate it, ask a qualified healthcare professional.','{"device use","how to use","instrument","operate","reading"}','product_label',110),
('instrument','instrument','Is this device a substitute for a doctor?','No. A home device can support monitoring but cannot replace medical assessment, diagnosis, or emergency care.','{"diagnosis","doctor","medical advice","substitute"}','professional_required',120),
('personal_care','personal_care','How do I check whether this product suits my skin?','Read the ingredient label. Consider a small patch test according to the product instructions, and stop using it if irritation occurs. Seek medical advice for a significant reaction.','{"skin","skin type","patch test","irritation"}','product_label',130),
('personal_care','personal_care','What if I have an allergic reaction?','Stop using the product. For swelling, breathing difficulty, faintness, or a severe reaction, seek emergency medical help immediately.','{"allergy","allergic","rash","irritation"}','professional_required',140),
('baby_mother','baby_mother','Is this product suitable for my baby?','Check the age suitability and warning information on the product label. Ask a paediatrician or pharmacist before using a product for an infant or child.','{"baby","infant","newborn","age","child"}','professional_required',150),
('nutrition','nutrition','Can I use this supplement with my medicines?','Supplements can interact with medicines or be unsuitable for some health conditions. Ask your doctor or pharmacist to review the ingredients and your medicines first.','{"supplement","nutrition","vitamin","interaction"}','professional_required',160),
('all','all','How can I check product details?','Open the product page and review its manufacturer, composition or ingredients, strength, pack size, expiry, storage and prescription information. Contact support if a field is missing.','{"details","information","composition","ingredients","manufacturer","strength","pack"}','product_label',170),
('all','all','How do I check the expiry date?','Review the expiry information on the product page and confirm the printed expiry on the delivered pack before use. Do not use an expired product.','{"expiry","expiration","expire","date"}','product_label',180),
('all','all','How do I know the product price?','The current selling price and any displayed discount appear on the product page. The final payable amount, including applicable fees, is shown at checkout before payment.','{"price","cost","mrp","discount","amount"}','product_label',190),
('all','all','How is my order delivered?','The delivery option and estimated window are shown at checkout. Local 30-minute or same-day orders use the MediFinder delivery flow; Standard orders are shipped through the selected courier and usually take 5–7 days.','{"delivery","shipping","ship","standard","same day","30 minutes"}','general',200),
('all','all','How do I track my order?','Open My Orders and tap Track Now. Local orders can show rider tracking when location sharing is active. Standard courier orders show the AWB and the latest courier scans once NimbusPost sends tracking updates.','{"track","tracking","awb","where is my order","courier"}','general',210),
('all','all','Can I return or exchange this product?','Return and exchange eligibility is product- and order-specific. Open My Orders, select the delivered order, and use Return / Exchange to see the eligible items and request window.','{"return","exchange","refund","replace"}','general',220),
('all','all','What should I do if the product is damaged or incorrect?','Keep the item and its packaging. Open My Orders → Help → Wrong medicine or Damaged medicine and upload clear photos of the item and batch/expiry label.','{"damaged","wrong item","wrong medicine","broken","expired"}','general',230),
('all','all','What if payment was deducted but no order was created?','Open My Orders → Payment deducted but order not placed. Share the amount, payment reference and approximate payment time. Never share your UPI PIN, password or OTP.','{"payment deducted","no order","payment failed","transaction"}','general',240),
('all','all','How do I contact MediFinder support?','Use the WhatsApp, Call Support, or Email Support options in the Help sheet on your order. Include your Order ID so the team can identify the case.','{"support","contact","whatsapp","call","email","help"}','general',250)
on conflict do nothing;

commit;
