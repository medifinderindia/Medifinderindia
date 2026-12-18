// Standard 5–7 day forward shipments use NimbusPost only; express/same-day stays on MediFinder riders.
// { action:'dispatch', order_id } | { action:'return', return_id } | { action:'label', order_id }
// Secrets: SHIPROCKET_EMAIL/PASSWORD, NIMBUS_API_KEY, NIMBUS_API_SECRET, [NIMBUS_BASE]
// Every provider failure is also saved to public.system_error_logs (shown in Admin > Error Logs).
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const env = (k: string) => Deno.env.get(k) ?? "";
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

type Party = { name: string; phone: string; email: string; address: string; city: string; state: string; pincode: string };
type Parcel = { ref: string; weightKg: number; lengthCm: number; widthCm: number; heightCm: number; cod: boolean; value: number; isReturn: boolean; pickup: Party; drop: Party; auth: string; merchant: any; items: { name: string; sku: string; units: number; price: number }[] };
type Quote = { provider: "shiprocket" | "nimbuspost"; courierId: string | number; courierName: string; rate: number };
type Booking = { provider: string; courierName: string; awb: string; shipmentId: string; rate: number; providerOrderId?: string };

/* ---- error log (Admin > Error Logs) ---- */
let _admin: any = null;
const srcOf = (m: string) => /^NimbusPost/i.test(m) ? "nimbuspost" : /^Shiprocket/i.test(m) ? "shiprocket" : "courier";
async function logErr(rows: { source: string; action?: string; order_id?: string; merchant_id?: number | null; message: string; details?: unknown }[]) {
  try {
    if (!_admin || !rows.length) return;
    const { error } = await _admin.from("system_error_logs").insert(rows.map(r => ({ ...r, message: String(r.message).slice(0, 1500) })));
    if (error) console.error("[courier] could not save error log:", error.message);
  } catch (e) { console.error("[courier] could not save error log", e); }
}

