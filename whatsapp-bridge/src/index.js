import "dotenv/config";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import express from "express";
import QRCode from "qrcode";
import pino from "pino";
import { createClient } from "@supabase/supabase-js";
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  initAuthCreds,
  BufferJSON,
  proto,
} from "@whiskeysockets/baileys";

const required = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "BRIDGE_ACCESS_KEY", "BRIDGE_SERVER_ID", "WA_AUTH_ENCRYPTION_KEY"];
for (const key of required) if (!process.env[key]) throw new Error(`Missing required environment variable: ${key}`);

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "32kb" }));

const logger = pino({ level: process.env.LOG_LEVEL || "info" });
const PORT = Number(process.env.PORT || 3000);
const AUTH_ENCRYPTION_KEY = Buffer.from(process.env.WA_AUTH_ENCRYPTION_KEY, "base64");
if (AUTH_ENCRYPTION_KEY.length !== 32) throw new Error("WA_AUTH_ENCRYPTION_KEY must be base64 for exactly 32 random bytes.");
const ACCESS_KEY = process.env.BRIDGE_ACCESS_KEY;
let sock = null;
let qrText = null;
let connected = false;
let processing = false;
let reconnecting = false;
let authState = null;
let authPersistChain = Promise.resolve();
let authPersistenceHealthy = true;
let leaseOwned = false;
let leaseTimer = null;
const SERVER_ID = process.env.BRIDGE_SERVER_ID;
const LEASE_SECONDS = 90;

function authorized(req, res, next) {
  const auth = req.get("authorization") || "";
  const basic = auth.match(/^Basic\s+(.+)$/i);
  const basicPassword = basic ? Buffer.from(basic[1], "base64").toString("utf8").split(":").slice(1).join(":") : "";
  const supplied = req.get("x-bridge-key") || basicPassword;
  if (supplied.length !== ACCESS_KEY.length || supplied !== ACCESS_KEY) {
    res.set("WWW-Authenticate", 'Basic realm="MediFinder WhatsApp Bridge"');
    return res.status(401).json({ ok: false, error: "Unauthorized" });
  }
  next();
}

async function saveConnection(status, error = null) {
  const patch = {
    provider: "baileys",
    connection_status: status,
    last_connection_error: error ? String(error).slice(0, 500) : null,
    ...(status === "connected" ? { last_connected_at: new Date().toISOString() } : {}),
    updated_at: new Date().toISOString(),
  };
  const { error: dbError } = await supabase.from("whatsapp_automation_settings").update(patch).eq("id", true);
  if (dbError) logger.error({ err: dbError }, "Could not update WhatsApp connection status");
}

function encryptAuthState(value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", AUTH_ENCRYPTION_KEY, iv);
  const plaintext = Buffer.from(JSON.stringify(value, BufferJSON.replacer), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return [iv.toString("base64"), cipher.getAuthTag().toString("base64"), ciphertext.toString("base64")].join(".");
}

function decryptAuthState(payload) {
  const [ivText, tagText, ciphertextText] = String(payload).split(".");
  if (!ivText || !tagText || !ciphertextText) throw new Error("Shared auth-state payload format is invalid.");
  const decipher = createDecipheriv("aes-256-gcm", AUTH_ENCRYPTION_KEY, Buffer.from(ivText, "base64"));
  decipher.setAuthTag(Buffer.from(tagText, "base64"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(ciphertextText, "base64")),
    decipher.final(),
  ]);
  return JSON.parse(plaintext.toString("utf8"), BufferJSON.reviver);
}

async function persistSharedAuthState() {
  const snapshot = {
    creds: authState.creds,
    keys: authState.keyData,
  };
  const encrypted = encryptAuthState(snapshot);
  const { data, error } = await supabase.rpc("mf_whatsapp_save_auth_state", {
    p_server_id: SERVER_ID,
    p_encrypted_state: encrypted,
  });
  if (error) throw error;
  if (data !== true) throw new Error("Shared auth-state write was not acknowledged.");
  authPersistenceHealthy = true;
}

