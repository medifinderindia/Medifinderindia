import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization,content-type,apikey,x-client-info,x-client-version,x-client-platform,x-client-runtime,x-famgateway-signature,x-famgateway-event",
  "Access-Control-Allow-Methods": "POST,GET,OPTIONS"
};
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { ...cors, "Content-Type": "application/json" } });
const env = (name: string) => { const v = Deno.env.get(name); if (!v) throw new Error(name + " is not configured"); return v; };
const base = "https://rnpbglinkpsikeszcjcl.supabase.co/functions/v1/sponsored-banner-payment";
const site = "https://www.medifinderindia.com";
const INR_AMOUNT = 20;

async function verifyGateway(orderId: string, expectedAmount: number) {
  const statusRes = await fetch("https://famgateway.in/api/checkout-status.php?order_id=" + encodeURIComponent(orderId), { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10000) });
  const statusBody: any = await statusRes.json().catch(() => ({}));
  if (!statusRes.ok) throw new Error("FamGateway status check failed");
  const publicStatus = String(statusBody?.payment_status ?? statusBody?.status ?? "").toLowerCase();
  if (["expired","failed","cancelled","canceled"].includes(publicStatus)) return { state: "failed" };
  if (publicStatus !== "success") return { state: "pending" };

  const verifyRes = await fetch("https://famgateway.in/api/verify-order.php?order_id=" + encodeURIComponent(orderId), {
    headers: { "X-Api-Key": env("FAMGATEWAY_API_KEY"), Accept: "application/json" },
    signal: AbortSignal.timeout(15000)
  });
  const verifyBody: any = await verifyRes.json().catch(() => ({}));
  if (!verifyRes.ok) throw new Error("FamGateway authoritative verification failed");
  const data = verifyBody?.data && typeof verifyBody.data === "object" ? verifyBody.data : verifyBody;
  const state = String(data?.payment_status ?? data?.status ?? verifyBody?.payment_status ?? verifyBody?.status ?? "").toLowerCase();
  const returnedId = String(data?.order_id ?? verifyBody?.order_id ?? "");
  const amount = Number(data?.amount ?? data?.payable_amount ?? verifyBody?.amount);
  const utr = String(data?.utr ?? data?.bank_utr ?? data?.bank_utr_id ?? verifyBody?.utr ?? "").trim();
  if (returnedId && returnedId !== orderId) return { state: "pending" };
  if (state !== "success" || !Number.isFinite(amount) || Math.abs(amount - expectedAmount) >= 0.01 || !/^\d{10,16}$/.test(utr)) return { state: "pending" };
  return { state: "verified", amount, utr };
}

