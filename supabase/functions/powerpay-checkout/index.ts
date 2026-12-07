import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization,content-type,apikey,x-client-info,x-client-version,x-client-platform,x-client-runtime",
  "Access-Control-Allow-Methods": "POST,GET,OPTIONS"
};
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { ...cors, "Content-Type": "application/json" }
});
const env = (name: string) => {
  const value = Deno.env.get(name);
  if (!value) throw new Error(name + " is not configured in Supabase Edge Function Secrets");
  return value;
};
const baseUrl = "https://rnpbglinkpsikeszcjcl.supabase.co/functions/v1/powerpay-checkout";
const returnUrl = (draftId: string) =>
  baseUrl + "?action=return&draft_id=" + encodeURIComponent(draftId);
const callbackPage = "https://www.medifinderindia.com/payment-return.html";

function unwrap(value: any) {
  return value?.data && typeof value.data === "object" ? value.data : value;
}
function money(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) ? Number(n.toFixed(2)) : NaN;
}
async function powerPayStatus(orderId: string) {
  const apiKey = env("POWERPAY_API_KEY");
  const secret = env("POWERPAY_SECRET_KEY");
  const endpoint = "https://paypower.in/doc/api.php?action=get_checkout_order_status&order_id=" + encodeURIComponent(orderId);
  const response = await fetch(endpoint, {
    method: "GET",
    headers: { "X-API-Key": apiKey, "X-Secret-Key": secret, "Accept": "application/json" },
    signal: AbortSignal.timeout(15000)
  });
  const raw = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error("PayPower status API failed (HTTP " + response.status + ")");
  const data = unwrap(raw);
  return { raw, data, status: String(data?.status ?? data?.payment_status ?? raw?.status ?? "").toUpperCase() };
}

