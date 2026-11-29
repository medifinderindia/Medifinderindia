/**
 * MediFinder India — YouPI checkout adapter (server-side only).
 * Implements the documented YouPI-PG REST contract. Keep disabled until gateway
 * URL, merchant UUID/key and return-origin allowlist are configured and verified.
 * Never import this module into browser JS.
 */
export type YoupiAttemptRequest = {
  orderId: string;
  amountPaise: number;
  currency: "INR";
  idempotencyKey: string;
  returnUrl: string;
};

export type YoupiAttemptResponse = { paymentId: string; checkoutUrl: string };

function requiredEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing server configuration: ${name}`);
  return value;
}

export async function createYoupiAttempt(input: YoupiAttemptRequest) {
  if (Deno.env.get("YOUPI_PILOT_ENABLED") !== "true") throw new Error("YouPI pilot is disabled");
  if (!Number.isSafeInteger(input.amountPaise) || input.amountPaise <= 0) throw new Error("Invalid amount in paise");
  let returnUrl: URL;
  try { returnUrl = new URL(input.returnUrl); } catch { throw new Error("Invalid return URL"); }
  if (returnUrl.protocol !== "https:" || !["medifinderindia.com", "www.medifinderindia.com"].includes(returnUrl.hostname)) {
    throw new Error("Return URL is not an approved MediFinder origin");
  }

  const apiBase = requiredEnv("YOUPI_API_URL").replace(/\\/$/, "");
  const merchantKey = requiredEnv("YOUPI_MERCHANT_API_KEY");
  const merchantId = requiredEnv("YOUPI_MERCHANT_ID");
  const amountRupees = (input.amountPaise / 100).toFixed(2);

  // Documented endpoint: POST /api/v1/payments; amount is INR decimal, not paise.
  const response = await fetch(`${apiBase}/api/v1/payments`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Merchant-Id": merchantId,
      "X-Merchant-Key": merchantKey,
      "Idempotency-Key": input.idempotencyKey,
    },
    body: JSON.stringify({
      orderId: input.orderId,
      amount: amountRupees,
      currency: input.currency,
      method: "MANUAL_UPI",
      returnUrl: returnUrl.toString(),
    }),
  });
  if (!response.ok) throw new Error(`YouPI API returned HTTP ${response.status}`);
  const data = await response.json();
  if (typeof data.paymentId !== "string" || typeof data.checkoutUrl !== "string" || data.orderId !== input.orderId) {
    throw new Error("Unexpected YouPI response schema; checkout unavailable");
  }
  const checkout = new URL(data.checkoutUrl);
  if (checkout.protocol !== "https:") throw new Error("Checkout URL must use HTTPS");
  return { paymentId: data.paymentId, checkoutUrl: checkout.toString() };
}
