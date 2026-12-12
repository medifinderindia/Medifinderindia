import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-order-email-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const esc = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[c]!));

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const mailToken = Deno.env.get("RESEND_API_KEY");
  if (!supabaseUrl || !serviceKey) return json({ ok: false, error: "Supabase server configuration missing" }, 500);
  if (!mailToken) return json({ ok: false, error: "RESEND_API_KEY secret is missing" }, 500);

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const internalHeader = req.headers.get("x-order-email-secret") || "";
  let internalCall = false;
  let authUser: any = null;
  if (internalHeader) {
    const { data: secretRow, error: secretError } = await admin.from("internal_secrets")
      .select("value").eq("key", "order_email_cron").maybeSingle();
    const expected = String(secretRow?.value || "");
    if (secretError || !expected || internalHeader.length !== expected.length) {
      return json({ ok: false, error: "Invalid internal request" }, 401);
    }
    let mismatch = 0;
    for (let i = 0; i < expected.length; i++) mismatch |= expected.charCodeAt(i) ^ internalHeader.charCodeAt(i);
    if (mismatch !== 0) return json({ ok: false, error: "Invalid internal request" }, 401);
    internalCall = true;
  } else {
    const authHeader = req.headers.get("Authorization") || "";
    const accessToken = authHeader.replace(/^Bearer\s+/i, "");
    if (!accessToken) return json({ ok: false, error: "Sign-in required" }, 401);
    const { data: authData, error: authError } = await admin.auth.getUser(accessToken);
    if (authError || !authData.user) return json({ ok: false, error: "Invalid or expired session" }, 401);
    authUser = authData.user;
  }

  let input: { order_id?: string };
  try { input = await req.json(); } catch { return json({ ok: false, error: "Invalid JSON body" }, 400); }
  const orderId = String(input.order_id || "").trim();
  if (!orderId) return json({ ok: false, error: "order_id is required" }, 400);

  const { data: order, error: orderError } = await admin
    .from("orders")
    .select("*")
    .eq("order_id", orderId)
    .maybeSingle();

  if (orderError) return json({ ok: false, error: "Could not load order" }, 500);
  if (!order) return json({ ok: false, error: "Order not found" }, 404);

  const callerId = authUser?.id || null;
  const ownsOrder = internalCall || (order.customer_id === callerId || String(order.user_id || "") === callerId);
  if (!ownsOrder) return json({ ok: false, error: "You are not allowed to send this order email" }, 403);

  let recipient = String(order.customer_email || order.user_email || authUser?.email || "").trim();
  if (!recipient) {
    const ownerId = String(order.customer_id || order.user_id || "").trim();
    if (ownerId) {
      const { data: profile } = await admin.from("profiles").select("email").eq("id", ownerId).maybeSingle();
      recipient = String(profile?.email || "").trim();
    }
  }
  if (!recipient || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    if (internalCall) await admin.from("order_email_outbox").update({ status: "failed", last_error: "No valid customer email is saved for this order" }).eq("order_id", orderId);
    return json({ ok: false, error: "No valid customer email is saved for this order" }, 422);
  }

  let logRow: { id: string } | null = null;
  const { data: insertedLog, error: insertError } = await admin
    .from("order_email_logs")
    .insert({ order_id: orderId, email_type: "order_confirmation", recipient, status: "sending", error_message: null })
    .select("id")
    .maybeSingle();

  if (insertError?.code === "23505") {
    const { data: existing } = await admin.from("order_email_logs")
      .select("id,status,created_at").eq("order_id", orderId).eq("email_type", "order_confirmation").maybeSingle();
    if (existing?.status === "sent") {
      if (internalCall) await admin.from("order_email_outbox").update({ status: "sent", sent_at: new Date().toISOString(), last_error: null }).eq("order_id", orderId);
      return json({ ok: true, already_sent: true, order_id: orderId });
    }
    if (!existing?.id) return json({ ok: false, message: "Could not safely locate the existing email log" }, 409);
    const staleSending = existing.status === "sending" && existing.created_at
      && (Date.now() - new Date(existing.created_at).getTime()) > 10 * 60 * 1000;
    if (existing.status === "sending" && !staleSending) return json({ ok: false, message: "Email is already being processed", status: "sending" }, 409);
    if (existing.status !== "failed" && !staleSending) return json({ ok: false, message: "Email is not eligible for retry", status: existing.status }, 409);
    let retryQuery = admin.from("order_email_logs")
      .update({ status: "sending", recipient, error_message: null, created_at: new Date().toISOString() })
      .eq("id", existing.id).eq("status", existing.status);
    if (staleSending) retryQuery = retryQuery.lt("created_at", existing.created_at);
    const { data: retryRow, error: retryError } = await retryQuery.select("id").maybeSingle();
    if (retryError || !retryRow) return json({ ok: false, message: "Could not safely retry failed email" }, 409);
    logRow = retryRow;
  } else {
    if (insertError || !insertedLog) return json({ ok: false, error: "Could not create email log" }, 500);
    logRow = insertedLog;
  }

  const customerName = String(order.customer_name || order.user_name || authUser?.user_metadata?.full_name || "Customer");
  const { data: dbItems } = await admin.from("order_items")
    .select("product_name,name,quantity,unit_price,total_price,price,total,discount,tax,mrp,manufacturer")
    .eq("order_id", orderId)
    .order("created_at", { ascending: true });

  const rawItems = Array.isArray(dbItems) && dbItems.length
    ? dbItems
    : (Array.isArray(order.items) ? order.items : []);
  const itemLines = rawItems.map((item: Record<string, unknown>) => {
    const name = String(item.product_name || item.name || item.title || "Product");
    const qty = Number(item.quantity ?? 1);
    const unit = Number(item.unit_price ?? item.price ?? 0);
    const lineTotal = Number(item.total_price ?? item.total ?? (unit * qty));
    return { name, qty, unit, lineTotal };
  });

  const subtotal = itemLines.reduce((sum, item) => sum + (Number.isFinite(item.lineTotal) ? item.lineTotal : 0), 0);
  const delivery = Number(order.delivery_fee ?? order.delivery_charge ?? order.shipping_fee ?? 0);
  const handling = Number(order.platform_fee ?? order.processing_fee ?? order.cod_fee ?? 0);
  const tax = Number(order.tax ?? 0);
  const discount = Number(order.discount ?? 0);
  const total = Number(order.final_amount ?? order.total_amount ?? order.total ?? order.total_bill ?? 0);
  const money = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) ? "₹" + n.toFixed(2) : "—";
  };
  const address = String(order.delivery_address || order.customer_address || order.address || "Not provided");
  const phone = String(order.customer_phone || order.user_phone || "");
  const orderDate = order.created_at ? new Date(order.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "";
  const tracking = String(order.courier_tracking || "");
  const courierName = String(order.courier_name || order.delivery_partner || order.courier_provider || "");
  const courierProvider = String(order.courier_provider || "").toLowerCase();
  const courierBrand = courierProvider === "nimbuspost" ? "NimbusPost" : courierProvider === "shiprocket" ? "Shiprocket" : (courierName || "Courier");
  const trackingPortal = courierProvider === "nimbuspost"
    ? "https://app.nimbuspost.com/"
    : "https://www.shiprocket.in/shipment-tracking/";
  const receiptUrl = "https://www.medifinderindia.com/order-receipt.html?order_id=" + encodeURIComponent(orderId) + "&download=1";
  const logoUrl = "https://www.medifinderindia.com/favicon.png";
  const social = {
    facebook: "https://www.facebook.com/profile.php?id=61590844315430",
    youtube: "https://www.youtube.com/@medifinderindia",
    instagram: "https://www.instagram.com/medifinderindia.com_/",
  };
  const itemsHtml = itemLines.length
    ? itemLines.map((item) => `<tr>
        <td style="padding:12px 8px;border-bottom:1px solid #e5e7eb">${esc(item.name)}</td>
        <td style="padding:12px 8px;border-bottom:1px solid #e5e7eb;text-align:center">${esc(item.qty)}</td>
        <td style="padding:12px 8px;border-bottom:1px solid #e5e7eb;text-align:right">${money(item.lineTotal)}</td>
      </tr>`).join("")
    : `<tr><td colspan="3" style="padding:12px 8px">${esc(order.items_text || "Order items details will be updated soon.")}</td></tr>`;

  const amountRows = [
    ["Subtotal", money(subtotal || (total - delivery - handling - tax + discount))],
    ...(discount > 0 ? [["Discount", "−" + money(discount)] as string[]] : []),
    ...(tax > 0 ? [["Tax", money(tax)] as string[]] : []),
    ...(delivery > 0 ? [["Delivery charges", money(delivery)] as string[]] : []),
    ...(handling > 0 ? [["Handling / platform charges", money(handling)] as string[]] : []),
  ];
  const amountHtml = amountRows.map(([label, value]) =>
    `<tr><td style="padding:7px 0;color:#555">${esc(label)}</td><td style="padding:7px 0;text-align:right">${esc(value)}</td></tr>`
  ).join("");

  const status = String(order.status || "Pending").replace(/_/g, " ");
  const paymentStatus = String(order.payment_status || order.payment_verification_status || "Not specified").replace(/_/g, " ");
  const subject = `Order placed: ${orderId} | Medifinder India`;
  const htmlbody = `
  <div style="margin:0;background:#f3f4f6;padding:18px 8px;font-family:Arial,sans-serif;color:#202124">
    <div style="max-width:640px;margin:auto;background:#fff;border-radius:12px;overflow:hidden">
      <div style="background:#9f1721;color:#fff;padding:26px 24px;border-bottom:4px solid #d6b36a">
        <div style="display:flex;align-items:center;gap:12px"><img src="${logoUrl}" alt="Medifinder India logo" width="52" height="52" style="width:52px;height:52px;object-fit:contain;background:#fff;border-radius:10px;padding:4px"><h1 style="font-size:23px;margin:0">Medifinder India</h1></div>
        <p style="margin:7px 0 0;opacity:.95">Search <span style="color:#f5d58b">•</span> Connect <span style="color:#f5d58b">•</span> Care</p>
      </div>
      <div style="padding:22px 24px">
        <h2 style="font-size:21px;margin:0 0 10px">Thank you, ${esc(customerName)}!</h2>
        <p style="line-height:1.6;color:#555">We have received your order. Here is your order summary.</p>
        <div style="background:#f8fafc;border:1px solid #e5e7eb;border-radius:9px;padding:15px;margin:18px 0">
          <div style="font-size:13px;color:#666">ORDER NUMBER</div>
          <div style="font-size:19px;font-weight:bold;margin:5px 0 12px">${esc(orderId)}</div>
          <div><strong>Patient Name:</strong> ${esc(customerName)}</div>\n          <div style="margin-top:5px"><strong>Order status:</strong> ${esc(status)}</div>
          <div style="margin-top:5px"><strong>Order date:</strong> ${esc(orderDate || "—")}</div>
          <div style="margin-top:5px"><strong>Payment:</strong> ${esc(order.payment_mode || order.payment_method || "—")} (${esc(paymentStatus)})</div>
        </div>
        <h3 style="font-size:17px">Order items</h3>
        <table style="width:100%;border-collapse:collapse;font-size:14px">
          <thead><tr style="background:#f8fafc"><th align="left" style="padding:10px 8px">Product</th><th style="padding:10px 8px">Qty</th><th align="right" style="padding:10px 8px">Amount</th></tr></thead>
          <tbody>${itemsHtml}</tbody>
        </table>
        <table style="width:100%;border-collapse:collapse;margin-top:12px;font-size:14px">
          <tbody>${amountHtml}
            <tr><td style="padding:13px 0;border-top:2px solid #222;font-size:17px;font-weight:bold">Total to be paid</td>
            <td style="padding:13px 0;border-top:2px solid #222;text-align:right;font-size:17px;font-weight:bold">${money(total)}</td></tr>
          </tbody>
        </table>
        <div style="background:#f8fafc;border-radius:9px;padding:15px;margin-top:20px">
          <h3 style="font-size:16px;margin:0 0 10px">Delivery details</h3>
          <div style="line-height:1.7">${esc(customerName)}<br>${esc(address)}${phone ? "<br>Phone: " + esc(phone) : ""}</div>
        </div>
        ${tracking ? `<div style="margin:22px 0;padding:16px;background:#f8fafc;border:1px solid #e5e7eb;border-radius:9px">
          <h3 style="margin:0 0 8px;font-size:16px">Shipment Tracking</h3>
          <p style="margin:0 0 7px"><strong>Delivery Partner:</strong> ${esc(courierName || "Shiprocket courier partner")}</p>
          <p style="margin:0 0 12px"><strong>Tracking / AWB ID:</strong> <span style="font-family:monospace;font-weight:bold">${esc(tracking)}</span></p>
          <a href="${trackingPortal}" style="display:inline-block;background:#b91c1c;color:#fff;text-decoration:none;padding:12px 18px;border-radius:7px;font-weight:bold">Track Shipment on ${esc(courierBrand)}</a>
          <p style="font-size:12px;color:#666;margin:10px 0 0">Open the ${esc(courierBrand)} portal and enter the AWB / Tracking ID shown above.</p>
        </div>` : `<p style="margin:20px 0;color:#555">Your courier partner and tracking ID will appear here after the shipment is booked.</p>`} 
        <p style="margin:18px 0"><a href="${receiptUrl}" style="display:inline-block;background:#202124;color:#fff;text-decoration:none;padding:12px 18px;border-radius:7px;font-weight:bold">View / Download Order Receipt (PDF)</a></p>
        <p style="line-height:1.6;color:#555;margin-top:22px">We will send you another email when your order status changes.</p>
        <p style="line-height:1.6">Need help? Contact us at <a href="mailto:support@medifinderindia.com">support@medifinderindia.com</a>.</p>
        <p style="margin-top:24px">Regards,<br><strong>Medifinder India Team</strong></p>
        <div style="margin-top:24px;padding:18px;background:#fffaf0;border:1px solid #ead7aa;border-radius:10px">
          <h3 style="margin:0 0 8px;color:#991b1b;font-size:17px">About Medifinder India</h3>
          <p style="margin:0 0 12px;color:#444;line-height:1.65"><strong>Medifinder India — Search • Connect • Care</strong><br>Medifinder India is a healthcare platform bringing customers, healthcare merchants and service providers together to make access to healthcare products and services easier.</p>
          <div style="margin:0 0 12px;padding:12px;background:#fff;border-radius:7px;color:#444;line-height:1.9">
            <strong style="color:#991b1b">Explore our platform</strong><br>
            • Medicines and healthcare products<br>
            • Medical instruments and healthcare essentials<br>
            • Lab test and diagnostic services<br>
            • Ambulance booking and related services<br>
            • Healthcare delivery and order tracking<br>
            • Merchant network for healthcare businesses<br>
            • Emergency Medical Services (EMS), including ambulance and blood-collection service connections<br>
            <span style="color:#991b1b"><strong>Nursing Services — Coming Soon</strong></span>
          </div>
          <p style="margin:0 0 12px;color:#555;line-height:1.6">Our mission is to make healthcare more accessible, convenient and connected through one platform.</p>
          <a href="https://www.medifinderindia.com" style="display:inline-block;background:#991b1b;color:#fff;text-decoration:none;padding:10px 16px;border-radius:7px;font-weight:bold">Visit Medifinder India</a>
          <p style="margin:12px 0 0;color:#777;font-size:12px">Search • Connect • Care</p>
        </div>
      </div>
      <div style="background:#15171b;color:#ddd;text-align:center;padding:25px 16px;font-size:12px;border-top:3px solid #d6b36a">
        <div style="margin:4px 0 14px;text-align:center">
          <a href="${social.facebook}" aria-label="Facebook" style="display:inline-block;width:38px;height:38px;line-height:38px;margin:0 7px;border-radius:50%;background:#1877F2;color:#fff;text-decoration:none;font-family:Arial,sans-serif;font-size:25px;font-weight:bold">f</a>
          <a href="${social.youtube}" aria-label="YouTube" style="display:inline-block;width:42px;height:30px;line-height:30px;margin:0 7px;border-radius:9px;background:#FF0033;color:#fff;text-decoration:none;font-family:Arial,sans-serif;font-size:18px">▶</a>
          <a href="${social.instagram}" aria-label="Instagram" style="display:inline-block;width:38px;height:38px;line-height:38px;margin:0 7px;border-radius:12px;background:#C13584;color:#fff;text-decoration:none;font-family:Arial,sans-serif;font-size:25px">◎</a>
        </div>
        <div style="margin-bottom:12px;color:#f3f4f6;font-size:12px;letter-spacing:1.5px">FOLLOW MEDIFINDER INDIA</div>
        <div style="font-weight:bold;letter-spacing:.4px">Medifinder India | Search • Connect • Care</div>
        <div style="margin-top:7px">© Medifinder India</div>
      </div>
    </div>
  </div>`;
  const textbody = `Medifinder India
Thank you, ${customerName}. Your order has been received.
Order ID: ${orderId}
Order status: ${status}
Order date: ${orderDate}
Payment: ${order.payment_mode || order.payment_method || "—"} (${paymentStatus})
Items:
${itemLines.map((item) => `- ${item.name} x ${item.qty}: ${money(item.lineTotal)}`).join("\\n")}
Subtotal: ${money(subtotal)}
Delivery charges: ${money(delivery)}
Handling/platform charges: ${money(handling)}
Total: ${money(total)}
Delivery address: ${address}
Phone: ${phone}

DISCOVER MEDIFINDER INDIA
Explore healthcare products, lab test services and ambulance-related services.
Nursing Services: Coming Soon
Website: https://www.medifinderindia.com
Search • Connect • Care

Medifinder India Team
support@medifinderindia.com`;

  const apiUrl = "https://api.resend.com/emails";
  try {
    const mailResponse = await fetch(apiUrl, {
      method: "POST",
      headers: {
        "Accept": "application/json",
        "Content-Type": "application/json",
        "Authorization": `Bearer ${mailToken}`,
      },
      body: JSON.stringify({
        from: "Medifinder India <support@medifinderindia.com>",
        to: [recipient],
        subject,
        html: htmlbody,
        text: textbody,
      }),
    });

    const responseText = await mailResponse.text();
    let providerResult: unknown;
    try { providerResult = JSON.parse(responseText); } catch { providerResult = { response: responseText.slice(0, 1000) }; }

    if (!mailResponse.ok) {
      await admin.from("order_email_logs").update({
        status: "failed", error_message: JSON.stringify(providerResult).slice(0, 2000),
      }).eq("id", logRow.id);
      if (internalCall) await admin.from("order_email_outbox").update({ status: "failed", last_error: JSON.stringify(providerResult).slice(0, 2000) }).eq("order_id", orderId);
      return json({ ok: false, error: "Resend rejected the email request", provider_status: mailResponse.status, provider_response: responseText.slice(0, 1200) }, 502);
    }

    await admin.from("order_email_logs").update({
      status: "sent", provider_message: providerResult, sent_at: new Date().toISOString(),
    }).eq("id", logRow.id);
    if (internalCall) await admin.from("order_email_outbox").update({ status: "sent", sent_at: new Date().toISOString(), last_error: null }).eq("order_id", orderId);

    return json({ ok: true, order_id: orderId, recipient, sender_name: "Medifinder India", message: "Order confirmation email accepted by Resend" });
  } catch (error) {
    await admin.from("order_email_logs").update({
      status: "failed", error_message: String(error).slice(0, 2000),
    }).eq("id", logRow.id);
    if (internalCall) await admin.from("order_email_outbox").update({ status: "failed", last_error: String(error).slice(0, 2000) }).eq("order_id", orderId);
    return json({ ok: false, error: "Email provider request failed" }, 502);
  }
});