/* ---- Shiprocket: forward = existing edge function ---- */
async function srFn(p: Parcel, body: unknown) {
  const r = await fetch(env("SUPABASE_URL") + "/functions/v1/shiprocket", { method: "POST", headers: { "Content-Type": "application/json", Authorization: p.auth, apikey: env("SUPABASE_ANON_KEY") }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return j;
}
/* ---- Shiprocket: direct (needed for reverse pickups) ---- */
const SR = "https://apiv2.shiprocket.in/v1/external";
let srToken = "";
async function srFetch(path: string, init: RequestInit = {}, retry = true): Promise<any> {
  if (!srToken) {
    const r = await fetch(SR + "/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: env("SHIPROCKET_EMAIL"), password: env("SHIPROCKET_PASSWORD") }) });
    const j = await r.json().catch(() => ({})); if (!j.token) throw new Error("Shiprocket login failed"); srToken = j.token;
  }
  const r = await fetch(SR + path, { ...init, headers: { "Content-Type": "application/json", Authorization: "Bearer " + srToken } });
  if (r.status === 401 && retry) { srToken = ""; return srFetch(path, init, false); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Shiprocket ${path}: ${j.message || r.status}`);
  return j;
}
async function srQuote(p: Parcel): Promise<Quote[]> {
  if (!p.isReturn) {
    const j = await srFn(p, { action: "rate_verified", merchant_id: Number(p.merchant?.id), delivery_postcode: p.drop.pincode, weight: p.weightKg, cod: p.cod });
    if (!j?.serviceable || num(j.rate) <= 0) return [];
    // Check Shiprocket wallet before selecting this provider.
    const wallet = await srFetch("/account/details/wallet-balance");
    const balance = num(wallet?.data?.balance_amount);
    const rate = num(j.rate);
    if (balance < rate) throw new Error(`Shiprocket wallet insufficient: balance ₹${balance.toFixed(2)}, required approx ₹${rate.toFixed(2)}`);
    return [{ provider: "shiprocket", courierId: j.courier_id, courierName: j.courier_name || "Shiprocket", rate }];
  }
  const q = new URLSearchParams({ pickup_postcode: p.pickup.pincode, delivery_postcode: p.drop.pincode, weight: String(p.weightKg), cod: "0", is_return: "1" });
  const j = await srFetch("/courier/serviceability/?" + q);
  return (j?.data?.available_courier_companies || []).map((c: any) => ({ provider: "shiprocket", courierId: c.courier_company_id, courierName: c.courier_name, rate: num(c.rate) })).filter((c: Quote) => c.rate > 0);
}
async function srBook(p: Parcel, qt: Quote): Promise<Booking> {
  if (!p.isReturn) {
    const [fn, ...ln] = p.drop.name.trim().split(" ");
    const j = await srFn(p, { action: "create_order", order_id: p.ref, pickup_postcode: p.pickup.pincode, delivery_postcode: p.drop.pincode, weight: p.weightKg, cod: p.cod,
      billing_customer_name: fn || "Customer", billing_last_name: ln.join(" "), billing_address: p.drop.address, billing_city: p.drop.city, billing_state: p.drop.state, billing_pincode: p.drop.pincode, billing_phone: p.drop.phone,
      order_items: p.items.map(i => ({ name: i.name, sku: i.sku, units: i.units, selling_price: i.price })), sub_total: p.value });
    if (!j?.awb_assigned || !j.awb_code) {
      if (j?.shipment_id) throw new Error("SHIPMENT_CREATED_NO_AWB: Shiprocket order/shipment exists but AWB was not assigned. Check Shiprocket panel before trying another courier. " + (typeof j?.error === "string" ? j.error : JSON.stringify(j).slice(0, 400)));
      throw new Error("Shiprocket: " + (typeof j?.error === "string" ? j.error : JSON.stringify(j).slice(0, 400)));
    }
    return { provider: "shiprocket", courierName: j.courier_name || qt.courierName, awb: String(j.awb_code), shipmentId: String(j.shipment_id || ""), rate: qt.rate, providerOrderId: String(j.shiprocket_order_id || "") };
  }
  const sp = (n: string) => { const [a, ...b] = n.trim().split(" "); return [a || "Customer", b.join(" ")]; };
  const [pf, pl] = sp(p.pickup.name), [sf, sl] = sp(p.drop.name);
  const created = await srFetch("/orders/create/return", { method: "POST", body: JSON.stringify({
    order_id: p.ref, order_date: new Date().toISOString().slice(0, 10), payment_method: "Prepaid", total_discount: "0", sub_total: p.value, length: 10, breadth: 10, height: 10, weight: p.weightKg,
    order_items: p.items.map(i => ({ name: i.name, sku: i.sku, units: i.units, selling_price: i.price })),
    pickup_customer_name: pf, pickup_last_name: pl, pickup_address: p.pickup.address, pickup_city: p.pickup.city, pickup_state: p.pickup.state, pickup_country: "India", pickup_pincode: p.pickup.pincode, pickup_email: p.pickup.email || "noreply@medifinder.in", pickup_phone: p.pickup.phone,
    shipping_customer_name: sf, shipping_last_name: sl, shipping_address: p.drop.address, shipping_city: p.drop.city, shipping_state: p.drop.state, shipping_country: "India", shipping_pincode: p.drop.pincode, shipping_email: p.drop.email || "noreply@medifinder.in", shipping_phone: p.drop.phone }) });
  if (!created.shipment_id) throw new Error("Shiprocket return: " + JSON.stringify(created).slice(0, 200));
  const awb = await srFetch("/courier/assign/awb", { method: "POST", body: JSON.stringify({ shipment_id: created.shipment_id, courier_id: qt.courierId, is_return: 1 }) });
  const code = awb?.response?.data?.awb_code; if (!code) throw new Error("Shiprocket return AWB: " + JSON.stringify(awb).slice(0, 200));
  await srFetch("/courier/generate/pickup", { method: "POST", body: JSON.stringify({ shipment_id: [created.shipment_id] }) }).catch(() => {});
  return { provider: "shiprocket", courierName: awb.response.data.courier_name || qt.courierName, awb: String(code), shipmentId: String(created.shipment_id), rate: qt.rate };
}

/* ---- NimbusPost Partner API v2 ----
   Base https://api-v2.nimbuspost.com, headers x-api-key / x-api-secret (admin key), envelope {success,data,meta}.
   Forward shipments only (returns go to Shiprocket). Needs a warehouse_id: merchants.nimbus_warehouse_id if set,
   otherwise GET /v2/warehouses matched by pickup pincode. A missing warehouse blocks
   forward dispatch; it must never trigger a Shiprocket fallback. */
const NB = () => env("NIMBUS_BASE") || "https://api-v2.nimbuspost.com";
// Pull every useful bit out of a NimbusPost error body (message / title / detail / errors[] ...)
function nbErrText(j: any): string {
  const e = j?.error;
  const parts: string[] = [];
  const add = (v: unknown) => { if (v === undefined || v === null || v === "") return; const s = typeof v === "string" ? v : JSON.stringify(v); if (!parts.includes(s)) parts.push(s); };
  if (typeof e === "string") add(e);
  else if (e && typeof e === "object") { add(e.message); add(e.title); add(e.detail); add(e.code); add(e.errors); add(e.details); add(e.violations); }
  add(j?.message); add(j?.detail); add(j?.errors);
  return parts.length ? parts.join(" | ") : JSON.stringify(j).slice(0, 600);
}
async function nbFetch(path: string, init: RequestInit = {}): Promise<any> {
  const r = await fetch(NB() + path, { ...init, headers: { "Content-Type": "application/json", "x-api-key": env("NIMBUS_API_KEY"), "x-api-secret": env("NIMBUS_API_SECRET") } });
  const raw = await r.text();
  let j: any = {}; try { j = JSON.parse(raw); } catch { j = { raw: raw.slice(0, 600) }; }
  if (!r.ok || j.success === false) {
    const m = nbErrText(j);
    console.error(`[courier] nimbus ${init.method || "GET"} ${path} status=${r.status} body=${raw.slice(0, 1500)}`);
    throw new Error(`NimbusPost ${path} [${r.status}]: ${m.slice(0, 600)}`);
  }
  return j;
}
const warehouseCache = new Map<string, string>();
async function nbWarehouse(p: Parcel): Promise<string> {
  const direct = p.merchant?.nimbus_warehouse_id; if (direct) return String(direct);
  const pin = p.pickup.pincode; const hit = warehouseCache.get(pin); if (hit) return hit;
  const j = await nbFetch("/v2/warehouses");
  const d = j?.data; const list: any[] = Array.isArray(d) ? d : (d?.items || d?.warehouses || d?.results || []);
  const pinOfW = (w: any) => String(w?.pincode ?? w?.pin ?? w?.address?.pincode ?? w?.pickup_address?.pincode ?? "");
  const idOf = (w: any) => String(w?.warehouse_id ?? w?.id ?? w?.code ?? "");
  const same = list.filter(w => pinOfW(w) === pin && idOf(w));
  const phone = String(p.pickup.phone || "").slice(-10);
  const w = same.find(x => phone && String(x?.phone ?? x?.contact_phone ?? "").slice(-10) === phone) || same[0];
  if (!w) throw new Error(`NimbusPost: no warehouse for pincode ${pin} (add one in the NimbusPost panel)`);
  const id = idOf(w); warehouseCache.set(pin, id); return id;
}
async function nbQuote(p: Parcel): Promise<Quote[]> {
  if (!env("NIMBUS_API_KEY") || !env("NIMBUS_API_SECRET")) throw new Error("NimbusPost key/secret not set");
  if (p.isReturn) return [];
  await nbWarehouse(p); // fail closed when the verified pickup has no NimbusPost warehouse
  const body: any = { pickupPincode: p.pickup.pincode, deliveryPincode: p.drop.pincode, paymentMode: p.cod ? "cod" : "prepaid", packages: [{ weight: Math.max(1, Math.round(p.weightKg * 1000)), length: p.lengthCm, width: p.widthCm, height: p.heightCm }] };
  if (p.cod) body.orderValuePaise = Math.round(p.value * 100);
  const j = await nbFetch("/v2/serviceability", { method: "POST", body: JSON.stringify(body) });
  return (j?.data?.available || []).map((c: any) => ({ provider: "nimbuspost", courierId: c.courierId, courierName: c.courierName, rate: num(c.result?.totalPaise) / 100 })).filter((c: Quote) => c.rate > 0 && c.courierId);
}
async function nbBook(p: Parcel, qt: Quote): Promise<Booking> {
  const warehouseId = await nbWarehouse(p);
  const reqBody = {
    order_number: p.ref, order_type: "b2c", payment_mode: p.cod ? "cod" : "prepaid", order_collectable_amount: p.cod ? Math.round(p.value) : 0, warehouse_id: warehouseId,
    shipping_address: { name: p.drop.name, email: p.drop.email || "noreply@medifinder.in", address: p.drop.address, address_opt: "", pincode: Number(p.drop.pincode), city: p.drop.city, state: p.drop.state, country: "India", phone: Number(String(p.drop.phone).replace(/\D/g, "").slice(-10)) },
    items: p.items.map(i => ({ name: i.name, qty: i.units, price: i.price, sku: i.sku })),
    package: { weight: p.weightKg, length: p.lengthCm, width: p.widthCm, height: p.heightCm }, courier_id: qt.courierId };
  console.log(`[courier] nimbus book request ${JSON.stringify({ ...reqBody, shipping_address: { ...reqBody.shipping_address, phone: "***", email: "***" } }).slice(0, 1500)}`);
  const post = (orderNumber: string) => nbFetch("/v2/shipments", { method: "POST", body: JSON.stringify({ ...reqBody, order_number: orderNumber }) });
  let j: any;
  // Do not retry with a new order number on duplicate/ambiguous responses: the provider may already have created the first shipment.
  // Reconcile the order in the NimbusPost panel before any manual retry.
  j = await post(p.ref);
  const b = j?.data?.booking || {};
  if (!b.awb) throw new Error("NimbusPost AWB missing: " + JSON.stringify(j).slice(0, 400));
  const total = num(b.price?.total);
  // best-effort pickup request (courier-side refusal is not an error)
  nbFetch("/v2/shipments/pickup", { method: "POST", body: JSON.stringify({ order_id: b.order_id || j?.data?.order?.order_id }) }).catch(() => {});
  return { provider: "nimbuspost", courierName: b.courier_name || qt.courierName, awb: String(b.awb), shipmentId: String(b.order_id || j?.data?.order?.order_id || ""), rate: total > 0 ? total : qt.rate, providerOrderId: String(b.order_id || j?.data?.order?.order_id || "") };
}

/* ---- Shipping label (PDF) download ---- */
function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf); let s = ""; const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode(...bytes.subarray(i, i + CH));
  return btoa(s);
}
async function fetchLabelPdf(order: any): Promise<{ base64: string; contentType: string }> {
  let url = "";
  if (order.courier_provider === "shiprocket") {
    if (!order.courier_shipment_id) throw new Error("Shiprocket shipment id missing on this order");
    const j = await srFetch("/courier/generate/label", { method: "POST", body: JSON.stringify({ shipment_id: [Number(order.courier_shipment_id)] }) });
    url = j?.label_url || (Array.isArray(j?.label_url) ? j.label_url[0] : "");
    if (!url) throw new Error("Shiprocket did not return a label yet: " + JSON.stringify(j).slice(0, 160));
  } else if (order.courier_provider === "nimbuspost") {
    const oid = order.courier_shipment_id || order.order_id;
    const j = await nbFetch("/v2/shipments/labels", { method: "POST", body: JSON.stringify({ order_ids: [String(oid)] }) });
    url = j?.data?.url || "";
    if (!url) throw new Error("NimbusPost did not return a label: " + JSON.stringify(j).slice(0, 160));
  } else throw new Error("Unknown courier provider");
  const r = await fetch(url);
  if (!r.ok) throw new Error("Label file could not be fetched (" + r.status + ")");
  return { base64: toBase64(await r.arrayBuffer()), contentType: r.headers.get("content-type") || "application/pdf" };
}

async function bookCheapestInner(p: Parcel, errors: string[], preferredProvider?: string, nimbusOnly = false) {
  // Forward merchant dispatch is NimbusPost-only; no Shiprocket fallback is permitted.
  // Return pickups retain their existing provider path until NimbusPost returns support is configured.
  const settled = nimbusOnly ? await Promise.allSettled([nbQuote(p)]) : await Promise.allSettled([srQuote(p), nbQuote(p)]);
  settled.forEach(s => { if (s.status === "rejected") errors.push(String((s.reason as any)?.message || s.reason)); });
  // Keep one cheapest quote per provider. Forward dispatch passes nimbusOnly=true;
  // reverse/return paths may still compare providers under their separate policy.
  const allQuotes: Quote[] = settled.flatMap(s => s.status === "fulfilled" ? s.value : []);
  const cheapestByProvider = new Map<string, Quote>();
  for (const q of allQuotes) {
    const prev = cheapestByProvider.get(q.provider);
    if (!prev || q.rate < prev.rate) cheapestByProvider.set(q.provider, q);
  }
  const quotes: Quote[] = [...cheapestByProvider.values()].sort((a, b) => {
    if (preferredProvider && a.provider !== b.provider) {
      if (a.provider === preferredProvider) return -1;
      if (b.provider === preferredProvider) return 1;
    }
    return a.rate - b.rate;
  });
  if (!quotes.length) { console.error(`[courier] no quotes: ${errors.join(" | ")}`); throw new Error("No courier is serviceable for this route. " + errors.join(" | ")); }
  const tried = new Set<string>();
  for (const q of quotes) {
    const k = q.provider + q.courierId; if (tried.has(k)) continue; tried.add(k);
    try { return { booking: q.provider === "shiprocket" ? await srBook(p, q) : await nbBook(p, q), quotes: quotes.slice(0, 6), errors }; }
    catch (e) {
      const message = String((e as Error).message);
      errors.push(message);
      console.error(`[courier] book failed provider=${q.provider} courier=${q.courierName}: ${message}`);
      // Never fall back after a provider has created a shipment but failed to return its AWB.
      if (message.startsWith("SHIPMENT_CREATED_NO_AWB:")) throw new Error(message);
      /* otherwise continue to the other provider */
    }
  }
  throw new Error("Booking failed with every courier. " + errors.join(" | "));
}
// wrapper: every provider error (even when a later courier succeeded) is saved for Admin > Error Logs
async function bookCheapest(p: Parcel, preferredProvider?: string, nimbusOnly = false) {
  const errors: string[] = [];
  try { return await bookCheapestInner(p, errors, preferredProvider, nimbusOnly); }
  finally {
    const seen = new Set<string>();
    const rows = errors.filter(m => { if (seen.has(m)) return false; seen.add(m); return true; })
      .map(m => ({ source: srcOf(m), action: p.isReturn ? "return" : "dispatch", order_id: p.ref, merchant_id: p.merchant?.id ?? null, message: m, details: { order: p.ref } }));
    await logErr(rows);
  }
}

const pinOf = (s: string) => (String(s || "").match(/\b(\d{6})\b/) || [])[1] || "";
async function pincodeInfo(pin: string) {
  try { const j = await (await fetch("https://api.postalpincode.in/pincode/" + pin)).json(); const po = j?.[0]?.PostOffice?.[0]; return { city: po?.District || "", state: po?.State || "" }; } catch { return { city: "", state: "" }; }
}
const isCod = (o: any) => /cod|cash/.test(String(o.payment_mode || o.payment_method || "").toLowerCase());

async function loadParcel(admin: any, merchant: any, order: any, isReturn: boolean, ref: string, auth: string, retQty?: number, retName?: string): Promise<Parcel> {
  const { data: rows, error: itemError } = await admin.from("order_items")
    .select("medicine_id, product_name, name, quantity, unit_price, price, weight_kg, length_cm, width_cm, height_cm, is_custom, product_snapshot")
    .eq("order_id", order.order_id);
  if (itemError || !rows?.length) throw new Error("Dispatch blocked: order item shipping details could not be loaded.");
  let items = (rows || []).map((i: any) => {
    const snap = i.product_snapshot && typeof i.product_snapshot === "object" ? i.product_snapshot : {};
    return {
      id: i.medicine_id, isCustom: !!i.is_custom || !i.medicine_id,
      name: i.product_name || i.name || "Item", units: num(i.quantity) || 1, price: num(i.unit_price || i.price),
      weightKg: num(i.weight_kg || snap.weight_kg),
      lengthCm: num(i.length_cm || snap.length_cm), widthCm: num(i.width_cm || snap.width_cm), heightCm: num(i.height_cm || snap.height_cm)
    };
  });
  if (retName) { const hit = items.filter((i: any) => i.name.toLowerCase() === retName.toLowerCase()); if (!hit.length) throw new Error("Requested return/exchange item was not found in the original order"); items = hit.map((i: any) => ({ ...i, units: retQty || i.units })); }
  // Shiprocket rejects an order when two lines share a SKU -> merge lines of the same medicine
  { const merged: any[] = []; for (const it of items) { const same = it.id ? merged.find((m: any) => String(m.id) === String(it.id)) : null; if (same) same.units += it.units; else merged.push({ ...it }); } items = merged; }
  const ids = [...new Set(items.map((i: any) => i.id).filter(Boolean))]; const w: Record<string, number> = {};
  if (ids.length) { const { data: meds } = await admin.from("medicines").select("id, weight_kg").in("id", ids); (meds || []).forEach((m: any) => { w[m.id] = num(m.weight_kg); }); }
  if (items.some((i: any) => !i.id && (!i.isCustom || !(i.weightKg > 0) || !(i.lengthCm > 0) || !(i.widthCm > 0) || !(i.heightCm > 0)))) {
    throw new Error("Dispatch blocked: custom medicine lines must include verified packed weight and all three package dimensions.");
  }
  // Use the immutable order-item shipping snapshot first; catalogue weight is the fallback for older lines.
  const weightKg = items.reduce((s: number, i: any) => {
    const savedWeight = i.weightKg > 0 ? i.weightKg : (Number.isFinite(w[i.id]) && w[i.id] > 0 ? w[i.id] : 0.2);
    return s + savedWeight * i.units;
  }, 0);
  const lengthCm = Math.max(...items.map((i: any) => i.lengthCm > 0 ? i.lengthCm : 10));
  const widthCm = Math.max(...items.map((i: any) => i.widthCm > 0 ? i.widthCm : 10));
  const heightCm = Math.max(1, items.reduce((sum: number, i: any) => sum + (i.heightCm > 0 ? i.heightCm : 10) * i.units, 0));
  if ([lengthCm, widthCm, heightCm].some(v => !Number.isFinite(v) || v <= 0 || v > 150)) {
    throw new Error("Dispatch blocked: package dimensions are outside the supported range.");
  }
  if (num(order.package_weight_kg) > 0 && Math.abs(num(order.package_weight_kg) - weightKg) > 0.01) {
    throw new Error("Dispatch blocked: saved order weight does not match its item shipping snapshots. Recheck the packed parcel.");
  }
  if (!Number.isFinite(weightKg) || weightKg <= 0 || weightKg > 50) {
    throw new Error("Dispatch blocked: verified parcel weight is outside the supported range.");
  }
  const custAddr = order.customer_address || order.delivery_address || order.address || "";
  let warehouseQuery = admin.from("merchant_warehouses")
    .select("id,warehouse_name,address,city,state,pincode,status,nimbus_warehouse_id")
    .eq("merchant_id", merchant.id)
    .eq("status", "verified");
  // When checkout stored the quote's warehouse on the order, dispatch must use
  // that exact verified pickup point rather than silently switching warehouses.
  if (order.merchant_warehouse_id) warehouseQuery = warehouseQuery.eq("id", order.merchant_warehouse_id);
  else warehouseQuery = warehouseQuery.order("reviewed_at", { ascending: false }).limit(1);
  const { data: whRows, error: whError } = await warehouseQuery;
  if (whError) throw new Error("Could not verify the merchant warehouse. Dispatch is blocked.");
  const wh = whRows?.[0] || null;
  // Never fall back to the merchant's shop/profile address: forward dispatch and
  // return routing must use the Admin-verified warehouse pickup destination.
  if (!wh) throw new Error("Dispatch blocked: your warehouse must be verified by Admin before courier booking.");
  const mPin = String(wh.pincode || "").replace(/\D/g, "");
  const custPin = pinOf(custAddr);
  if (!/^\d{6}$/.test(mPin) || !/^\d{6}$/.test(custPin) || !wh.address || !wh.city || !wh.state) {
    throw new Error("A complete Admin-verified warehouse address and customer pincode are required for courier booking.");
  }
  const [ci, mi] = await Promise.all([
    pincodeInfo(custPin),
    Promise.resolve({ city: wh.city, state: wh.state })
  ]);
  const cust: Party = { name: order.customer_name || order.user_name || "Customer", phone: String(order.customer_phone || order.user_phone || ""), email: order.user_email || order.customer_email || "", address: custAddr, city: ci.city, state: ci.state, pincode: custPin };
  const shop: Party = { name: wh.warehouse_name || merchant.shop_name || merchant.owner_name || "Pharmacy", phone: String(merchant.phone || ""), email: merchant.email || "", address: wh.address, city: mi.city, state: mi.state, pincode: mPin };
  const value = items.reduce((s: number, i: any) => s + i.price * i.units, 0) || num(order.total_amount);
  const dispatchMerchant = { ...merchant, nimbus_warehouse_id: wh.nimbus_warehouse_id || merchant.nimbus_warehouse_id || null };
  return { ref, weightKg, lengthCm, widthCm, heightCm, cod: !isReturn && isCod(order), value, isReturn, pickup: isReturn ? cust : shop, drop: isReturn ? shop : cust, auth, merchant: dispatchMerchant,
    items: items.map((i: any, idx: number) => ({ name: i.name, sku: i.id ? "MED" + i.id : "CUSTOM-" + String(order.order_id) + "-" + (idx + 1), units: i.units, price: i.price })) };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  let ctx: { action?: string; order_id?: string; merchant_id?: number | null } = {};
  try {
    const url = env("SUPABASE_URL"), auth = req.headers.get("Authorization") || "";
    const { data: u } = await createClient(url, env("SUPABASE_ANON_KEY"), { global: { headers: { Authorization: auth } } }).auth.getUser();
    if (!u?.user) return json({ success: false, error: "Not signed in" }, 401);
    const admin = createClient(url, env("SUPABASE_SERVICE_ROLE_KEY"));
    _admin = admin;
    const body = await req.json();
    if (body.action === "checkout_quote_nimbus") {
      const pin = String(body.delivery_pincode || "").replace(/\D/g, "");
      const rawItems = Array.isArray(body.items) ? body.items : [];
      if (!/^\d{6}$/.test(pin) || !rawItems.length || rawItems.length > 50) {
        return json({ success: false, error: "Valid delivery PIN and medicine items are required." }, 400);
      }
      // Never accept merchant, value or parcel weight from the browser. Derive all
      // three from live inventory so a customer cannot quote another merchant or
      // manipulate the carrier's declared parcel value/weight.
      const quantities = new Map<number, number>();
      for (const item of rawItems) {
        const id = Number(item?.medicine_id ?? item?.id);
        const qty = Number(item?.quantity ?? item?.qty);
        if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(qty) || qty <= 0 || qty > 100) {
          return json({ success: false, error: "Invalid medicine ID or quantity." }, 400);
        }
        quantities.set(id, (quantities.get(id) || 0) + qty);
      }
      const ids = [...quantities.keys()];
      const { data: meds, error: medsError } = await admin.from("medicines")
        .select("id,merchant_id,selling_price,unit_price,mrp,stock_qty,status,weight_kg,product_name")
        .in("id", ids);
      if (medsError || !meds || meds.length !== ids.length) {
        return json({ success: false, error: "Cart inventory could not be verified." }, 409);
      }
      const merchantIds = [...new Set(meds.map((m: any) => Number(m.merchant_id)).filter(Number.isSafeInteger))];
      if (merchantIds.length !== 1 || meds.some((m: any) => !m.merchant_id)) {
        return json({ success: false, error: "Standard courier checkout currently requires products from one pharmacy." }, 409);
      }
      let weight = 0, value = 0;
      for (const med of meds as any[]) {
        const qty = quantities.get(Number(med.id)) || 0;
        const price = Number(med.selling_price || med.unit_price || med.mrp || 0);
        const storedWeight = Number(med.weight_kg || 0);
        const itemWeight = Number.isFinite(storedWeight) && storedWeight > 0 ? storedWeight : 0.2;
        if (!["active", "approved"].includes(String(med.status || "").toLowerCase()) ||
            Number(med.stock_qty || 0) < qty || !Number.isFinite(price) || price <= 0) {
          return json({ success: false, error: "A product is unavailable or out of stock." }, 409);
        }
        weight += itemWeight * qty;
        value += price * qty;
      }
      if (!Number.isFinite(weight) || weight <= 0 || weight > 50) {
        return json({ success: false, error: "Verified parcel weight is outside the supported range." }, 400);
      }
      const mid = merchantIds[0];
      const { data: merchant, error: me } = await admin.from("merchants")
        .select("id,shop_name,owner_name,phone,email,nimbus_warehouse_id")
        .eq("id", mid).maybeSingle();
      if (me || !merchant) return json({ success: false, error: "Merchant pickup details unavailable." }, 409);
      const { data: warehouses, error: whError } = await admin.from("merchant_warehouses")
        .select("id,warehouse_name,address,city,state,pincode,status,nimbus_warehouse_id")
        .eq("merchant_id", mid).eq("status", "verified")
        .order("reviewed_at", { ascending: false }).limit(1);
      const wh = warehouses?.[0];
      const pickupPin = String(wh?.pincode || "").replace(/\D/g, "");
      if (whError || !wh || !/^\d{6}$/.test(pickupPin) || !wh.address || !wh.city || !wh.state) {
        return json({ success: false, serviceable: false, error: "A complete Admin-verified merchant warehouse is required before shipping can be quoted." }, 409);
      }
      const pickup = {
        name: String(wh.warehouse_name || merchant.shop_name || merchant.owner_name || "Pharmacy"),
        phone: String(merchant.phone || ""), email: String(merchant.email || ""),
        address: String(wh.address), city: String(wh.city), state: String(wh.state), pincode: pickupPin
      };
      const quoteMerchant = { ...merchant, pincode: pickupPin, nimbus_warehouse_id: wh.nimbus_warehouse_id || merchant.nimbus_warehouse_id || null };
      const p: Parcel = {
        ref: "QUOTE-" + crypto.randomUUID(), weightKg: weight, cod: false, value,
        pickup, drop: { name: "Customer", phone: "", email: "", address: "", city: "", state: "", pincode: pin },
        auth, merchant: quoteMerchant, items: [], isReturn: false
      };
      try {
        const qs = await nbQuote(p);
        const q = qs.filter((x: any) => Number.isFinite(Number(x.rate)) && Number(x.rate) >= 0)
          .sort((a, b) => Number(a.rate) - Number(b.rate))[0];
        if (!q) return json({ success: true, serviceable: false, provider: "nimbuspost", error: "NimbusPost has no serviceable courier for this PIN code." }, 200);
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
        const productLines = ids.map(id => ({ medicine_id: id, quantity: quantities.get(id) || 0 }));
        const quoteAmount = Number(Number(q.rate).toFixed(2));
        // Customer delivery price is identical for COD and prepaid. COD handling is
        // billed separately as the fixed ₹11 checkout fee, never as a carrier quote surcharge.
        // Orders of ₹499+ keep the existing free-delivery threshold.
        const customerDeliveryFee = value >= 499 ? 0 : (quoteAmount >= 100 ? 60 : Number(Math.max(0, quoteAmount - 30).toFixed(2)));
        const { data: savedQuote, error: quoteSaveError } = await admin.from("nimbuspost_checkout_quotes").insert({
          user_id: u.user.id, merchant_id: mid, warehouse_id: wh.id,
          destination_pincode: pin, product_lines: productLines,
          subtotal: Number(value.toFixed(2)), weight_kg: Number(weight.toFixed(3)),
          quote_amount: quoteAmount, courier_name: String(q.courierName || "").slice(0, 160),
          provider: "nimbuspost", status: "issued", expires_at: expiresAt
        }).select("id,quote_name,expires_at").single();
        if (quoteSaveError || !savedQuote) {
          console.error("NimbusPost quote ledger insert failed", quoteSaveError?.message || "no row");
          return json({ success: false, serviceable: false, error: "Could not securely save the NimbusPost quote. Please retry." }, 500);
        }
        return json({
          success: true, serviceable: true, quote_id: savedQuote.id, quote_name: savedQuote.quote_name, expires_at: savedQuote.expires_at,
          rate: customerDeliveryFee, customer_delivery_fee: customerDeliveryFee, courier_rate: quoteAmount, courier_name: q.courierName || null, provider: "nimbuspost",
          merchant_id: mid, warehouse_id: wh.id, warehouse_name: pickup.name, pickup_pincode: pickupPin, delivery_pincode: pin,
          weight_kg: Number(weight.toFixed(3)), subtotal: Number(value.toFixed(2))
        });
      } catch (e) {
        return json({ success: false, serviceable: false, error: String((e as Error).message || e) }, 200);
      }
    }
    ctx = { action: body.action, order_id: body.order_id || (body.return_id ? "return:" + body.return_id : undefined), merchant_id: null };

    const { data: ms } = await admin.from("merchants").select("*").eq("auth_user_id", u.user.id).order("id", { ascending: true }).limit(1);
    const merchant = ms?.[0];
    if (!merchant) return json({ success: false, error: "No merchant linked to this login" }, 403);
    ctx = { action: body.action, order_id: body.order_id || (body.return_id ? "return:" + body.return_id : undefined), merchant_id: merchant.id };

    if (body.action === "save_warehouse") {
      const w = body.warehouse || {};
      const name = String(w.warehouse_name || "").trim().slice(0, 160);
      const address = String(w.address || "").trim().slice(0, 500);
      const city = String(w.city || "").trim().slice(0, 120);
      const district = String(w.district || "").trim().slice(0, 120);
      const state = String(w.state || "").trim().slice(0, 120);
      const pin = String(w.pincode || "").replace(/\D/g, "");
      if (!name || !address || !city || !state || !/^[1-9]\d{5}$/.test(pin)) {
        return json({ success: false, error: "Warehouse name, full address, city, state and valid 6-digit pickup PIN are required." }, 400);
      }
      const { data: oldRows, error: oldErr } = await admin.from("merchant_warehouses")
        .select("id,warehouse_name,address,city,state,pincode,status,nimbus_sync_status,nimbus_warehouse_id")
        .eq("merchant_id", merchant.id).order("created_at", { ascending: false }).limit(1);
      if (oldErr) return json({ success: false, error: "Could not load saved pickup address: " + oldErr.message }, 500);
      const old = oldRows?.[0];
      const sameAddress = !!old &&
        String(old.warehouse_name || "").trim().toLowerCase() === name.toLowerCase() &&
        String(old.address || "").trim().toLowerCase() === address.toLowerCase() &&
        String(old.city || "").trim().toLowerCase() === city.toLowerCase() &&
        String(old.state || "").trim().toLowerCase() === state.toLowerCase() &&
        String(old.pincode || "").replace(/\D/g, "") === pin;
      const stillVerified = sameAddress && String(old?.status || "").toLowerCase() === "verified" &&
        ["verified", "synced"].includes(String(old?.nimbus_sync_status || "").toLowerCase()) &&
        !!old?.nimbus_warehouse_id;
      const row: any = {
        merchant_id: merchant.id, warehouse_name: name, address, city, district: district || null, state, pincode: pin,
        latitude: w.latitude !== null && w.latitude !== undefined && w.latitude !== "" && Number.isFinite(Number(w.latitude)) ? Number(w.latitude) : null,
        longitude: w.longitude !== null && w.longitude !== undefined && w.longitude !== "" && Number.isFinite(Number(w.longitude)) ? Number(w.longitude) : null,
        proof_url: String(w.proof_url || "").trim() || null,
        status: stillVerified ? "verified" : "pending",
        rejection_reason: null, submitted_at: new Date().toISOString(),
        reviewed_at: stillVerified ? new Date().toISOString() : null, reviewed_by: null,
        nimbus_sync_status: stillVerified ? "verified" : "pending",
        nimbus_warehouse_id: stillVerified ? old.nimbus_warehouse_id : null,
        nimbus_sync_error: null,
        nimbus_synced_at: stillVerified ? new Date().toISOString() : null
      };
      let saved: any;
      if (old?.id) {
        const { data, error } = await admin.from("merchant_warehouses").update(row).eq("id", old.id).eq("merchant_id", merchant.id).select("*").single();
        if (error || !data) return json({ success: false, error: "Could not save pickup warehouse: " + (error?.message || "no row returned") }, 500);
        saved = data;
      } else {
        const { data, error } = await admin.from("merchant_warehouses").insert(row).select("*").single();
        if (error || !data) return json({ success: false, error: "Could not save pickup warehouse: " + (error?.message || "no row returned") }, 500);
        saved = data;
      }
      const { error: merchantUpdateError } = await admin.from("merchants")
        .update({ nimbus_warehouse_id: stillVerified ? old.nimbus_warehouse_id : null }).eq("id", merchant.id);
      if (merchantUpdateError) return json({ success: false, error: "Pickup saved, but the linked NimbusPost warehouse reference could not be refreshed." }, 500);
      return json({
        success: true, verified: stillVerified, status: stillVerified ? "verified" : "pending",
        message: stillVerified ? "This pickup address is already verified by NimbusPost OTP." : "Pickup address saved. Complete NimbusPost OTP verification to enable courier pickup.",
        warehouse: { id: saved.id, name: saved.warehouse_name, address: saved.address, city: saved.city, district: saved.district, state: saved.state, pincode: saved.pincode, nimbus_warehouse_id: saved.nimbus_warehouse_id, nimbus_sync_status: saved.nimbus_sync_status }
      });
    }

    if (body.action === "dispatch") {
      const { data: order } = await admin.from("orders").select("*").eq("order_id", body.order_id).eq("merchant_id", merchant.id).maybeSingle();
      if (!order) return json({ success: false, error: "Order not found" }, 404);
      const { data: complianceSettings } = await admin.from("dispatch_compliance_settings")
        .select("label_compliance_enabled").eq("id", true).maybeSingle();
      const labelComplianceEnabled = complianceSettings?.label_compliance_enabled === true;
      // Standard 5–7 day shipping is the only order type eligible for NimbusPost.
      // Express / same-day orders must be dispatched through MediFinder's rider network.
      if (String(order.delivery_speed || "manual").toLowerCase() !== "manual") {
        return json({ success: false, error: "This order uses MediFinder Express/Same-day delivery. Dispatch it through MediFinder India riders, not NimbusPost." }, 409);
      }
      const manualPrescriptionOrder = order.prescription_required === true && num(order.package_weight_kg) > 0;
      if ((!order.nimbuspost_quote_id && !manualPrescriptionOrder) || !order.merchant_warehouse_id) {
        return json({ success: false, error: "Dispatch blocked: this standard order has no verified NimbusPost checkout quote or approved manual-prescription shipping snapshot, and linked Admin-verified pickup warehouse." }, 409);
      }
      if (order.courier_tracking && order.courier_provider) return json({ success: true, already: true, awb_code: order.courier_tracking, courier_name: order.courier_name, provider: order.courier_provider });
      if (order.status !== "accepted") return json({ success: false, error: "Order must be accepted before dispatch" }, 409);
      if (!order.invoice_verified_at) {
        await admin.from("dispatch_compliance_alerts").upsert({
          order_id: order.order_id, merchant_id: merchant.id,
          shop_name: String(merchant.shop_name || merchant.merchant_name || "Merchant"),
          alert_type: "invoice_not_verified",
          message: "Merchant attempted courier dispatch without confirming invoice review / download.",
          status: "open", created_at: new Date().toISOString()
        }, { onConflict: "order_id,alert_type" });
        return json({ success: false, error: "Dispatch blocked: open and download the invoice, then confirm that you have checked it." }, 409);
      }
      if (!merchant.signature_url || String(merchant.signature_status || "").toLowerCase() !== "verified") return json({ success: false, error: "Dispatch blocked: your uploaded signature must be verified by Admin first." }, 409);
      // Atomic status transition prevents two dispatch clicks from creating duplicate paid shipments.
      const { data: locked, error: lockErr } = await admin.from("orders").update({ status: "dispatching" }).eq("id", order.id).eq("merchant_id", merchant.id).eq("status", "accepted").or("courier_tracking.is.null,courier_tracking.eq.").select("id").maybeSingle();
      if (lockErr || !locked) return json({ success: false, error: "This order is already being dispatched. Refresh the order before retrying." }, 409);
      let externalBookingCreated = false;
      try {
        const preference = String(body.provider_preference || "auto").toLowerCase();
        if (preference !== "nimbuspost") throw new Error("Standard 5–7 day dispatch is NimbusPost-only. Other courier providers are not permitted.");
        const { booking, quotes, errors } = await bookCheapest(await loadParcel(admin, merchant, order, false, order.order_id, auth), "nimbuspost", true);
        externalBookingCreated = true;
        const { error: saveErr } = await admin.from("orders").update({
          status: "shipped", delivery_partner: "courier", courier_provider: booking.provider,
          courier_name: booking.courierName, courier_tracking: booking.awb,
          courier_shipment_id: booking.shipmentId, courier_order_id: booking.providerOrderId || null,
          courier_cost: booking.rate, courier_quotes: quotes,
          label_reminder_at: labelComplianceEnabled ? new Date(Date.now() + 2 * 60 * 1000).toISOString() : null
        }).eq("id", order.id).eq("status", "dispatching");
        if (saveErr) throw new Error("Courier created a shipment but saving AWB failed. Do not retry before checking courier panel. " + saveErr.message);
        return json({ success: true, provider: booking.provider, courier_name: booking.courierName, awb_code: booking.awb, cost: booking.rate, quotes, errors });
      } catch (e) {
        if (!externalBookingCreated) await admin.from("orders").update({ status: "accepted" }).eq("id", order.id).eq("status", "dispatching");
        else await logErr([{ source: "courier", action: "dispatch_reconcile", order_id: order.order_id, merchant_id: merchant.id, message: "Provider may have created shipment but saving AWB failed. Check provider panel before retrying.", details: { error: String((e as Error).message || e) } }]);
        throw e;
      }
    }

    if (body.action === "label") {
      const { data: order } = await admin.from("orders").select("*").eq("order_id", body.order_id).eq("merchant_id", merchant.id).maybeSingle();
      if (!order) return json({ success: false, error: "Order not found" }, 404);
      if (!order.courier_provider || !order.courier_tracking) return json({ success: false, error: "This order was not booked through a courier company" }, 400);
      const pdf = await fetchLabelPdf(order);
      const { error: labelRecordError } = await admin.rpc("courier_record_label_download", { p_order_id: order.order_id });
      if (labelRecordError) console.warn("[courier] could not record label download reminder:", labelRecordError.message);
      return json({ success: true, filename: `label-${order.order_id}-${order.courier_tracking}.pdf`, content_type: pdf.contentType, base64: pdf.base64, provider: order.courier_provider });
    }

    if (body.action === "exchange_dispatch") {
      const { data: ret } = await admin.from("returns").select("*").eq("id", body.return_id).eq("merchant_id", merchant.id).maybeSingle();
      if (!ret) return json({ success: false, error: "Exchange request not found" }, 404);
      if (ret.request_type !== "exchange") return json({ success: false, error: "This request is not an exchange" }, 400);
      if (ret.replacement_awb) return json({ success: true, already: true, awb_code: ret.replacement_awb, courier_name: ret.replacement_courier_name, provider: ret.replacement_provider });
      if (ret.status !== "inspection_passed" || ret.inspection_status !== "resellable") return json({ success: false, error: "Exchange can be dispatched only after the returned item is received and inspected as resellable." }, 409);
      if (ret.return_fee_payer === "customer" && ret.exchange_fee_status !== "paid" && ret.exchange_fee_status !== "waived") return json({ success: false, error: "Customer-paid exchange courier charges must be quoted, collected and verified before replacement dispatch. No replacement shipment was created." }, 409);
      if (!merchant.signature_url || String(merchant.signature_status || "").toLowerCase() !== "verified") return json({ success: false, error: "Dispatch blocked: your uploaded signature must be verified by Admin first." }, 409);
      const { data: order } = await admin.from("orders").select("*").eq("order_id", ret.order_id).eq("merchant_id", merchant.id).maybeSingle();
      if (!order) return json({ success: false, error: "Original order not found" }, 404);
      const { data: locked, error: lockErr } = await admin.from("returns").update({ status: "replacement_dispatching" })
        .eq("id", ret.id).eq("merchant_id", merchant.id).eq("status", "inspection_passed").is("replacement_awb", null).select("id").maybeSingle();
      if (lockErr || !locked) return json({ success: false, error: "Replacement is already being dispatched. Refresh before retrying." }, 409);
      let bookingCreated = false;
      try {
        const parcel = await loadParcel(admin, merchant, order, false, ("EX-" + String(ret.id).replace(/-/g, "").slice(0, 16)).slice(0, 20), auth, num(ret.quantity), ret.medicine_name);
        parcel.cod = false;
        const { booking, quotes, errors } = await bookCheapest(parcel, "nimbuspost", true);
        bookingCreated = true;
        const { error: saveErr } = await admin.from("returns").update({
          status: "replacement_dispatched", replacement_provider: "nimbuspost",
          replacement_courier_name: booking.courierName, replacement_awb: booking.awb,
          replacement_shipment_id: booking.shipmentId, replacement_courier_cost: booking.rate,
          replacement_dispatched_at: new Date().toISOString()
        }).eq("id", ret.id).eq("status", "replacement_dispatching");
        if (saveErr) throw new Error("NimbusPost may have created the replacement shipment but saving its AWB failed. Check NimbusPost panel before retrying. " + saveErr.message);
        return json({ success: true, provider: "nimbuspost", courier_name: booking.courierName, awb_code: booking.awb, cost: booking.rate, quotes, errors });
      } catch (e) {
        const message = String((e as Error).message || e);
        if (bookingCreated || /AWB missing|may have created|timeout|network/i.test(message)) {
          await admin.from("returns").update({ status: "replacement_reconcile_required" }).eq("id", ret.id).eq("status", "replacement_dispatching");
        } else {
          await admin.from("returns").update({ status: "inspection_passed" }).eq("id", ret.id).eq("status", "replacement_dispatching");
        }
        throw e;
      }
    }

    if (body.action === "return") {
      const { data: ret } = await admin.from("returns").select("*").eq("id", body.return_id).eq("merchant_id", merchant.id).maybeSingle();
      if (!ret) return json({ success: false, error: "Return not found" }, 404);
      if (ret.return_awb) return json({ success: true, already: true, awb_code: ret.return_awb, courier_name: ret.return_courier_name, provider: ret.return_provider });
      if (ret.status !== "approved") return json({ success: false, error: "Approve the return first" }, 400);
      const { data: order } = await admin.from("orders").select("*").eq("order_id", ret.order_id).eq("merchant_id", merchant.id).maybeSingle();
      if (!order) return json({ success: false, error: "Order not found" }, 404);
      if (order.delivery_partner !== "courier") return json({ success: true, skipped: true, reason: "Order was not delivered by a courier company" });
      return json({ success: false, error: "NimbusPost reverse pickup requires the account's V1 reverse-shipment credentials (API key, login email and password). The configured V2 key/secret cannot be assumed to authorize the reverse API. No return AWB was created." }, 503);
    }
    return json({ success: false, error: "Unknown action" }, 400);
  } catch (e) {
    const msg = String((e as Error).message || e);
    console.error(`[courier] failed: ${msg.slice(0, 1500)}`);
    // booking failures are already saved per provider; save everything else (label, return, pincode, DB ...)
    if (!/^(Booking failed with every courier|No courier is serviceable)/.test(msg)) await logErr([{ source: srcOf(msg), action: ctx.action, order_id: ctx.order_id, merchant_id: ctx.merchant_id ?? null, message: msg }]);
    return json({ success: false, error: msg }, 500);
  }
});
