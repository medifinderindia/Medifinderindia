import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization,content-type,apikey,x-client-info,x-client-version,x-client-platform,x-client-runtime,x-famgateway-signature,x-famgateway-event",
  "Access-Control-Allow-Methods": "POST,GET,OPTIONS"
};

const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), { status, headers: { ...cors, "Content-Type": "application/json" } });

const env = (n: string) => {
  const v = Deno.env.get(n);
  if (!v) throw new Error(n + " is not configured in Supabase Edge Function Secrets");
  return v;
};

const baseUrl = "https://rnpbglinkpsikeszcjcl.supabase.co/functions/v1/doctor-booking-payment";
const callbackUrl = (draftId: string) => baseUrl + "?action=return&draft_id=" + encodeURIComponent(draftId);

async function verifyFamGateway(orderId: string, expectedAmount: number) {
  const publicUrl = "https://famgateway.in/api/checkout-status.php?order_id=" + encodeURIComponent(orderId);
  const publicRes = await fetch(publicUrl, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10000) });
  const publicBody: any = await publicRes.json().catch(() => ({}));
  if (!publicRes.ok) throw new Error("FamGateway checkout status check failed (HTTP " + publicRes.status + ")");
  const publicStatus = String(publicBody?.payment_status ?? publicBody?.status ?? "").toLowerCase();
  if (["expired", "failed", "cancelled", "canceled"].includes(publicStatus)) return { status: publicStatus };
  if (publicStatus !== "success") return { status: "pending" };

  const verifyUrl = "https://famgateway.in/api/verify-order.php?order_id=" + encodeURIComponent(orderId);
  const verifyRes = await fetch(verifyUrl, {
    headers: { "X-Api-Key": env("FAMGATEWAY_API_KEY"), Accept: "application/json" },
    signal: AbortSignal.timeout(15000)
  });
  const verifyBody: any = await verifyRes.json().catch(() => ({}));
  if (!verifyRes.ok) throw new Error("FamGateway authoritative verification failed (HTTP " + verifyRes.status + ")");
  const data = verifyBody?.data && typeof verifyBody.data === "object" ? verifyBody.data : verifyBody;
  const status = String(data?.payment_status ?? data?.status ?? verifyBody?.payment_status ?? verifyBody?.status ?? "").toLowerCase();
  const returnedId = String(data?.order_id ?? verifyBody?.order_id ?? "");
  const amount = Number(data?.amount ?? data?.payable_amount ?? verifyBody?.amount);
  const utr = String(data?.utr ?? data?.bank_utr ?? data?.bank_utr_id ?? verifyBody?.utr ?? "").trim();

  if (returnedId && returnedId !== orderId) return { status: "pending" };
  if (["expired", "failed", "cancelled", "canceled"].includes(status)) return { status };
  if (status !== "success" || !Number.isFinite(amount) || Math.abs(amount - expectedAmount) >= 0.01 || !/^\d{10,16}$/.test(utr)) {
    return { status: "pending" };
  }
  return { status: "verified", amount, utr };
}

async function validWebhook(raw: string, signature: string, key: string) {
  if (!signature) return false;
  const cryptoKey = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(raw)));
  const expected = Array.from(digest).map((b) => b.toString(16).padStart(2, "0")).join("");
  if (signature.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < signature.length; i++) diff |= signature.toLowerCase().charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