function scheduleAuthPersistence() {
  const next = authPersistChain.then(() => persistSharedAuthState());
  authPersistChain = next.catch((error) => {
    authPersistenceHealthy = false;
    logger.error({ err: error }, "Could not persist encrypted shared WhatsApp auth state; message sending is paused");
  });
  return next;
}

async function loadSharedAuthState() {
  const { data: encrypted, error } = await supabase.rpc("mf_whatsapp_load_auth_state", {
    p_server_id: SERVER_ID,
  });
  if (error) throw error;
  const restored = encrypted ? decryptAuthState(encrypted) : null;
  const creds = restored?.creds || initAuthCreds();
  const keyData = restored?.keys && typeof restored.keys === "object" ? restored.keys : {};

  const keys = {
    get: async (type, ids) => {
      const category = keyData[type] || {};
      const result = {};
      for (const id of ids) {
        let value = category[id];
        if (value !== undefined && value !== null) {
          if (type === "app-state-sync-key") value = proto.Message.AppStateSyncKeyData.create(value);
          result[id] = value;
        }
      }
      return result;
    },
    listIds: async function* (type) {
      for (const id of Object.keys(keyData[type] || {})) yield id;
    },
    set: async (data) => {
      for (const [type, entries] of Object.entries(data || {})) {
        keyData[type] ||= {};
        for (const [id, value] of Object.entries(entries || {})) {
          if (value === null || value === undefined) delete keyData[type][id];
          else keyData[type][id] = value;
        }
        if (Object.keys(keyData[type]).length === 0) delete keyData[type];
      }
      authState.keyData = keyData;
      await scheduleAuthPersistence();
    },
  };

  authState = { creds, keyData };
  await scheduleAuthPersistence();
  return {
    state: { creds, keys },
    saveCreds: async () => scheduleAuthPersistence(),
  };
}

async function connectWhatsApp() {
  if (reconnecting || !leaseOwned) return;
  reconnecting = true;
  try {
    const { state, saveCreds } = await loadSharedAuthState();
    const { version } = await fetchLatestBaileysVersion();
    sock = makeWASocket({
      version,
      auth: state,
      logger: pino({ level: "silent" }),
      printQRInTerminal: false,
      browser: ["MediFinder India", "Chrome", "1.0.0"],
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });

    sock.ev.on("creds.update", () => saveCreds().catch((error) => logger.error({ err: error }, "Credential update persistence failed")));
    sock.ev.on("messages.upsert", async ({ messages, type }) => {
      if (type !== "notify") return;
      for (const message of messages || []) {
        try { await handleMerchantWhatsAppAction(message); }
        catch (error) { logger.error({ err: error }, "WhatsApp merchant order action failed"); }
      }
    });
    sock.ev.on("connection.update", async (update) => {
      if (update.qr) {
        qrText = update.qr;
        connected = false;
        await saveConnection("pending_qr");
        logger.info("WhatsApp pairing QR is ready. Open the protected /pair page.");
      }
      if (update.connection === "open") {
        connected = true;
        qrText = null;
        await saveConnection("connected");
        logger.info("WhatsApp bridge connected.");
      }
      if (update.connection === "close") {
        connected = false;
        sock = null;
        const code = update.lastDisconnect?.error?.output?.statusCode;
        await saveConnection(code === DisconnectReason.loggedOut ? "disconnected" : "error",
          code === DisconnectReason.loggedOut ? "WhatsApp session logged out; re-pair required." : "Connection interrupted.");
        if (code !== DisconnectReason.loggedOut && leaseOwned) {
          setTimeout(() => { reconnecting = false; if (leaseOwned) connectWhatsApp().catch((e) => logger.error(e)); }, 5000);
        } else {
          logger.error("WhatsApp logged out. Re-pair the number; encrypted shared auth state was retained.");
        }
      }
    });
  } catch (error) {
    logger.error({ err: error }, "WhatsApp connection startup failed");
    if (leaseOwned) setTimeout(() => { if (leaseOwned && !sock) connectWhatsApp().catch((e) => logger.error(e)); }, 10000);
  } finally {
    reconnecting = false;
  }
}