async function verifyWebhookSignature(raw: string, signature: string) {
  if (!signature) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env("FAMGATEWAY_API_KEY")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw)));
  const expected = Array.from(digest).map(b => b.toString(16).padStart(2, "0")).join("");
  if (signature.length !== expected.length) return false;
  let diff = 0; for (let i = 0; i < signature.length; i++) diff |= signature.toLowerCase().charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const url = new URL(req.url);
  const action = url.searchParams.get("action") || "";
  try {
    const supabaseUrl = env("SUPABASE_URL");
    const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
    const admin = createClient(supabaseUrl, serviceKey);

    if (req.method === "GET" && action === "return") {
      return Response.redirect(site + "/marchent.html#promotions", 303);
    }

    if (req.method === "POST" && action === "webhook") {
      const raw = await req.text();
      if (!await verifyWebhookSignature(raw, req.headers.get("X-FamGateway-Signature") || "")) return json({ error: "Invalid webhook signature" }, 401);
      let event: any; try { event = JSON.parse(raw); } catch { return json({ error: "Invalid JSON" }, 400); }
      const orderId = String(event?.order_id || "").trim();
      if (!orderId) return json({ error: "order_id required" }, 400);
      const { data: row } = await admin.from("sponsored_banner_ads").select("*").eq("gateway_order_id", orderId).maybeSingle();
      if (!row) return json({ status: "ignored" });
      const checked = await verifyGateway(orderId, INR_AMOUNT);
      if (checked.state !== "verified") return json({ status: checked.state });
      const now = new Date();
      const { error } = await admin.from("sponsored_banner_ads").update({
        status: "active", gateway_amount: checked.amount, verified_at: now.toISOString(),
        starts_at: now.toISOString(), expires_at: new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString()
      }).eq("id", row.id).in("status", ["gateway_opened","pending_payment"]);
      if (error) throw error;
      return json({ status: "active", id: row.id });
    }

    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    const authorization = req.headers.get("Authorization") || "";
    const userClient = createClient(supabaseUrl, env("SUPABASE_ANON_KEY"), { global: { headers: { Authorization: authorization } } });
    const { data: { user }, error: authError } = await userClient.auth.getUser();
    if (authError || !user) return json({ error: "Merchant login required" }, 401);
    const body: any = await req.json().catch(() => ({}));

    let { data: merchant, error: merchantError } = await admin.from("merchants").select("id,phone,merchant_name,shop_name").eq("auth_user_id", user.id).order("id", { ascending: true }).limit(1).maybeSingle();
    if ((merchantError || !merchant) && user.email) {
      const fallback = await admin.from("merchants").select("id,phone,merchant_name,shop_name").eq("email", user.email).order("id", { ascending: true }).limit(1).maybeSingle();
      if (!fallback.error && fallback.data) { merchant = fallback.data; merchantError = null; }
    }
    if (merchantError || !merchant) return json({ error: "Merchant account not found" }, 403);

    if (action === "create") {
      const productId = Number(body.product_id);
      const imageUrl = String(body.image_url || "").trim();
      if (!Number.isSafeInteger(productId) || productId <= 0) return json({ error: "Select a valid product" }, 400);
      const expectedPrefix = supabaseUrl + "/storage/v1/object/public/sponsored-banners/" + user.id + "/";
      if (!imageUrl.startsWith(expectedPrefix)) return json({ error: "Upload the banner image using this merchant account first" }, 400);
      const { data: product, error: productError } = await admin.from("medicines").select("id,merchant_id,product_name,name,status,admin_approved,stock_qty").eq("id", productId).eq("merchant_id", merchant.id).maybeSingle();
      if (productError || !product) return json({ error: "This product does not belong to your merchant account" }, 403);
      if (!["approved","active"].includes(String(product.status || "").toLowerCase()) || product.admin_approved !== true || Number(product.stock_qty || 0) <= 0) {
        return json({ error: "Only active, admin-approved and in-stock products can be sponsored" }, 409);
      }
      const { data: active } = await admin.from("sponsored_banner_ads").select("id").eq("product_id", productId).eq("status", "active").gt("expires_at", new Date().toISOString()).limit(1);
      if (active?.length) return json({ error: "This product already has an active sponsored banner" }, 409);
      const { data: pending } = await admin.from("sponsored_banner_ads").select("*").eq("merchant_id", merchant.id).eq("product_id", productId).in("status", ["pending_payment","gateway_opened"]).order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (pending) {
        if (pending.status === "pending_payment" && !pending.gateway_order_id) {
          const startedAt = Date.parse(pending.updated_at || pending.created_at || "");
          if (Number.isFinite(startedAt) && Date.now() - startedAt >= 6 * 60 * 1000) {
            await admin.from("sponsored_banner_ads").update({ status: "failed", updated_at: new Date().toISOString() }).eq("id", pending.id).eq("status", "pending_payment");
          } else {
            return json({ id: pending.id, status: "processing", reused: true, notice: "The previous FamGateway request is still being reconciled. Wait a few minutes before retrying." }, 202);
          }
        } else if (pending.status === "gateway_opened" && pending.gateway_order_id && pending.payment_url) {
          const checked = await verifyGateway(String(pending.gateway_order_id), INR_AMOUNT);
          if (checked.state === "verified") {
            const now = new Date();
            const { error: activateError } = await admin.from("sponsored_banner_ads").update({ status: "active", gateway_amount: checked.amount, verified_at: now.toISOString(), starts_at: now.toISOString(), expires_at: new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString() }).eq("id", pending.id).eq("status", "gateway_opened");
            if (activateError) throw activateError;
            return json({ id: pending.id, status: "active", reused: true });
          }
          if (checked.state !== "failed") return json({ id: pending.id, payment_url: pending.payment_url, amount: INR_AMOUNT, status: "gateway_opened", reused: true });
          await admin.from("sponsored_banner_ads").update({ status: "failed" }).eq("id", pending.id).eq("status", "gateway_opened");
        } else {
          return json({ id: pending.id, status: "processing", reused: true, notice: "A previous banner payment request is being reconciled. Do not pay again or create another payment." }, 202);
        }
      }

      const phone = String(merchant.phone || "").replace(/\D/g, "").slice(-10);
      if (!/^\d{10}$/.test(phone)) return json({ error: "Add a valid 10-digit merchant phone number before sponsoring a banner" }, 400);
      const title = String(product.name || product.product_name || "Sponsored product").slice(0, 120);
      const { data: row, error: insertError } = await admin.from("sponsored_banner_ads").insert({
        merchant_id: merchant.id, auth_user_id: user.id, product_id: productId, image_url: imageUrl,
        title, amount: INR_AMOUNT, status: "pending_payment"
      }).select("id").single();
      if (insertError || !row) throw new Error("Could not create sponsored banner payment record");

      const callback = base + "?action=return";
      const payload = {
        amount: INR_AMOUNT,
        customer_name: String(merchant.owner_name || merchant.merchant_name || merchant.shop_name || "MediFinder Merchant").slice(0, 120),
        customer_phone: phone,
        customer_email: String(user.email || "").slice(0, 180),
        redirect_url: callback,
        webhook_url: base + "?action=webhook"
      };
      const gatewayResponse = await fetch("https://famgateway.in/api/create-order", {
        method: "POST", headers: { "Content-Type": "application/json", "X-Api-Key": env("FAMGATEWAY_API_KEY"), Accept: "application/json" },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(15000)
      }).catch(() => null);
      if (!gatewayResponse) return json({ id: row.id, status: "processing", notice: "FamGateway timed out. The banner payment is being reconciled; check status before retrying." }, 202);
      const raw = await gatewayResponse.text();
      let result: any = {}; try { result = JSON.parse(raw); } catch {}
      const data = result?.data && typeof result.data === "object" ? result.data : result;
      const gatewayId = String(data?.order_id || data?.id || "");
      const amount = Number(data?.payable_amount ?? data?.amount);
      let checkout: URL | null = null;
      try { checkout = new URL(String(data?.checkout_url || data?.payment_url || data?.url || "")); } catch {}
      if (!gatewayResponse.ok || String(result?.status || "").toLowerCase() !== "success" || !gatewayId || !Number.isFinite(amount) || Math.abs(amount - INR_AMOUNT) >= 0.01 || !checkout || checkout.protocol !== "https:" || checkout.hostname !== "famgateway.in" || checkout.pathname !== "/pay.php") {
        await admin.from("sponsored_banner_ads").update({ status: "failed" }).eq("id", row.id);
        return json({ error: "FamGateway did not return a valid ₹20 checkout link. No banner was activated." }, 502);
      }
      const { error: saveError } = await admin.from("sponsored_banner_ads").update({
        status: "gateway_opened", gateway_order_id: gatewayId, gateway_amount: amount, payment_url: checkout.toString()
      }).eq("id", row.id).eq("status", "pending_payment");
      if (saveError) throw new Error("Gateway checkout could not be saved. Do not pay again; contact support.");
      return json({ id: row.id, payment_url: checkout.toString(), amount: INR_AMOUNT, status: "gateway_opened" });
    }

    if (action === "status") {
      const id = String(body.id || "");
      const { data: row, error } = await admin.from("sponsored_banner_ads").select("*").eq("id", id).eq("merchant_id", merchant.id).maybeSingle();
      if (error || !row) return json({ error: "Sponsored banner not found" }, 404);
      if (row.status === "active" && row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
        await admin.from("sponsored_banner_ads").update({ status: "expired" }).eq("id", id).eq("status", "active");
        return json({ status: "expired" });
      }
      if (row.status === "active") return json({ status: "active", expires_at: row.expires_at });
      if (row.status !== "gateway_opened" || !row.gateway_order_id) return json({ status: row.status });
      const checked = await verifyGateway(String(row.gateway_order_id), INR_AMOUNT);
      if (checked.state === "failed") {
        await admin.from("sponsored_banner_ads").update({ status: "failed" }).eq("id", id).eq("status", "gateway_opened");
        return json({ status: "failed" });
      }
      if (checked.state !== "verified") return json({ status: "pending" }, 202);
      const now = new Date();
      const { data: updated, error: updateError } = await admin.from("sponsored_banner_ads").update({
        status: "active", gateway_amount: checked.amount, verified_at: now.toISOString(),
        starts_at: now.toISOString(), expires_at: new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString()
      }).eq("id", id).eq("merchant_id", merchant.id).eq("status", "gateway_opened").select("id,expires_at").maybeSingle();
      if (updateError) throw updateError;
      return updated ? json({ status: "active", expires_at: updated.expires_at }) : json({ status: "pending" }, 202);
    }

    if (action === "list") {
      const now = new Date().toISOString();
      await admin.from("sponsored_banner_ads").update({ status: "expired" }).eq("merchant_id", merchant.id).eq("status", "active").lte("expires_at", now);
      const { data, error } = await admin.from("sponsored_banner_ads").select("id,product_id,image_url,title,amount,status,payment_url,expires_at,created_at,verified_at").eq("merchant_id", merchant.id).order("created_at", { ascending: false }).limit(30);
      if (error) throw error;
      return json({ items: data || [] });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Request failed" }, 400);
  }
});