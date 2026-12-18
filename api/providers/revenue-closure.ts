import { TRPCError } from "@trpc/server";
import type { Connection } from "@db/pg-schema";
import type { TenantSecret } from "../credential-vault";
import { requestProviderForm, requestProviderJson } from "./http";
import { isAllowedCheckoutUrl, stripeApiBase } from "./stripe-endpoint";

export async function sendStatementEmail(input: {
  secret: TenantSecret;
  from: string;
  recipient: string;
  statementReference: string;
  feeMinor: number;
  currency: string;
  kind: "invoice" | "dunning" | "receipt";
  paymentUrl?: string;
  onExternalCall?: () => void;
}) {
  if (!input.secret.apiKey) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A tenant-owned Resend API key is required" });
  const label = input.kind === "receipt" ? "Receipt" : input.kind === "dunning" ? "Payment reminder" : "Success-fee statement";
  input.onExternalCall?.();
  const result = await requestProviderJson<{ id?: string }>({
    provider: "resend", method: "POST", url: "https://api.resend.com/emails",
    headers: { authorization: `Bearer ${input.secret.apiKey}` },
    body: {
      from: input.from, to: [input.recipient], subject: `${label} ${input.statementReference}`,
      text: `${label}: ${input.statementReference}\nAmount: ${input.feeMinor} minor units ${input.currency}.\n${input.paymentUrl ? `Secure Stripe checkout: ${input.paymentUrl}\n` : ""}Provider acceptance of this email request does not prove delivery, opening, or payment.`,
    },
  });
  if (!result.id) throw new TRPCError({ code: "BAD_GATEWAY", message: "Resend returned no message ID; request acceptance is not recorded" });
  return { providerMessageId: result.id, evidence: { requestAccepted: true, delivered: false, opened: false } };
}

export async function createStripeStatementCheckout(input: {
  connection: Connection;
  secret: TenantSecret;
  statement: { id: number; workspaceId: number; statementReference: string; feeMinor: number; currency: string };
  successUrl: string;
  cancelUrl: string;
  onExternalCall?: () => void;
}) {
  if (!input.secret.apiKey) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A tenant-owned Stripe restricted key is required" });
  if (!Number.isSafeInteger(input.statement.feeMinor) || input.statement.feeMinor <= 0) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only a positive outstanding statement fee can use checkout" });
  const metadata = {
    statement_id: String(input.statement.id),
    statement_reference: input.statement.statementReference,
    workspace_id: String(input.statement.workspaceId),
  };
  const form: Record<string, string> = {
    mode: "payment",
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    client_reference_id: `${input.statement.workspaceId}:${input.statement.id}`,
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": input.statement.currency.toLowerCase(),
    "line_items[0][price_data][unit_amount]": String(input.statement.feeMinor),
    "line_items[0][price_data][product_data][name]": `Success fee ${input.statement.statementReference}`.slice(0, 240),
    "metadata[statement_id]": metadata.statement_id,
    "metadata[statement_reference]": metadata.statement_reference,
    "metadata[workspace_id]": metadata.workspace_id,
    "payment_intent_data[metadata][statement_id]": metadata.statement_id,
    "payment_intent_data[metadata][statement_reference]": metadata.statement_reference,
    "payment_intent_data[metadata][workspace_id]": metadata.workspace_id,
  };
  input.onExternalCall?.();
  const result = await requestProviderForm<{ id?: string; url?: string }>({
    provider: "stripe",
    url: `${stripeApiBase()}/v1/checkout/sessions`,
    headers: { authorization: `Bearer ${input.secret.apiKey}` },
    form,
  });
  if (!result.id || !/^cs_[A-Za-z0-9_]+$/.test(result.id) || !result.url) throw new TRPCError({ code: "BAD_GATEWAY", message: "Stripe did not return a usable Checkout Session ID and URL" });
  const paymentUrl = new URL(result.url);
  if (!isAllowedCheckoutUrl(paymentUrl)) throw new TRPCError({ code: "BAD_GATEWAY", message: "Stripe returned an unexpected checkout origin" });
  return { externalSessionId: result.id, paymentUrl: paymentUrl.toString(), evidence: { requestAccepted: true, paymentCompleted: false } };
}
