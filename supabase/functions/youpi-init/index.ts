import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createYoupiAttempt } from "../_shared/youpi-adapter.ts";

const cors = { "Access-Control-Allow-Origin": "https://medifinderindia.com", "Access-Control-Allow-Headers": "authorization, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (Deno.env.get("YOUPI_PILOT_ENABLED") !== "true") return json({ error: "Payment pilot is disabled" }, 503);
  try {
    const authorization = req.headers.get("Authorization");
    if (!authorization?.startsWith("Bearer ")) return json({ error: "Authentication required" }, 401);
    const projectUrl = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const userResp = await fetch(projectUrl + "/auth/v1/user", { headers: { apikey: anonKey, Authorization: authorization } });
    if (!userResp.ok) return json({ error: "Invalid session" }, 401);
    const user = await userResp.json();
    const body = await req.json();
    const orderId = String(body?.orderId || "").trim();
    if (!orderId || orderId.length > 100) return json({ error: "Invalid order ID" }, 400);
    const orderResp = await fetch(projectUrl + "/rest/v1/orders?order_id=eq." + encodeURIComponent(orderId) + "&select=order_id,user_id,customer_id,total_amount,total,final_amount,payment_status,payment_mode", { headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey } });
    if (!orderResp.ok) return json({ error: "Could not retrieve order" }, 500);
    const orders = await orderResp.json();
    const order = orders?.[0];
    if (!order) return json({ error: "Order not found" }, 404);
    if (String(order.user_id || "") !== String(user.id) && String(order.customer_id || "") !== String(user.id)) return json({ error: "Order ownership mismatch" }, 403);
    if (order.payment_status === "Paid" || order.payment_status === "paid") return json({ error: "Order already paid" }, 409);
    const amount = Number(order.final_amount ?? order.total_amount ?? order.total);
    if (!Number.isFinite(amount) || amount <= 0) return json({ error: "Invalid order amount" }, 400);
    const result = await createYoupiAttempt({ orderId, amountPaise: Math.round(amount * 100), currency: "INR", idempotencyKey: orderId, returnUrl: "https://medifinderindia.com/payment-return.html" });
    const saveResp = await fetch(projectUrl + "/rest/v1/youpi_payment_attempts?on_conflict=idempotency_key", {
      method: "POST",
      headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ order_id: orderId, payment_id: result.paymentId, idempotency_key: orderId, amount_paise: Math.round(amount * 100), currency: "INR", status: "pending", checkout_url: result.checkoutUrl })
    });
    if (!saveResp.ok) { console.error("Attempt persistence failed", saveResp.status); return json({ error: "Payment attempt could not be saved; please retry" }, 503); }
    return json({ paymentId: result.paymentId, checkoutUrl: result.checkoutUrl, status: "pending" });
  } catch (e) {
    console.error("YouPI init error", e);
    return json({ error: "Payment initialization unavailable" }, 503);
  }
});