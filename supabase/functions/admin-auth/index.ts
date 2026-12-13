// supabase/functions/admin-auth/index.ts
// Admin authentication: owner password + email OTP + fresh SMS OTP;
// invited admins: email/password + fresh SMS OTP. SMS uses the existing
// Supabase SMS Gateway credentials already used by sms-gateway-test.
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, "Content-Type": "application/json" },
});
const MAX_FAILS = 5;
const WINDOW_MS = 15 * 60 * 1000;
const fails = new Map<string, { count: number; first: number }>();
function isLocked(ip: string) {
  const r = fails.get(ip);
  if (!r) return false;
  if (Date.now() - r.first > WINDOW_MS) { fails.delete(ip); return false; }
  return r.count >= MAX_FAILS;
}
function recordFail(ip: string) {
  const r = fails.get(ip);
  if (!r || Date.now() - r.first > WINDOW_MS) fails.set(ip, { count: 1, first: Date.now() });
  else r.count++;
}
const clearFails = (ip: string) => fails.delete(ip);
function safeEqual(a: string, b: string) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}
const normalizePhone = (p: string) => p.replace(/\D/g, "").slice(-10);
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
async function ticketKey(secret: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return crypto.subtle.importKey("raw", hash, "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function sealTicket(payload: unknown, secret: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await ticketKey(secret), new TextEncoder().encode(JSON.stringify(payload)));
  return b64u(iv) + "." + b64u(new Uint8Array(ct));
}
async function openTicket(ticket: string, secret: string) {
  try {
    const [iv, ct] = ticket.split(".");
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64u(iv) }, await ticketKey(secret), fromB64u(ct));
    const data = JSON.parse(new TextDecoder().decode(plain));
    return data && typeof data.exp === "number" && Date.now() <= data.exp ? data : null;
  } catch { return null; }
}
function jwtClaims(token: string) {
  const part = token.split(".")[1];
  if (!part) throw new Error("Invalid session token");
  const normalized = part.replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="))) as Record<string, unknown>;
}
const randomOtp = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
async function otpHash(challengeId: string, code: string, secret: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(challengeId + ":" + code + ":" + secret));
  return Array.from(new Uint8Array(digest)).map(v => v.toString(16).padStart(2, "0")).join("");
}
function makeClient(url: string, key: string) {
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
async function sendSms(phone: string, code: string) {
  const username = Deno.env.get("SMS_GATEWAY_USERNAME");
  const password = Deno.env.get("SMS_GATEWAY_PASSWORD");
  const url = Deno.env.get("SMS_GATEWAY_URL");
  if (!username || !password || !url) throw new Error("Existing SMS Gateway is not configured for Admin OTP.");
  const auth = btoa(unescape(encodeURIComponent(username + ":" + password)));
  const payload = {
    phoneNumbers: ["+91" + normalizePhone(phone)],
    textMessage: { text: "MediFinder India Admin login OTP: " + code + ". Valid for 5 minutes. Do not share this code." },
  };
  const response = await fetch(url, {
    method: "POST",
    headers: { Authorization: "Basic " + auth, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(payload),
  });
  const raw = await response.text();
  if (!response.ok) throw new Error("SMS Gateway rejected Admin OTP (HTTP " + response.status + ").");
  // Do not return provider response or OTP to the browser.
  return raw.slice(0, 0);
}
async function createChallenge(
  adminClient: ReturnType<typeof makeClient>,
  accessToken: string,
  phone: string,
  ticketSecret: string,
) {
  const normalized = normalizePhone(phone);
  if (!/^[6-9]\d{9}$/.test(normalized)) throw new Error("Admin's verified mobile number is missing or invalid.");
  const claims = jwtClaims(accessToken);
  const userId = String(claims.sub || ""), sessionId = String(claims.session_id || "");
  if (!userId || !sessionId) throw new Error("Admin session is missing required claims.");
  const { data: recent } = await adminClient.from("admin_otp_challenges").select("created_at")
    .eq("user_id", userId).order("created_at", { ascending: false }).limit(1);
  if (recent?.[0]?.created_at && Date.now() - new Date(recent[0].created_at).getTime() < 60_000) {
    throw new Error("Please wait 60 seconds before requesting another Admin OTP.");
  }
  const challengeId = crypto.randomUUID(), code = randomOtp();
  const hash = await otpHash(challengeId, code, ticketSecret);
  const { error: insertError } = await adminClient.from("admin_otp_challenges").insert({
    id: challengeId, user_id: userId, session_id: sessionId, otp_hash: hash,
    phone_last4: normalized.slice(-4), expires_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
  });
  if (insertError) throw new Error("Could not create Admin OTP challenge.");
  try {
    await sendSms(normalized, code);
  } catch (e) {
    await adminClient.from("admin_otp_challenges").delete().eq("id", challengeId);
    throw e;
  }
  return { challengeId, maskedPhone: "••••••" + normalized.slice(-4) };
}
async function verifyChallenge(
  adminClient: ReturnType<typeof makeClient>,
  challengeId: string,
  userId: string,
  sessionId: string,
  code: string,
  ticketSecret: string,
) {
  if (!/^[0-9]{6}$/.test(code)) throw new Error("Enter the 6-digit SMS OTP.");
  const { data: row, error } = await adminClient.from("admin_otp_challenges").select("*")
    .eq("id", challengeId).eq("user_id", userId).eq("session_id", sessionId).maybeSingle();
  if (error || !row || row.consumed_at || new Date(row.expires_at).getTime() < Date.now() || row.attempts >= 5) {
    throw new Error("OTP expired or invalid. Start Admin login again.");
  }
  const expected = await otpHash(challengeId, code, ticketSecret);
  if (!safeEqual(String(row.otp_hash), expected)) {
    await adminClient.from("admin_otp_challenges").update({ attempts: row.attempts + 1 }).eq("id", challengeId).is("consumed_at", null);
    throw new Error("Incorrect SMS OTP. Please try again.");
  }
  const { data: consumed, error: consumeError } = await adminClient.from("admin_otp_challenges")
    .update({ consumed_at: new Date().toISOString() }).eq("id", challengeId).is("consumed_at", null).select("id").maybeSingle();
  if (consumeError || !consumed) throw new Error("This OTP has already been used. Start Admin login again.");
}
async function getAuthenticatedUser(req: Request, supabaseUrl: string, serviceKey: string) {
  const auth = req.headers.get("Authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "");
  if (!token) throw new Error("Sign in again to continue.");
  const client = makeClient(supabaseUrl, serviceKey);
  const { data, error } = await client.auth.getUser(token);
  if (error || !data.user) throw new Error("Admin session could not be verified.");
  return { token, user: data.user };
}
async function getInvitedAdminPhone(adminClient: ReturnType<typeof makeClient>, user: { id: string; email?: string }) {
  const email = String(user.email || "").toLowerCase();
  if (!email || email === "medifinderindia@gmail.com") throw new Error("Use the Owner Admin login option.");
  const { data: row, error } = await adminClient.from("admins").select("id,email,role,status,auth_user_id,phone")
    .eq("email", email).maybeSingle();
  if (error || !row || row.status !== "active") throw new Error("This is not an active Admin account.");
  if (row.auth_user_id && row.auth_user_id !== user.id) throw new Error("Admin account is linked to a different login.");
  const { data: privatePhone, error: phoneError } = await adminClient.rpc("admin_auth_get_phone", { p_email: email });
  if (phoneError) throw new Error("Could not read the approved Admin phone number.");
  const phone = String(privatePhone || row.phone || "");
  if (!normalizePhone(phone)) throw new Error("No approved phone number is configured for this Admin. Contact the Owner.");
  return { row, phone };
}
async function registerVerifiedAdminSession(accessToken: string, supabaseUrl: string, serviceKey: string) {
  const claims = jwtClaims(accessToken);
  const userId = String(claims.sub || ""), sessionId = String(claims.session_id || "");
  if (!userId || !sessionId) throw new Error("Admin session is missing required claims.");
  // The SMS OTP is verified server-side and consumed once before this grant.
  const adminClient = makeClient(supabaseUrl, serviceKey);
  const { data: authData, error: authError } = await adminClient.auth.getUser(accessToken);
  const user = authData?.user;
  if (authError || !user || user.id !== userId || !user.email_confirmed_at) throw new Error("Verified Admin account could not be confirmed.");
  const { data: row, error: rowError } = await adminClient.from("admins").select("id,email,role,status,auth_user_id")
    .eq("email", String(user.email || "").toLowerCase()).maybeSingle();
  if (rowError || !row || row.status !== "active") throw new Error("This is not an active Admin account.");
  if (String(user.email || "").toLowerCase() === "medifinderindia@gmail.com" && row.role !== "Super Admin") {
    throw new Error("Owner account is not an active Super Admin.");
  }
  if (row.auth_user_id && row.auth_user_id !== userId) throw new Error("Admin account is linked to a different login.");
  const { error: linkError } = await adminClient.from("admins").update({ auth_user_id: userId }).eq("id", row.id);
  if (linkError) throw new Error("Could not link Admin login.");
  const { error: grantError } = await adminClient.from("admin_session_ok").upsert({
    session_id: sessionId, user_id: userId,
    expires_at: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
  }, { onConflict: "session_id" });
  if (grantError) throw new Error("Could not register verified Admin session.");
}
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const ADMIN_SECRET_PASSWORD = Deno.env.get("ADMIN_SECRET_PASSWORD");
  const ADMIN_EMAIL = String(Deno.env.get("ADMIN_EMAIL") || "").toLowerCase();
  const ADMIN_PHONE = Deno.env.get("ADMIN_PHONE") || "";
  const TICKET_SECRET = Deno.env.get("ADMIN_TICKET_SECRET") || ADMIN_SECRET_PASSWORD || "";
  const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
  const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") || "";
  const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!ADMIN_SECRET_PASSWORD || !ADMIN_EMAIL || !TICKET_SECRET || !SUPABASE_URL || !SUPABASE_ANON_KEY || !SERVICE_KEY) {
    return json({ error: "Admin authentication is not fully configured." }, 500);
  }
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || req.headers.get("cf-connecting-ip") || "unknown";
  if (isLocked(ip)) return json({ error: "Too many attempts. Try again later." }, 429);
  let body: { action?: string; password?: string; token?: string; ticket?: string; challengeId?: string; code?: string };
  try { body = await req.json(); } catch { return json({ error: "Invalid request" }, 400); }
  const anonClient = makeClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const adminClient = makeClient(SUPABASE_URL, SERVICE_KEY);
  switch (body.action) {
    case "verify-password": {
      const password = String(body.password || "");
      if (!password || !safeEqual(password, ADMIN_SECRET_PASSWORD)) {
        recordFail(ip); return json({ error: "Incorrect password" }, 401);
      }
      const { error } = await anonClient.auth.signInWithOtp({ email: ADMIN_EMAIL, options: { shouldCreateUser: false } });
      if (error) return json({ error: error.message }, 400);
      clearFails(ip); return json({ ok: true });
    }
    case "verify-email-otp": {
      const token = String(body.token || "").trim();
      if (!/^\d{6,8}$/.test(token)) return json({ error: "Invalid email OTP format." }, 400);
      const { data, error } = await anonClient.auth.verifyOtp({ email: ADMIN_EMAIL, token, type: "email" });
      if (error || !data.session) { recordFail(ip); return json({ error: error?.message || "Email OTP verification failed." }, 401); }
      if (!ADMIN_PHONE) return json({ error: "Owner Admin phone is not configured. Contact support." }, 500);
      const created = await createChallenge(adminClient, data.session.access_token, ADMIN_PHONE, TICKET_SECRET);
      const ticket = await sealTicket({
        at: data.session.access_token, rt: data.session.refresh_token,
        challengeId: created.challengeId, exp: Date.now() + 5 * 60 * 1000,
      }, TICKET_SECRET);
      clearFails(ip);
      return json({ ok: true, needPhone: true, ticket, challengeId: created.challengeId, maskedPhone: created.maskedPhone });
    }
    case "verify-phone-otp": {
      const ticket = await openTicket(String(body.ticket || ""), TICKET_SECRET);
      if (!ticket || !ticket.at || !ticket.challengeId || ticket.challengeId !== body.challengeId) {
        return json({ error: "Admin login expired. Start again." }, 401);
      }
      const claims = jwtClaims(ticket.at);
      try {
        await verifyChallenge(adminClient, String(body.challengeId), String(claims.sub || ""), String(claims.session_id || ""), String(body.code || ""), TICKET_SECRET);
        await registerVerifiedAdminSession(ticket.at, SUPABASE_URL, SERVICE_KEY);
      } catch (e) {
        recordFail(ip); return json({ error: e instanceof Error ? e.message : "SMS OTP verification failed." }, 401);
      }
      clearFails(ip);
      return json({ ok: true, session: { access_token: ticket.at, refresh_token: ticket.rt } });
    }
    case "send-invited-sms-otp": {
      try {
        const auth = await getAuthenticatedUser(req, SUPABASE_URL, SERVICE_KEY);
        const info = await getInvitedAdminPhone(adminClient, auth.user);
        const created = await createChallenge(adminClient, auth.token, info.phone, TICKET_SECRET);
        clearFails(ip);
        return json({ ok: true, challengeId: created.challengeId, maskedPhone: created.maskedPhone });
      } catch (e) {
        recordFail(ip); return json({ error: e instanceof Error ? e.message : "Could not send Admin SMS OTP." }, 401);
      }
    }
    case "verify-invited-sms-otp": {
      try {
        const auth = await getAuthenticatedUser(req, SUPABASE_URL, SERVICE_KEY);
        await getInvitedAdminPhone(adminClient, auth.user);
        const claims = jwtClaims(auth.token);
        await verifyChallenge(adminClient, String(body.challengeId || ""), String(claims.sub || ""), String(claims.session_id || ""), String(body.code || ""), TICKET_SECRET);
        await registerVerifiedAdminSession(auth.token, SUPABASE_URL, SERVICE_KEY);
        clearFails(ip);
        return json({ ok: true });
      } catch (e) {
        recordFail(ip); return json({ error: e instanceof Error ? e.message : "SMS OTP verification failed." }, 401);
      }
    }
    default:
      return json({ error: "Unknown action." }, 400);
  }
});
