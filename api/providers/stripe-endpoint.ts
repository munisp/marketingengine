/**
 * Stripe endpoints. STRIPE_API_BASE_URL overrides the API base (dev: the NewWave Integration Hub simulation) and
 * STRIPE_CHECKOUT_HOSTS lists the hosts a returned Checkout URL may use. Both default to Stripe itself, so without
 * configuration the origin check is exactly as strict as before (https://checkout.stripe.com only).
 */
export function stripeApiBase(env: NodeJS.ProcessEnv = process.env): string {
  return (env.STRIPE_API_BASE_URL?.trim() || "https://api.stripe.com").replace(/\/+$/, "");
}

export function stripeCheckoutHosts(env: NodeJS.ProcessEnv = process.env): string[] {
  const hosts = (env.STRIPE_CHECKOUT_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  return hosts.length ? hosts : ["checkout.stripe.com"];
}

export function isAllowedCheckoutUrl(url: URL, env: NodeJS.ProcessEnv = process.env): boolean {
  return url.protocol === "https:" && stripeCheckoutHosts(env).includes(url.hostname.toLowerCase());
}