async function updateQueue(row, patch) {
  const { error } = await supabase.from("whatsapp_message_queue").update({
    ...patch, updated_at: new Date().toISOString(),
  }).eq("id", row.id);
  if (error) throw error;
}

function safeSendErrorDetails(error) {
  const output = error?.output || {};
  const payload = output?.payload || {};
  const cause = error?.cause || {};
  return {
    name: String(error?.name || "Error").slice(0, 80),
    message: String(error?.message || error || "unknown-error").slice(0, 300),
    code: error?.code ?? null,
    status_code: error?.statusCode ?? output?.statusCode ?? payload?.statusCode ?? null,
    output_error: payload?.error ? String(payload.error).slice(0, 120) : null,
    output_message: payload?.message ? String(payload.message).slice(0, 200) : null,
    cause_name: cause?.name ? String(cause.name).slice(0, 80) : null,
    cause_message: cause?.message ? String(cause.message).slice(0, 200) : null,
  };
}

async function handleMerchantWhatsAppAction(message) {
  const key = message?.key || {};
  if (key.fromMe || key.remoteJid?.endsWith("@g.us") || key.remoteJid?.endsWith("@broadcast")) return;
  const sender = String(key.remoteJid || "").split("@")[0].replace(/\D/g, "");
  if (!sender) return;
  const msg = message.message || {};
  const buttonReply = msg.buttonsResponseMessage?.selectedButtonId
    || msg.templateButtonReplyMessage?.selectedId
    || null;
  const typedReply = String(msg.conversation || msg.extendedTextMessage?.text || "").trim();
  const textMatch = typedReply.match(/^(ACCEPT|REJECT)(?:\s+ORDER)?\s+(.+)$/i);
  const selected = buttonReply || (textMatch
    ? `MF_${textMatch[1].toUpperCase()}|${textMatch[2].trim()}`
    : null);
  if (!selected || !/^MF_(ACCEPT|REJECT)\|/.test(selected)) return;
  const [action, ...refParts] = selected.split("|");
  const orderRef = refParts.join("|").trim();
  if (!orderRef) return;

  let order = null;
  const found = await supabase.from("orders").select("id,order_id,merchant_id,status")
    .eq("order_id", orderRef).maybeSingle();
  if (found.error) throw found.error;
  order = found.data;
  if (!order) {
    const byId = await supabase.from("orders").select("id,order_id,merchant_id,status")
      .eq("id", orderRef).maybeSingle();
    if (byId.error) throw byId.error;
    order = byId.data;
  }
  if (!order?.merchant_id) {
    await sock.sendMessage(key.remoteJid, { text: "MediFinder: This order could not be found." });
    return;
  }

  const merchantResult = await supabase.from("merchants").select("id,phone")
    .eq("id", order.merchant_id).maybeSingle();
  if (merchantResult.error) throw merchantResult.error;
  const registered = String(merchantResult.data?.phone || "").replace(/\D/g, "");
  if (!registered || !(registered === sender || (registered.length === 10 && sender.endsWith(registered)))) {
    logger.warn({ orderRef }, "Ignored order action from an unregistered merchant WhatsApp number");
    await sock.sendMessage(key.remoteJid, { text: "This WhatsApp number is not authorised for this merchant order." });
    return;
  }
  const phoneE164 = "+" + sender;
  const consentResult = await supabase.from("whatsapp_opt_ins").select("id")
    .eq("phone_e164", phoneE164).eq("consent_status", "opted_in")
    .in("consent_scope", ["transactional", "all"]).limit(1);
  if (consentResult.error) throw consentResult.error;
  if (!consentResult.data?.length) {
    await sock.sendMessage(key.remoteJid, { text: "Please enable transactional WhatsApp consent for this shop before using WhatsApp order actions." });
    return;
  }
  if (order.status !== "pending") {
    await sock.sendMessage(key.remoteJid, { text: `Order ${order.order_id || order.id} is already ${order.status}. No change was made.` });
    return;
  }

  const patch = action === "MF_ACCEPT"
    ? { status: "accepted" }
    : { status: "cancelled", cancellation_reason: "Rejected by merchant via WhatsApp", cancellation_note: "Merchant selected Reject Order in WhatsApp." };
  const updated = await supabase.from("orders").update(patch)
    .eq("id", order.id).eq("merchant_id", order.merchant_id).eq("status", "pending")
    .select("id").maybeSingle();
  if (updated.error) throw updated.error;
  if (!updated.data) {
    await sock.sendMessage(key.remoteJid, { text: "Order status has already changed. Please check your Merchant Panel." });
    return;
  }
  await sock.sendMessage(key.remoteJid, {
    text: action === "MF_ACCEPT"
      ? `✅ Order ${order.order_id || order.id} accepted. Customer WhatsApp update depends on the customer's consent setting.`
      : `❌ Order ${order.order_id || order.id} rejected. Customer WhatsApp update depends on the customer's consent setting.`
  });
  logger.info({ orderRef, action, merchantId: order.merchant_id }, "Merchant updated order using WhatsApp action button");
}

