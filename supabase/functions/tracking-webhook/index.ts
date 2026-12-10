import { createClient } from "npm:@supabase/supabase-js@2";

// Shared Shiprocket + NimbusPost webhook receiver.
// Configure NimbusPost with ?provider=nimbuspost&token=<SHIPROCKET_WEBHOOK_TOKEN>.
// Keep verify_jwt=false: courier providers do not send a Supabase user JWT.
// The shared token is validated inside this handler before any database write.

const svc = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

const clean = (v: unknown, max = 300) => String(v ?? "").trim().slice(0, max);
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

function mapCourierStatus(label: string): { status: string | null; rank: number } {
  const s = label.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();

  // Do not mistake RTO / return-to-origin delivered events for customer delivery.
  if (/rto|return to origin|undelivered|delivery failed|attempt failed|not delivered/.test(s)) {
    return { status: null, rank: 0 };
  }
  if (/^delivered$|delivered to consignee|shipment delivered/.test(s)) {
    return { status: "delivered", rank: 4 };
  }
  if (/out for delivery|\bofd\b/.test(s)) {
    return { status: "out_for_delivery", rank: 3 };
  }
  if (/in transit|picked up|pickup done|picked by courier|dispatched|departed|reached hub|arrived at hub|shipment movement/.test(s)) {
    return { status: "in_transit", rank: 2 };
  }
  // Manifested / label-created / pickup-scheduled events do not advance beyond
  // the merchant's existing Shipped status.
  return { status: null, rank: 0 };
}

function statusRank(status: string): number {
  const s = String(status || "").toLowerCase();
  return ({
    dispatching: 0,
    shipped: 1,
    in_transit: 2,
    picked_up: 2,
    out_for_delivery: 3,
    delivered: 4,
  } as Record<string, number>)[s] ?? 0;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ ok: false, error: "POST required" }, 405);

  const token = Deno.env.get("SHIPROCKET_WEBHOOK_TOKEN") || "";
  if (!token) return json({ ok: false, error: "webhook token is not configured" }, 500);
  const url = new URL(req.url);
  const supplied = req.headers.get("x-api-key") || req.headers.get("x-webhook-token") || url.searchParams.get("token") || "";
  if (supplied !== token) return json({ ok: false, error: "unauthorized" }, 401);

  let body: any;
  try { body = await req.json(); } catch { return json({ ok: false, error: "invalid JSON" }, 400); }
  const payload = body?.data && typeof body.data === "object"
    ? body.data
    : body?.shipment && typeof body.shipment === "object"
      ? body.shipment
      : body;

  const awb = clean(payload?.awb || payload?.awb_number || payload?.awb_code || payload?.awbNo || payload?.waybill);
  if (!awb) return json({ ok: true, note: "test ping received; no AWB supplied" });

  const provider = url.searchParams.get("provider") === "nimbuspost" ? "nimbuspost" : "shiprocket";
  const label = clean(payload?.current_status || payload?.status || payload?.shipment_status || payload?.status_text || "Update");
  const mapped = mapCourierStatus(label);
  const rawTime = payload?.current_timestamp || payload?.updated_at || payload?.event_time || payload?.timestamp;
  let parsedTime = new Date();
  if (rawTime !== undefined && rawTime !== null && rawTime !== "") {
    const numericTime = Number(rawTime);
    parsedTime = Number.isFinite(numericTime) && numericTime > 0
      ? new Date(numericTime < 1000000000000 ? numericTime * 1000 : numericTime)
      : new Date(String(rawTime).replace(" ", "T"));
  }
  const eventTime = Number.isNaN(parsedTime.getTime()) ? new Date().toISOString() : parsedTime.toISOString();
  const scan = Array.isArray(payload?.scans) ? payload.scans[0] : (payload?.scan || payload?.latest_scan || null);
  const location = clean(scan?.location || scan?.current_location || payload?.location || payload?.current_location, 250) || null;
  const description = clean(scan?.activity || scan?.status || payload?.description || label, 600);
  const rawLat = scan?.latitude ?? scan?.lat ?? payload?.latitude ?? payload?.lat;
  const rawLng = scan?.longitude ?? scan?.lng ?? scan?.lon ?? payload?.longitude ?? payload?.lng ?? payload?.lon;
  const latitude = Number.isFinite(Number(rawLat)) && Number(rawLat) >= -90 && Number(rawLat) <= 90 ? Number(rawLat) : null;
  const longitude = Number.isFinite(Number(rawLng)) && Number(rawLng) >= -180 && Number(rawLng) <= 180 ? Number(rawLng) : null;

  const { data: order, error: orderError } = await svc
    .from("orders")
    .select("id, order_id, status, courier_name, courier_provider")
    .eq("courier_tracking", awb)
    .maybeSingle();

  if (orderError) {
    console.error("[tracking-webhook] order lookup failed", orderError.message);
    return json({ ok: false, error: "order lookup failed" }, 500);
  }

  if (order) {
    const actualProvider = String(order.courier_provider || "").toLowerCase();
    if (actualProvider && actualProvider !== provider) {
      return json({ ok: false, error: "provider does not match this shipment" }, 409);
    }

    const { error: eventError } = await svc.from("order_tracking_events").insert({
      order_id: order.order_id,
      awb,
      courier: order.courier_name || clean(payload?.courier_name, 120) || provider,
      status: label,
      location,
      description,
      event_time: eventTime,
      latitude,
      longitude,
      source: provider + "-webhook",
    });
    if (eventError) {
      console.error("[tracking-webhook] event insert failed", eventError.message);
      return json({ ok: false, error: "tracking event could not be saved" }, 500);
    }

    const current = String(order.status || "").toLowerCase();
    if (mapped.status && current !== "cancelled" && mapped.rank > statusRank(current)) {
      const patch: Record<string, unknown> = {
        status: mapped.status,
        updated_at: new Date().toISOString(),
      };
      if (mapped.status === "delivered") patch.delivered_at = new Date().toISOString();
      const { error: updateError } = await svc.from("orders").update(patch).eq("id", order.id);
      if (updateError) {
        console.error("[tracking-webhook] order status update failed", updateError.message);
        return json({ ok: false, error: "tracking event saved but order status update failed" }, 500);
      }
    }
    return json({ ok: true, order_id: order.order_id, provider, courier_status: label, mapped_status: mapped.status });
  }

  // If this is a return parcel, update only the return receipt timestamp.
  const { data: ret, error: returnError } = await svc
    .from("returns")
    .select("id, order_id, return_courier_name, return_received_date")
    .eq("return_awb", awb)
    .maybeSingle();
  if (returnError) return json({ ok: false, error: "return lookup failed" }, 500);
  if (!ret) return json({ ok: true, note: "no order or return matched this AWB" });

  const { error: returnEventError } = await svc.from("order_tracking_events").insert({
    order_id: ret.order_id,
    awb,
    courier: ret.return_courier_name || clean(payload?.courier_name, 120) || provider,
    status: "Return: " + label,
    location,
    description,
    event_time: eventTime,
    latitude,
    longitude,
    source: provider + "-return-webhook",
  });
  if (returnEventError) return json({ ok: false, error: "return tracking event could not be saved" }, 500);
  if (mapped.status === "delivered" && !ret.return_received_date) {
    const { error } = await svc.from("returns").update({ return_received_date: new Date().toISOString() }).eq("id", ret.id);
    if (error) return json({ ok: false, error: "return receipt update failed" }, 500);
  }
  return json({ ok: true, return_order_id: ret.order_id, provider, courier_status: label });
});
