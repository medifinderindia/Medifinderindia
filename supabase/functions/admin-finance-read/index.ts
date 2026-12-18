import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization,content-type,apikey,x-client-info",
  "Access-Control-Allow-Methods": "POST,OPTIONS",
};
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
const env = (name: string) => {
  const value = Deno.env.get(name);
  if (!value) throw new Error(name + " is not configured");
  return value;
};

async function readAll(client: ReturnType<typeof createClient>, table: string, columns: string) {
  const rows: Record<string, unknown>[] = [];
  const pageSize = 500;
  for (let page = 0; page <= 100; page++) {
    const from = page * pageSize;
    const { data, error } = await client
      .from(table)
      .select(columns)
      .order("created_at", { ascending: false })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(table + ": " + error.message);
    const batch = (data || []) as Record<string, unknown>[];
    rows.push(...batch);
    if (batch.length < pageSize) return rows;
  }
  throw new Error(table + " exceeded the safe 50,000-row finance scan limit");
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response(null, { headers: cors });
  if (request.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const authorization = request.headers.get("Authorization") || "";
    if (!authorization.startsWith("Bearer ")) return json({ error: "Admin sign-in required" }, 401);

    const url = env("SUPABASE_URL");
    const anonKey = env("SUPABASE_ANON_KEY");
    const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
    const userClient = createClient(url, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: userData, error: userError } = await userClient.auth.getUser();
    if (userError || !userData.user) return json({ error: "Admin sign-in required" }, 401);

    // Authorization is evaluated in the caller's JWT context; service role is used only after this check.
    const { data: allowed, error: permissionError } = await userClient.rpc("admin_can", {
      p_capability: "finance.read",
    });
    if (permissionError || allowed !== true) return json({ error: "Finance read permission required" }, 403);

    const admin = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const [medicinePayments, servicePayments] = await Promise.all([
      readAll(
        admin,
        "gateway_payment_drafts",
        "id,user_id,order_id,amount,gateway_amount,status,gateway_order_id,utr,upi_intent,verified_at,expires_at,created_at,checkout_started_at",
      ),
      readAll(
        admin,
        "service_payment_drafts",
        "id,user_id,service_type,payment_method,amount,currency,status,gateway_order_id,gateway_amount,utr,verified_at,expires_at,booking_id,created_at,updated_at",
      ),
    ]);

    return json({
      ok: true,
      fetched_at: new Date().toISOString(),
      gateway_payment_drafts: medicinePayments,
      service_payment_drafts: servicePayments,
    });
  } catch (error) {
    console.error("admin-finance-read failed", error);
    return json({ error: error instanceof Error ? error.message : "Finance read failed" }, 500);
  }
});
