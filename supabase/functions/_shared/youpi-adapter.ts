/**
 * MediFinder India — YouPI checkout adapter (server-side only).
 * Feature is deliberately disabled until host/API credentials, route contract and
 * reconciliation controls are reviewed. Never import this module into browser JS.
 */
export type YoupiAttemptRequest = {
  orderId: string;
  amountPaise: number;
  currency: "INR";
  idempotencyKey: string;
  returnUrl: string;
};

export type YoupiAttemptResponse = {
  paymentId: string;
  checkoutUrl: string;
};

function requiredEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing server configuration: ${name}`);
  return value;
}

export async function createYoupiAttempt(input: YoupiAttemptRequest) {
  if (Deno.env.get("YOUPI_PILOT_ENABLED") !== "true") {
    throw new Error("YouPI pilot is disabled");
  }
  if (!Number.isSafeInteger(input.amountPaise) || input.amountPaise <= 0) {
    throw new Error("Invalid amount in paise");
  }
  if (!/^https:\/\/medifinderindia\.com(?:\/|$)/.test(input.returnUrl)) {
    throw new Error("Return URL is not an approved MediFinder origin");
  }

  const apiBase = requiredEnv("YOUPI_API_URL").replace(/\/$/, "");
  const apiKey = requiredEnv("YOUPI_MERCHANT_API_KEY");
  const merchantId = requiredEnv("YOUPI_MERCHANT_ID");

  // API path/body are intentionally kept behind a server-side adapter.
  // Validate against the deployed YouPI version before enabling the pilot.
  const response = await fetch(`${apiBase}/api/payment/create`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey}`,
      "Idempotency-Key": input.idempotencyKey,
    },
    body: JSON.stringify({
      merchantId,
      amount: input.amountPaise,
      currency: input.currency,
      method: "MANUAL_UPI",
      orderId: input.orderId,
      returnUrl: input.returnUrl,
    }),
  });

  if (!response.ok) {
    throw new Error(`YouPI API returned HTTP ${response.status}`);
  }
  const data = await response.json();
  if (typeof data.paymentId !== "string" || typeof data.checkoutUrl !== "string") {
    throw new Error("Unexpected YouPI response schema; checkout remains unavailable");
  }
  const checkout = new URL(data.checkoutUrl);
  if (checkout.protocol !== "https:") throw new Error("Checkout URL must use HTTPS");
  return { paymentId: data.paymentId, checkoutUrl: checkout.toString() };
}