async function finalizeVerified(admin: any, draft: any, data: any) {
  const returnedOrderId = String(data?.order_id ?? "");
  const paidAmount = money(data?.amount);
  const baseAmount = money(data?.base_amount);
  const expected = money(draft.amount);
  const meta = draft.checkout_payload?.powerpay || {};
  const expectedPaid = money(meta.provider_amount);
  const utr = String(data?.utr_reference ?? data?.utr ?? data?.bank_utr ?? "").trim();
  const merchantPhone = String(data?.merchant_phone ?? "").replace(/\D/g, "").slice(-10);
  const configuredPhone = env("POWERPAY_MERCHANT_PHONE").replace(/\D/g, "").slice(-10);

  if (returnedOrderId && returnedOrderId !== String(draft.gateway_order_id)) return { status: "pending" };
  if (!Number.isFinite(paidAmount) || !Number.isFinite(baseAmount) ||
      Math.abs(baseAmount - expected) >= 0.01 ||
      !Number.isFinite(expectedPaid) || Math.abs(paidAmount - expectedPaid) >= 0.01 ||
      paidAmount < baseAmount || paidAmount - baseAmount >= 1 ||
      (merchantPhone && merchantPhone !== configuredPhone) ||
      !/^\d{10,16}$/.test(utr)) return { status: "pending" };

  const { error: updateError } = await admin.from("gateway_payment_drafts")
    .update({ status: "verified", utr, verified_at: new Date().toISOString(), gateway_amount: expected })
    .eq("id", draft.id).eq("status", "gateway_opened");
  if (updateError) throw new Error("Verified PayPower payment could not be recorded");

  const { data: finalized, error: finalError } = await admin.rpc("finalize_gateway_draft", { p_draft_id: draft.id });
  if (finalError) return {
    status: "verified", order_id: draft.order_id,
    notice: "Payment verified; order finalization will retry."
  };
  return { status: "finalized", order_id: draft.order_id, amount: expected, provider_amount: paidAmount, utr, finalization: finalized };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const url = new URL(req.url);
  const action = url.searchParams.get("action") || "";
  try {
    if (req.method === "GET" && action === "return") {
      const draftId = url.searchParams.get("draft_id") || "";
      if (!/^MFD-[0-9a-f-]{20,}$/i.test(draftId)) {
        return Response.redirect(callbackPage + "?status=invalid", 303);
      }
      return Response.redirect(callbackPage + "?draft_id=" + encodeURIComponent(draftId), 303);
    }

    const supabaseUrl = env("SUPABASE_URL");
    const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
    const admin = createClient(supabaseUrl, serviceKey);

    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    const authorization = req.headers.get("Authorization") || "";
    const userClient = createClient(supabaseUrl, env("SUPABASE_ANON_KEY"), {
      global: { headers: { Authorization: authorization } }
    });
    const { data: { user }, error: authError } = await userClient.auth.getUser();
    if (authError || !user) return json({ error: "Authentication required" }, 401);
    const body = await req.json().catch(() => ({}));

    if (action === "draft") {
      const amount = money(body.amount);
      const orderId = String(body.order_id || "").trim();
      const mobile = String(body.mobile || "").replace(/\D/g, "").slice(-10);
      const payload = body.checkout_payload;
      if (!/^ORD-[A-Z0-9-]{8,}$/i.test(orderId) || !Number.isFinite(amount) || amount < 1 || amount > 100000 || !/^\d{10}$/.test(mobile)) {
        return json({ error: "Invalid checkout amount, order ID, or customer mobile" }, 400);
      }
      if (!payload || payload.payment_method !== "ONLINE" || !Array.isArray(payload.items) ||
          payload.items.length < 1 || payload.items.length > 40 || !payload.customer || !payload.fees) {
        return json({ error: "Invalid checkout payload" }, 400);
      }
      const customerName = String(payload.customer.name || "").trim();
      const customerPhone = String(payload.customer.phone || "").replace(/\D/g, "").slice(-10);
      const customerAddress = String(payload.customer.address || "").trim();
      if (!customerName || customerPhone !== mobile || customerAddress.length < 8) {
        return json({ error: "Customer details are incomplete" }, 400);
      }
      if (payload.items.some((item: any) => !item || !String(item.id || "").trim() ||
          !Number.isInteger(Number(item.qty)) || Number(item.qty) < 1)) {
        return json({ error: "Invalid cart item list" }, 400);
      }
      if (payload.patient && typeof payload.patient === "object" && String(payload.patient.id || "").trim()) {
        const patientId = String(payload.patient.id).trim();
        const { data: patient, error: patientError } = await userClient.from("patients")
          .select("id,name").eq("id", patientId).eq("user_id", user.id).maybeSingle();
        if (patientError || !patient) return json({ error: "Selected patient does not belong to this account." }, 403);
        payload.patient = { id: String(patient.id), name: String(patient.name || "") };
      } else payload.patient = null;

      const draftId = "MFD-" + crypto.randomUUID();
      payload.gateway_provider = "powerpay";
      const { data: draft, error } = await admin.from("gateway_payment_drafts").insert({
        id: draftId, user_id: user.id, order_id: orderId, amount, mobile,
        status: "created", expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
        checkout_payload: payload
      }).select("id,order_id,amount,expires_at").single();
      if (error || !draft) {
        console.error("PayPower draft insert failed", error?.message || "no row");
        return json({ error: "Could not initialize secure payment draft" }, 500);
      }
      return json({ draft_id: draft.id, order_id: draft.order_id, amount: draft.amount, expires_at: draft.expires_at, status: "created" });
    }

    if (action === "create") {
      const draftId = String(body.draft_id || "");
      if (!draftId) return json({ error: "draft_id required" }, 400);
      const { data: draft, error } = await admin.from("gateway_payment_drafts").select("*")
        .eq("id", draftId).eq("user_id", user.id).single();
      if (error || !draft) return json({ error: "Payment draft not found" }, 404);
      if (new Date(draft.expires_at).getTime() < Date.now()) return json({ error: "Payment draft expired" }, 409);
      if (draft.status === "gateway_opened" && draft.payment_url && draft.gateway_order_id) {
        return json({ payment_url: draft.payment_url, gateway_order_id: draft.gateway_order_id,
          order_id: draft.order_id, amount: draft.amount,
          provider_amount: money(draft.checkout_payload?.powerpay?.provider_amount), reused: true });
      }
      if (draft.status !== "created") return json({ error: "Draft is not ready for checkout; do not create another payment" }, 409);

      const apiKey = env("POWERPAY_API_KEY");
      const secret = env("POWERPAY_SECRET_KEY");
      const merchantPhone = env("POWERPAY_MERCHANT_PHONE").replace(/\D/g, "").slice(-10);
      if (!/^\d{10}$/.test(merchantPhone)) throw new Error("POWERPAY_MERCHANT_PHONE must be a 10-digit registered merchant phone");
      const { data: claimed, error: claimError } = await admin.from("gateway_payment_drafts")
        .update({ status: "gateway_opened", checkout_started_at: new Date().toISOString() })
        .eq("id", draftId).eq("user_id", user.id).eq("status", "created").select("*").single();
      if (claimError || !claimed) return json({ error: "Checkout already started. Check payment status before retrying." }, 409);

      const customer = claimed.checkout_payload.customer || {};
      const requestPayload = {
        merchant_phone: merchantPhone,
        amount: money(claimed.amount),
        customer_name: String(customer.name || "MediFinder India Customer").slice(0, 100),
        customer_phone: String(customer.phone || claimed.mobile || "").replace(/\D/g, "").slice(-10),
        product_name: "MediFinder India Order " + claimed.order_id,
        callback_url: returnUrl(draftId),
        redirect_url: returnUrl(draftId)
      };
      const response = await fetch("https://paypower.in/doc/api.php?action=create_checkout_order", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-API-Key": apiKey, "X-Secret-Key": secret, "Accept": "application/json" },
        body: JSON.stringify(requestPayload),
        signal: AbortSignal.timeout(20000)
      }).catch(() => null);
      if (!response) return json({ status: "processing", notice: "PayPower request timed out. Do not pay again; check this payment status." }, 202);
      const responseText = await response.text();
      let raw: any = {};
      try { raw = JSON.parse(responseText); } catch {}
      const data = unwrap(raw);
      const gatewayId = String(data?.order_id || "");
      const checkoutUrl = String(data?.checkout_url || "");
      let parsedUrl: URL | null = null;
      try { parsedUrl = new URL(checkoutUrl); } catch {}
      const baseAmount = money(data?.base_amount ?? claimed.amount);
      const providerAmount = money(data?.amount);
      const status = String(data?.status || raw?.status || "").toUpperCase();
      const providerError = String(data?.error || data?.message || raw?.error || raw?.message || "").replace(/[\\r\\n\\t]+/g, " ").slice(0, 180);
      if (!response.ok) {
        console.warn("PayPower API HTTP error", { http_status: response.status, content_type: response.headers.get("content-type"), provider_error: providerError || null });
        if (response.status >= 400 && response.status < 500) {
          await admin.from("gateway_payment_drafts").update({ status: "failed" })
            .eq("id", draftId).eq("user_id", user.id).eq("status", "gateway_opened");
        }
        return json({
          error: response.status === 404
            ? "PayPower API endpoint returned HTTP 404. PayPower support must confirm the live API URL and enable API access for this merchant."
            : "PayPower API returned HTTP " + response.status + (providerError ? ": " + providerError : "."),
          provider_http_status: response.status,
          status: "failed"
        }, 502);
      }
      if (!["SUCCESS", "CREATED", "PENDING"].includes(status) || !gatewayId ||
          !parsedUrl || parsedUrl.protocol !== "https:" || parsedUrl.hostname !== "paypower.in" ||
          !Number.isFinite(baseAmount) || Math.abs(baseAmount - money(claimed.amount)) >= 0.01 ||
          !Number.isFinite(providerAmount) || providerAmount < baseAmount || providerAmount - baseAmount >= 1) {
        console.warn("PayPower checkout response rejected", {
          http_status: response.status, status, success: data?.success === true,
          response_keys: Object.keys(data || {}).slice(0, 20), order_id_present: !!gatewayId,
          checkout_host: parsedUrl?.hostname || null, provider_error: providerError || null
        });
        return json({ error: "PayPower returned an incomplete checkout response. Do not pay this draft; contact PayPower support." }, 502);
      }
      // The provider requires callback_url on the returned hosted checkout URL.
      parsedUrl.searchParams.set("callback_url", returnUrl(draftId));
      const finalCheckoutUrl = parsedUrl.toString();
      const nextPayload = {
        ...(claimed.checkout_payload || {}),
        gateway_provider: "powerpay",
        powerpay: { provider_amount: providerAmount, base_amount: baseAmount, merchant_phone: merchantPhone }
      };
      const { data: saved, error: saveError } = await admin.from("gateway_payment_drafts")
        .update({ gateway_order_id: gatewayId, gateway_amount: baseAmount, payment_url: finalCheckoutUrl, checkout_payload: nextPayload })
        .eq("id", draftId).eq("user_id", user.id).eq("status", "gateway_opened").select("id").maybeSingle();
      if (saveError || !saved) return json({ error: "PayPower session may exist but could not be saved. Do not pay again; contact support." }, 202);
      return json({ payment_url: finalCheckoutUrl, gateway_order_id: gatewayId, order_id: claimed.order_id,
        amount: baseAmount, provider_amount: providerAmount, status: "gateway_opened" });
    }

    if (action === "status") {
      const draftId = String(body.draft_id || "");
      if (!draftId) return json({ error: "draft_id required" }, 400);
      const { data: draft, error } = await admin.from("gateway_payment_drafts")
        .select("id,user_id,order_id,status,amount,gateway_amount,gateway_order_id,utr,expires_at,checkout_payload")
        .eq("id", draftId).eq("user_id", user.id).single();
      if (error || !draft) return json({ error: "Payment draft not found" }, 404);
      if (draft.status === "finalized") return json({ status: "finalized", order_id: draft.order_id, amount: draft.amount });
      if (draft.status === "verified") {
        const { data: finalized, error: finalError } = await admin.rpc("finalize_gateway_draft", { p_draft_id: draft.id });
        if (finalError) return json({ status: "verified", order_id: draft.order_id, notice: "Payment verified; order confirmation is retrying." }, 202);
        return json({ status: "finalized", order_id: draft.order_id, finalization: finalized });
      }
      if (draft.status === "created") return json({ status: "pending", notice: "Checkout is still being created. Do not pay again." }, 202);
      if (draft.status === "failed") return json({ status: "failed" });
      if (draft.status !== "gateway_opened" || !draft.gateway_order_id) return json({ status: draft.status || "pending" }, 202);
      const checked = await powerPayStatus(String(draft.gateway_order_id));
      if (["FAILED", "EXPIRED", "CANCELLED", "CANCELED"].includes(checked.status)) {
        await admin.from("gateway_payment_drafts").update({ status: "failed" }).eq("id", draft.id).eq("status", "gateway_opened");
        return json({ status: "failed", notice: "PayPower confirmed this payment failed or expired." });
      }
      if (checked.status !== "SUCCESS") return json({ status: "pending", notice: "Waiting for PayPower bank verification." }, 202);
      const result = await finalizeVerified(admin, draft, checked.data);
      return json(result, result.status === "verified" ? 202 : 200);
    }
    return json({ error: "Unknown action" }, 400);
  } catch (error) {
    console.error("PayPower checkout error", error instanceof Error ? error.message : "unknown");
    return json({ error: error instanceof Error ? error.message : "Request failed" }, 400);
  }
});
