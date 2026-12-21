import "dotenv/config";
import crypto from "node:crypto";
import express from "express";
import QRCode from "qrcode";
import pino from "pino";
import { createClient } from "@supabase/supabase-js";
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
} from "@whiskeysockets/baileys";

const required = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "BRIDGE_ACCESS_KEY"];
for (const key of required) if (!process.env[key]) throw new Error(`Missing required environment variable: ${key}`);

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "32kb" }));

const logger = pino({ level: process.env.LOG_LEVEL || "info" });
const PORT = Number(process.env.PORT || 3000);
const AUTH_DIR = process.env.WA_AUTH_DIR || "./.wa-auth";
const ACCESS_KEY = process.env.BRIDGE_ACCESS_KEY;
let sock = null;
let qrText = null;
let connected = false;
let processing = false;
let reconnecting = false;
let leaseOwned = false;
let leaseTimer = null;
const SERVER_ID = process.env.BRIDGE_SERVER_ID || `bridge-${crypto.randomUUID()}`;
const LEASE_SECONDS = 90;

function authorized(req, res, next) {
  const auth = req.get("authorization") || "";
  const basic = auth.match(/^Basic\s+(.+)$/i);
  const basicPassword = basic ? Buffer.from(basic[1], "base64").toString("utf8").split(":").slice(1).join(":") : "";
  const supplied = req.get("x-bridge-key") || basicPassword;
  if (supplied.length !== ACCESS_KEY.length || supplied !== ACCESS_KEY) {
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

async function connectWhatsApp() {
  if (reconnecting || !leaseOwned) return;
  reconnecting = true;
  try {
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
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

    sock.ev.on("creds.update", saveCreds);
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
        const code = update.lastDisconnect?.error?.output?.statusCode;
        await saveConnection(code === DisconnectReason.loggedOut ? "disconnected" : "error",
          code === DisconnectReason.loggedOut ? "WhatsApp session logged out; re-pair required." : "Connection interrupted.");
        if (code !== DisconnectReason.loggedOut && leaseOwned) {
          setTimeout(() => { reconnecting = false; if (leaseOwned) connectWhatsApp().catch((e) => logger.error(e)); }, 5000);
        } else {
          logger.error("WhatsApp logged out. Re-pair the number; auth files were kept.");
        }
      }
    });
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

async function processQueue() {
  if (processing || !leaseOwned || !connected || !sock) return;
  processing = true;
  try {
    const { data: settings, error: settingsError } = await supabase
      .from("whatsapp_automation_settings")
      .select("automation_enabled,dry_run,provider")
      .eq("id", true).single();
    if (settingsError || !settings?.automation_enabled || settings.dry_run || settings.provider !== "baileys") return;

    const { data: rows, error } = await supabase.from("whatsapp_message_queue")
      .select("id,recipient_e164,message_text,template_params,attempts,max_attempts")
      .eq("status", "queued").lte("next_attempt_at", new Date().toISOString())
      .order("created_at", { ascending: true }).limit(5);
    if (error) throw error;

    for (const row of rows || []) {
      if (!leaseOwned || !connected || !sock) break;
      const { data: claimed, error: claimError } = await supabase.from("whatsapp_message_queue")
        .update({ status: "processing", attempts: row.attempts + 1, updated_at: new Date().toISOString() })
        .eq("id", row.id).eq("status", "queued").select("id").maybeSingle();
      if (claimError || !claimed) continue;

      try {
        const body = String(row.message_text || row.template_params?.body || "").trim();
        const digits = String(row.recipient_e164 || "").replace(/\D/g, "");
        if (!body || !/^\d{8,15}$/.test(digits)) throw new Error("Message body or recipient number is invalid.");
        const result = await sock.sendMessage(digits + "@s.whatsapp.net", { text: body });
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
        await updateQueue(row, {
          status: terminal ? "failed" : "queued",
          next_attempt_at: new Date(Date.now() + waitSeconds * 1000).toISOString(),
          last_error_code: String(sendError?.message || sendError).slice(0, 500),
          last_error_at: new Date().toISOString(),
        });
        logger.warn({ id: row.id, attempts, terminal }, "WhatsApp message send failed");
      }
    }
  } catch (error) {
    logger.error({ err: error }, "Queue worker failed");
  } finally {
    processing = false;
  }
}

app.get("/health", authorized, (_req, res) => res.json({
  ok: true, provider: "baileys", connected, lease_owned: leaseOwned, server_id: SERVER_ID, queue_worker: leaseOwned ? "active" : "standby",
}));
app.get("/pair", authorized, async (_req, res) => {
  if (!leaseOwned) return res.status(409).type("html").send("<h2>This bridge is standby and does not own the WhatsApp session.</h2>");
  if (connected) return res.type("html").send("<h2>WhatsApp is already connected.</h2>");
  if (!qrText) return res.status(202).type("html").send("<h2>QR is not ready yet. Refresh this page in a few seconds.</h2>");
  const image = await QRCode.toDataURL(qrText, { width: 280, margin: 2 });
  res.type("html").send(`<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><title>MediFinder WhatsApp Pairing</title><body style="font-family:system-ui;text-align:center;padding:24px"><h2>MediFinder India WhatsApp Pairing</h2><p>WhatsApp → Linked devices → Link a device → Scan this QR.</p><img alt="WhatsApp pairing QR" src="${image}" style="max-width:100%;width:280px"><p>Keep this page private. QR codes grant account access.</p></body></html>`);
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
