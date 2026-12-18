import { describe, expect, it } from "vitest";
import { isAllowedCheckoutUrl, stripeApiBase, stripeCheckoutHosts } from "./stripe-endpoint";

describe("stripe endpoints", () => {
  it("default to Stripe itself", () => {
    expect(stripeApiBase({} as NodeJS.ProcessEnv)).toBe("https://api.stripe.com");
    expect(stripeCheckoutHosts({} as NodeJS.ProcessEnv)).toEqual(["checkout.stripe.com"]);
    expect(isAllowedCheckoutUrl(new URL("https://checkout.stripe.com/c/pay/cs_1"), {} as NodeJS.ProcessEnv)).toBe(true);
    expect(isAllowedCheckoutUrl(new URL("https://evil.example/c/pay/cs_1"), {} as NodeJS.ProcessEnv)).toBe(false);
  });
  it("accept a configured base and checkout host, https only", () => {
    const env = { STRIPE_API_BASE_URL: "http://hub:8090/apps/marketing/stripe/", STRIPE_CHECKOUT_HOSTS: "integrationhub.newfire.app" } as NodeJS.ProcessEnv;
    expect(stripeApiBase(env)).toBe("http://hub:8090/apps/marketing/stripe");
    expect(isAllowedCheckoutUrl(new URL("https://integrationhub.newfire.app/pay/abc"), env)).toBe(true);
    expect(isAllowedCheckoutUrl(new URL("http://integrationhub.newfire.app/pay/abc"), env)).toBe(false);
    expect(isAllowedCheckoutUrl(new URL("https://checkout.stripe.com/c/pay/cs_1"), env)).toBe(false);
  });
});