async function processQueue() {
  if (processing || !leaseOwned || !connected || !sock || !authPersistenceHealthy) return;
  processing = true;
  try {
    const { data: stillOwner, error: leaseError } = await supabase.rpc("mf_whatsapp_heartbeat_bridge_lease", {
      p_server_id: SERVER_ID, p_lease_seconds: LEASE_SECONDS,
    });
    if (leaseError || stillOwner !== true) {
      leaseOwned = false;
      await stopSocket("Queue worker could not confirm bridge lease ownership");
      if (leaseError) logger.error({ err: leaseError }, "Lease validation failed before queue processing");
      return;
    }
    const { data: settings, error: settingsError } = await supabase
      .from("whatsapp_automation_settings")
      .select("automation_enabled,dry_run,provider")
      .eq("id", true).single();
    if (settingsError || !settings?.automation_enabled || settings.dry_run || settings.provider !== "baileys") return;

    const { data: rows, error } = await supabase.from("whatsapp_message_queue")
      .select("id,event_type,recipient_role,order_id,recipient_e164,message_text,template_params,attempts,max_attempts")
      .eq("status", "queued").lte("next_attempt_at", new Date().toISOString())
      .order("created_at", { ascending: true }).limit(5);
    if (error) throw error;

    for (const row of rows || []) {
      if (!leaseOwned || !connected || !sock) break;
      const { data: claimed, error: claimError } = await supabase.from("whatsapp_message_queue")
        .update({ status: "processing", attempts: row.attempts + 1, updated_at: new Date().toISOString() })
        .eq("id", row.id).eq("status", "queued").select("id").maybeSingle();
      if (claimError || !claimed) continue;

      let failureStage = "validate";
      try {
        const body = String(row.message_text || row.template_params?.body || "").trim();
        const digits = String(row.recipient_e164 || "").replace(/\D/g, "");
        if (!body || !/^\d{8,15}$/.test(digits)) throw new Error("Message body or recipient number is invalid.");
        failureStage = "recipient_lookup";
        const matches = await sock.onWhatsApp(digits);
        const validRecipient = Array.isArray(matches) ? matches.find((entry) => entry?.exists && entry?.jid) : null;
        if (!validRecipient) throw new Error("recipient-not-registered-on-whatsapp");
        failureStage = "send_message";
        let result;
        if (row.event_type === "merchant_new_order" && row.recipient_role === "merchant") {
          const orderRef = String(row.order_id || row.template_params?.order_id || "").trim();
          let order = null;
          if (orderRef) {
            const found = await supabase.from("orders")
              .select("id,order_id,merchant_id,customer_name,customer_phone,items_text,items,total_amount,final_amount,delivery_address,address,payment_mode,status")
              .eq("order_id", orderRef).maybeSingle();
            if (found.error) throw found.error;
            order = found.data;
            if (!order) {
              const byId = await supabase.from("orders")
                .select("id,order_id,merchant_id,customer_name,customer_phone,items_text,items,total_amount,final_amount,delivery_address,address,payment_mode,status")
                .eq("id", orderRef).maybeSingle();
              if (byId.error) throw byId.error;
              order = byId.data;
            }
          }
          if (!order || order.status !== "pending") throw new Error("New order is no longer pending or could not be found.");
          const items = Array.isArray(order.items)
            ? order.items.map((item) => `${item.name || item.product_name || "Item"} × ${item.qty || item.quantity || 1}`).join("\n")
            : "";
          const detailText = [
            "🛍️ NEW ORDER RECEIVED",
            "MediFinder India — Search • Connect • Care",
            `Order ID: ${order.order_id || order.id}`,
            `Customer: ${order.customer_name || "Customer"}`,
            `Phone: ${order.customer_phone || "Not provided"}`,
            `Items: ${order.items_text || items || "Please open Merchant Panel"}`,
            `Total: ₹${Number(order.final_amount) > 0 ? Number(order.final_amount).toFixed(2) : Number(order.total_amount) > 0 ? Number(order.total_amount).toFixed(2) : Number(order.total) > 0 ? Number(order.total).toFixed(2) : (order.total_bill || "Amount pending")}` ,
            `Payment: ${order.payment_mode || "As selected at checkout"}`,
            `Address: ${order.delivery_address || order.address || "Open Merchant Panel"}`,
            "",
            "👇 MERCHANT ACTION — reply with one option:",
            `✅ ACCEPT ${order.order_id || order.id}`,
            `❌ REJECT ${order.order_id || order.id}`,
            "",
            "Tap a button if shown, or send one command above."
          ].join("\n");
          const orderKey = order.order_id || order.id;
          try {
            result = await sock.sendMessage(validRecipient.jid, {
              text: detailText,
              footer: "MediFinder India",
              buttons: [
                { buttonId: `MF_ACCEPT|${orderKey}`, buttonText: { displayText: "Accept Order" }, type: 1 },
                { buttonId: `MF_REJECT|${orderKey}`, buttonText: { displayText: "Reject Order" }, type: 1 }
              ],
              headerType: 1
            });
          } catch (interactiveError) {
            logger.warn({
              orderRef: orderKey,
              error: String(interactiveError?.message || interactiveError).slice(0, 240)
            }, "Interactive order buttons unavailable; sending text-reply fallback");
            result = await sock.sendMessage(validRecipient.jid, {
              text: `${detailText}\n\nReply with one command:\nACCEPT ${orderKey}\nREJECT ${orderKey}\n\nMediFinder India`
            });
          }
        } else {
          result = await sock.sendMessage(validRecipient.jid, { text: body });
        }
        failureStage = "queue_success_update";
        await updateQueue(row, {
          status: "sent",
          provider_message_id: result?.key?.id || null,
          sent_at: new Date().toISOString(),
          last_error_code: null,
        });
      } catch (sendError) {
        const attempts = row.attempts + 1;
        const terminal = attempts >= row.max_attempts;
        const waitSeconds = Math.min(3600, 15 * (2 ** Math.max(0, attempts - 1)));
        const errorMessage = String(sendError?.message || sendError || "unknown-error").slice(0, 350);
        const errorCode = sendError?.code ?? sendError?.output?.statusCode ?? sendError?.statusCode ?? null;
        const errorName = String(sendError?.name || "Error").slice(0, 80);
        const safeError = `${failureStage}: ${errorName}: ${errorMessage}`.slice(0, 500);
        try {
          await updateQueue(row, {
            status: terminal ? "failed" : "queued",
            next_attempt_at: new Date(Date.now() + waitSeconds * 1000).toISOString(),
            last_error_code: safeError,
            last_error_at: new Date().toISOString(),
          });
        } catch (queueError) {
          logger.error({ id: row.id, stage: failureStage, error_name: String(queueError?.name || "Error"), error_message: String(queueError?.message || queueError).slice(0, 300) }, "Could not update failed WhatsApp queue item");
        }
        logger.warn({
          id: row.id,
          stage: failureStage,
          ...safeSendErrorDetails(sendError),
          attempts,
          terminal,
        }, "WhatsApp message send failed");
      }
    }
  } catch (error) {
    logger.error({ err: error }, "Queue worker failed");
  } finally {
    processing = false;
  }
}