async function reconcile(admin: any, draft: any) {
  const checked = await verifyFamGateway(String(draft.gateway_order_id), Number(draft.gateway_amount ?? draft.amount));
  if (["expired", "failed", "cancelled", "canceled"].includes(checked.status)) {
    await admin.from("doctor_booking_drafts")
      .update({ status: "failed", updated_at: new Date().toISOString() })
      .eq("id", draft.id)
      .eq("status", "gateway_opened");
    return { status: "failed", notice: "Payment session expired or failed." };
  }
  if (checked.status !== "verified") return { status: "pending" };

  const { error: saveErr } = await admin.from("doctor_booking_drafts")
    .update({ status: "verified", utr: checked.utr, verified_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("id", draft.id)
    .eq("status", "gateway_opened");
  if (saveErr) throw new Error("Verified FamGateway payment could not be recorded");

  const { data: finalized, error: finalErr } = await admin.rpc("finalize_doctor_booking_draft", { p_draft_id: draft.id });
  if (finalErr) {
    return { status: "verified", notice: finalErr.message || "Payment verified; booking confirmation will retry." };
  }
  return { status: "booked", booking: finalized, utr: checked.utr };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const url = new URL(req.url);
  const action = url.searchParams.get("action") || "";

  try {
    if (req.method === "GET" && action === "return") {
      const draftId = url.searchParams.get("draft_id") || "";
      if (!/^MFDC-[0-9a-f-]{20,}$/i.test(draftId)) {
        return Response.redirect("https://www.medifinderindia.com/payment-return.html?status=invalid", 303);
      }
      return Response.redirect("https://www.medifinderindia.com/payment-return.html?doctor_draft_id=" + encodeURIComponent(draftId), 303);
    }

    const supabaseUrl = env("SUPABASE_URL");
    const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
    const admin = createClient(supabaseUrl, serviceKey);

    if (req.method === "POST" && action === "webhook") {
      const raw = await req.text();
      const key = env("FAMGATEWAY_API_KEY");
      const signature = req.headers.get("X-FamGateway-Signature") || "";
      if (!(await validWebhook(raw, signature, key))) return json({ error: "Invalid FamGateway webhook signature" }, 401);

      let event: any = {};
      try { event = JSON.parse(raw); } catch { return json({ error: "Invalid JSON" }, 400); }
      const eventName = String(event?.event || req.headers.get("X-FamGateway-Event") || "").toLowerCase();
      const eventStatus = String(event?.status || "").toLowerCase();
      if (eventName !== "payment.success" && eventStatus !== "success") return json({ status: "ignored" });

      const gatewayId = String(event?.order_id || "").trim();
      if (!gatewayId) return json({ error: "order_id required" }, 400);
      if (/^TEST[-_]/i.test(gatewayId)) return json({ status: "test_received", test: true });

      const { data: draft, error } = await admin.from("doctor_booking_drafts")
        .select("*")
        .eq("gateway_order_id", gatewayId)
        .maybeSingle();
      if (error) return json({ error: "Could not look up doctor booking draft" }, 500);
      if (!draft) return json({ error: "Doctor booking draft not found" }, 404);
      if (draft.status === "finalized") return json({ status: "already_finalized", booking_id: draft.booking_id });
      if (draft.status !== "gateway_opened" && draft.status !== "verified") return json({ status: draft.status });

      const amount = Number(event?.payable_amount ?? event?.amount);
      const utr = String(event?.utr || "").trim();
      const expected = Number(draft.gateway_amount ?? draft.amount);
      if (!Number.isFinite(amount) || Math.abs(amount - expected) >= 0.01 || !/^\d{10,16}$/.test(utr)) {
        return json({ error: "Webhook payment details did not match booking amount or UTR" }, 422);
      }

      const { error: saveErr } = await admin.from("doctor_booking_drafts")
        .update({ status: "verified", utr, verified_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq("id", draft.id)
        .in("status", ["gateway_opened", "verified"]);
      if (saveErr) return json({ error: "Could not save verified webhook payment" }, 500);

      const { data: finalized, error: finalErr } = await admin.rpc("finalize_doctor_booking_draft", { p_draft_id: draft.id });
      if (finalErr) return json({ error: "Payment verified; booking finalization will retry" }, 500);
      return json({ status: "booked", booking: finalized, utr });
    }

    if (req.method !== "POST") return json({ error: "POST only" }, 405);

    const auth = req.headers.get("Authorization") || "";
    const userClient = createClient(supabaseUrl, env("SUPABASE_ANON_KEY"), { global: { headers: { Authorization: auth } } });
    const { data: { user }, error: authError } = await userClient.auth.getUser();
    if (authError || !user) return json({ error: "Please log in before booking." }, 401);

    const body: any = await req.json().catch(() => ({}));

    if (action === "draft") {
      const scheduleId = String(body.schedule_id || "").trim();
      const appointmentDate = String(body.appointment_date || "").trim();
      const slotTime = String(body.slot_time || "").trim();
      const patientName = String(body.patient_name || "").trim();
      const patientAge = body.patient_age !== undefined && body.patient_age !== null && String(body.patient_age).trim() !== ""
        ? Number(body.patient_age) : null;
      const patientGender = body.patient_gender ? String(body.patient_gender).trim() : null;
      const patientPhone = String(body.patient_phone || "").replace(/\D/g, "").slice(-10);
      const symptoms = String(body.symptoms || "").trim().slice(0, 600);
      const prescriptionUrl = body.prescription_url ? String(body.prescription_url).trim() : null;

      if (!scheduleId || !/^\d{4}-\d{2}-\d{2}$/.test(appointmentDate) || !slotTime) {
        return json({ error: "Select a valid schedule, date, and token time slot." }, 400);
      }
      if (!patientName || !/^[6-9][0-9]{9}$/.test(patientPhone)) {
        return json({ error: "Enter patient name and a valid 10-digit mobile number." }, 400);
      }
      if (patientAge !== null && (!Number.isInteger(patientAge) || patientAge < 0 || patientAge > 120)) {
        return json({ error: "Enter a valid patient age." }, 400);
      }
      if (patientGender && !["Male", "Female", "Other"].includes(patientGender)) {
        return json({ error: "Invalid gender." }, 400);
      }

      const { data: schedule, error: schedErr } = await admin.from("doctor_schedules")
        .select("id,consultation_fee,platform_fee,allow_online_pay,is_active")
        .eq("id", scheduleId)
        .eq("is_active", true)
        .maybeSingle();
      if (schedErr || !schedule) return json({ error: "Selected doctor schedule is unavailable." }, 404);
      if (!schedule.allow_online_pay) return json({ error: "Online payment is not enabled for this chamber." }, 400);

      const { data: slotCheck, error: slotErr } = await admin.rpc("get_doctor_schedule_slots", {
        p_schedule_id: scheduleId,
        p_date: appointmentDate
      });
      if (slotErr || !slotCheck?.available) {
        return json({ error: slotCheck?.reason || "No slots available on the selected date." }, 409);
      }
      const matched = (slotCheck.slots || []).find((s: any) => s.slot_time === slotTime);
      if (!matched || !matched.available) {
        return json({ error: "This token/time slot is no longer available. Please choose another slot." }, 409);
      }

      const grossAmount = Number((Number(schedule.consultation_fee || 0) + Number(schedule.platform_fee || 0)).toFixed(2));
      if (!(grossAmount > 0)) {
        return json({ error: "Free appointments can be booked directly with Pay at Chamber." }, 400);
      }

      let coinsToSpend = Math.max(0, Math.floor(Number(body.coins_to_spend || 0)));
      const maxCoins = Math.max(0, Math.floor(grossAmount - 1));
      if (coinsToSpend > 0) {
        if (coinsToSpend > maxCoins) {
          return json({ error: "Tablet Coin discount exceeds the maximum allowed for online payment." }, 400);
        }
        const { data: prof, error: profErr } = await admin.from("profiles")
          .select("coins")
          .eq("id", user.id)
          .maybeSingle();
        if (profErr || !prof || Number(prof.coins || 0) < coinsToSpend) {
          return json({ error: "Insufficient Tablet Coin balance. Refresh and try again." }, 409);
        }
      }

      const totalAmount = Number((grossAmount - coinsToSpend).toFixed(2));
      const draftId = "MFDC-" + crypto.randomUUID();
      const payload = {
        patient_name: patientName,
        patient_age: patientAge,
        patient_gender: patientGender,
        patient_phone: patientPhone,
        symptoms,
        prescription_url: prescriptionUrl,
        coins_to_spend: coinsToSpend
      };

      const { data: inserted, error: insErr } = await admin.from("doctor_booking_drafts").insert({
        id: draftId,
        user_id: user.id,
        schedule_id: scheduleId,
        appointment_date: appointmentDate,
        slot_time: slotTime,
        amount: totalAmount,
        booking_payload: payload,
        status: "draft"
      }).select("id,amount").single();

      if (insErr || !inserted) return json({ error: "Could not initialize doctor booking payment draft." }, 500);
      return json({ draft_id: inserted.id, amount: inserted.amount, token_number: matched.token_number, status: "draft" });
    }

    if (action === "create") {
      const draftId = String(body.draft_id || "").trim();
      if (!draftId) return json({ error: "draft_id required" }, 400);

      const { data: draft, error } = await admin.from("doctor_booking_drafts")
        .select("*")
        .eq("id", draftId)
        .eq("user_id", user.id)
        .maybeSingle();
      if (error || !draft) return json({ error: "Booking draft not found" }, 404);
      if (draft.status === "gateway_opened" && draft.payment_url) {
        return json({ draft_id: draft.id, payment_url: draft.payment_url, amount: draft.gateway_amount ?? draft.amount, status: "gateway_opened" });
      }
      if (draft.status !== "draft") return json({ error: "Draft is not ready for payment." }, 409);

      const payload = draft.booking_payload || {};
      const phone = String(payload.patient_phone || "").replace(/\D/g, "").slice(-10);
      const amount = Number(Number(draft.amount).toFixed(2));

      const gwPayload = {
        amount,
        customer_name: String(payload.patient_name || "MediFinder Patient").slice(0, 120),
        customer_phone: phone,
        customer_email: String(user.email || "").slice(0, 180),
        redirect_url: callbackUrl(draftId),
        webhook_url: baseUrl + "?action=webhook"
      };

      const res = await fetch("https://famgateway.in/api/create-order", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Api-Key": env("FAMGATEWAY_API_KEY"), Accept: "application/json" },
        body: JSON.stringify(gwPayload),
        signal: AbortSignal.timeout(15000)
      }).catch(() => null);
      if (!res) return json({ error: "FamGateway request timed out. Check booking payment status before retrying." }, 202);

      const raw = await res.text();
      let result: any = {};
      try { result = JSON.parse(raw); } catch {}
      const d = result?.data && typeof result.data === "object" ? result.data : result;
      const gatewayId = String(d?.order_id || "");
      const paid = Number(d?.payable_amount ?? d?.amount);
      let checkout: URL | null = null;
      try { checkout = new URL(String(d?.checkout_url || d?.payment_url || "")); } catch {}

      if (!res.ok || String(result?.status || "").toLowerCase() !== "success" || !gatewayId || !Number.isFinite(paid) || Math.abs(paid - amount) >= 0.01 || !checkout || checkout.protocol !== "https:" || checkout.hostname !== "famgateway.in" || checkout.pathname !== "/pay.php") {
        await admin.from("doctor_booking_drafts").update({ status: "failed", updated_at: new Date().toISOString() }).eq("id", draftId);
        return json({ error: "FamGateway did not return a valid checkout link. No booking was created." }, 502);
      }

      const { error: saveErr } = await admin.from("doctor_booking_drafts").update({
        status: "gateway_opened",
        gateway_order_id: gatewayId,
        gateway_amount: Number(paid.toFixed(2)),
        payment_url: checkout.toString(),
        updated_at: new Date().toISOString()
      }).eq("id", draftId).eq("status", "draft");
      if (saveErr) throw saveErr;

      return json({ draft_id: draftId, payment_url: checkout.toString(), amount: paid, status: "gateway_opened" });
    }

    if (action === "status") {
      const draftId = String(body.draft_id || "").trim();
      if (!draftId) return json({ error: "draft_id required" }, 400);

      const { data: draft, error } = await admin.from("doctor_booking_drafts")
        .select("*")
        .eq("id", draftId)
        .eq("user_id", user.id)
        .maybeSingle();
      if (error || !draft) return json({ error: "Doctor booking payment not found" }, 404);

      if (draft.status === "finalized" && draft.booking_id) {
        const { data: bk } = await admin.from("doctor_bookings").select("*").eq("id", draft.booking_id).maybeSingle();
        return json({ status: "booked", booking: bk });
      }
      if (draft.status === "verified") {
        const { data: finalized, error: finalErr } = await admin.rpc("finalize_doctor_booking_draft", { p_draft_id: draft.id });
        if (finalErr) return json({ status: "verified", notice: finalErr.message || "Finalizing appointment..." }, 202);
        return json({ status: "booked", booking: finalized });
      }
      if (draft.status === "failed") return json({ status: "failed" });
      if (draft.status !== "gateway_opened" || !draft.gateway_order_id) return json({ status: "pending" }, 202);

      const result = await reconcile(admin, draft);
      return json(result, result.status === "pending" || result.status === "verified" ? 202 : 200);
    }

    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error("doctor-booking-payment", e);
    return json({ error: e instanceof Error ? e.message : "Doctor booking service error" }, 500);
  }
});