app.get("/", (_req, res) => res.type("html").send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>MediFinder WhatsApp Bridge</title><style>body{margin:0;background:#f4f6fa;color:#172033;font:16px system-ui;display:grid;min-height:100vh;place-items:center}.card{width:min(92%,520px);box-sizing:border-box;background:white;border:1px solid #e5e9f0;border-radius:20px;padding:30px;box-shadow:0 12px 36px #14213d12}h1{margin:0 0 8px;font-size:25px}.muted{color:#657086;line-height:1.6}.pill{display:inline-block;margin:16px 0;padding:7px 12px;border-radius:99px;background:#eaf7ef;color:#176b3a;font-weight:650}.foot{font-size:13px;color:#7a8496;margin-top:24px}</style></head><body><main class="card"><h1>MediFinder India</h1><div class="muted">WhatsApp Bridge Service</div><div class="pill">Server is online</div><p class="muted">The bridge API is running. WhatsApp connection and automation are monitored privately and are not exposed on this public page.</p><p class="foot">Search • Connect • Care</p></main></body></html>`));
app.get("/wake", (_req, res) => res.json({ ok: true, message: "Bridge process is awake. Use the protected /health endpoint for private status." }));
app.get("/health", authorized, (_req, res) => res.json({
  ok: true, provider: "baileys", connected, auth_persistence_healthy: authPersistenceHealthy, lease_owned: leaseOwned, server_id: SERVER_ID, queue_worker: leaseOwned ? "active" : "standby",
}));
app.get("/pair", authorized, async (_req, res) => {
  if (!leaseOwned) return res.status(409).type("html").send("<h2>This bridge is standby and does not own the WhatsApp session.</h2>");
  if (connected) return res.type("html").send("<h2>WhatsApp is already connected.</h2>");
  if (!qrText) return res.status(202).type("html").send("<h2>QR is not ready yet. Refresh this page in a few seconds.</h2>");
  const image = await QRCode.toDataURL(qrText, { width: 280, margin: 2 });
  res.type("html").send(`<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><title>MediFinder WhatsApp Pairing</title><body style="font-family:system-ui;text-align:center;padding:24px"><h2>MediFinder India WhatsApp Pairing</h2><p>WhatsApp → Linked devices → Link a device → Scan this QR.</p><img alt="WhatsApp pairing QR" src="${image}" style="max-width:100%;width:280px"><p>Keep this page private. QR codes grant account access.</p></body></html>`);
});

const otpSendWindow = new Map();
app.post("/send-otp", authorized, async (req, res) => {
  try {
    if (!leaseOwned || !connected || !sock || !authPersistenceHealthy) {
      return res.status(503).json({ ok: false, error: "WhatsApp is not ready" });
    }
    const phone = String(req.body?.phone || "").trim();
    const otp = String(req.body?.otp || "");
    if (!/^\\+\\d{8,15}$/.test(phone) || !/^\\d{4,10}$/.test(otp)) {
      return res.status(400).json({ ok: false, error: "Invalid phone or OTP" });
    }
    const now = Date.now();
    const previous = otpSendWindow.get(phone) || 0;
    if (now - previous < 45000) {
      return res.status(429).json({ ok: false, error: "OTP send rate limit reached" });
    }
    const digits = phone.replace(/\D/g, "");
    const matches = await sock.onWhatsApp(digits);
    const recipient = Array.isArray(matches) ? matches.find((entry) => entry?.exists && entry?.jid) : null;
    if (!recipient) return res.status(422).json({ ok: false, error: "Number is not registered on WhatsApp" });
    const message = "MediFinder India verification code: " + otp + ". Valid for 60 seconds. Do not share this code with anyone.";
    await sock.sendMessage(recipient.jid, { text: message });
    otpSendWindow.set(phone, now);
    for (const [key, sentAt] of otpSendWindow) if (now - sentAt > 60000) otpSendWindow.delete(key);
    return res.json({ ok: true });
  } catch (_error) {
    return res.status(502).json({ ok: false, error: "WhatsApp OTP delivery failed" });
  }
});

app.get("/status", authorized, (_req, res) => res.json({ connected, qr_ready: Boolean(qrText), lease_owned: leaseOwned, server_id: SERVER_ID }));

async function stopSocket(reason) {
  connected = false;
  qrText = null;
  const current = sock;
  sock = null;
  if (current) {
    try { current.end(new Error(reason)); } catch (error) { logger.warn({ err: error }, "Socket shutdown warning"); }
  }
}

async function acquireLease() {
  const { data, error } = await supabase.rpc("mf_whatsapp_acquire_bridge_lease", {
    p_server_id: SERVER_ID, p_lease_seconds: LEASE_SECONDS,
  });
  if (error) throw error;
  return data === true;
}

async function maintainLease() {
  try {
    if (!leaseOwned) {
      leaseOwned = await acquireLease();
      if (leaseOwned) {
        logger.info({ server_id: SERVER_ID }, "WhatsApp bridge lease acquired; starting primary session");
        await connectWhatsApp();
      } else {
        logger.info({ server_id: SERVER_ID }, "Another bridge owns the WhatsApp session; staying standby");
      }
      return;
    }
    const { data, error } = await supabase.rpc("mf_whatsapp_heartbeat_bridge_lease", {
      p_server_id: SERVER_ID, p_lease_seconds: LEASE_SECONDS,
    });
    if (error) throw error;
    if (data !== true) {
      leaseOwned = false;
      logger.error({ server_id: SERVER_ID }, "WhatsApp bridge lease lost; stopping socket and queue worker");
      await stopSocket("Bridge lease lost");
    }
  } catch (error) {
    logger.error({ err: error, server_id: SERVER_ID }, "Bridge lease check failed");
    if (leaseOwned) {
      leaseOwned = false;
      await stopSocket("Bridge lease could not be renewed");
    }
  }
}

app.listen(PORT, () => {
  logger.info({ port: PORT, server_id: SERVER_ID }, "MediFinder WhatsApp bridge listening");
  maintainLease().catch((error) => logger.error({ err: error }, "Lease startup failed"));
  leaseTimer = setInterval(() => maintainLease(), 25000);
});
setInterval(processQueue, Number(process.env.QUEUE_POLL_MS || 5000));
async function shutdown() {
  if (leaseTimer) clearInterval(leaseTimer);
  leaseOwned = false;
  await stopSocket("Bridge shutting down");
  try {
    await supabase.rpc("mf_whatsapp_release_bridge_lease", { p_server_id: SERVER_ID });
  } catch (error) {
    logger.warn({ err: error }, "Could not release bridge lease during shutdown");
  }
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
