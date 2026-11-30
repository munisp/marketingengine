import { createElement, Fragment } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { portugueseMessages } from "../src/lib/locale-messages";
import { localizeNode } from "../src/lib/localize-node";
import { translateMessage } from "../src/lib/locale";

const navigationMessages = [
  "Executive ledger", "Market launchpad", "Revenue assurance", "Campaigns", "Owner returns",
  "Geography", "Creative studio", "SEO & AI content", "Video production", "Engagers & outbound",
  "Permissioned messaging", "Social publishing", "Jev decision gateway", "Approvals", "Data & sources",
  "Dashboards", "Kimi & automations", "Operations & connectors", "Acquisition & CRM", "Workspace settings",
];

describe("European Portuguese interface localization", () => {
  it("translates every primary navigation destination and the guided launch boundary", () => {
    for (const message of navigationMessages) {
      expect(portugueseMessages[message], message).toBeTruthy();
      expect(translateMessage("pt-PT", message)).not.toBe(message);
    }
    expect(translateMessage("pt-PT", "A defensible business claim")).toBe("Uma declaração comercial defensável");
    expect(translateMessage("pt-PT", "Attribution, not incrementality")).toBe("Atribuição, não incrementalidade");
    expect(translateMessage("pt-PT", "Activate your {{category}} workspace", { category: "premium transport" })).toBe("Ativar o espaço de trabalho de premium transport");
    expect(translateMessage("pt-PT", "Recorded {{currency}} sales", { currency: "EUR" })).toBe("Vendas EUR registadas");
  });

  it("preserves whitespace, English copy, and an explicit English fallback", () => {
    expect(translateMessage("pt-PT", "  Campaigns ")).toBe("  Campanhas ");
    expect(translateMessage("en", "Campaigns")).toBe("Campaigns");
    expect(translateMessage("pt-PT", "Provider-specific diagnostic not in the interface catalog")).toBe("Provider-specific diagnostic not in the interface catalog");
    expect(translateMessage("pt-PT", "   ")).toBe("   ");
  });

  it("translates host copy and accessible attributes without touching opted-out evidence or code", () => {
    const localized = localizeNode(
      createElement("div", { "aria-label": "Open navigation" },
        createElement("span", null, "Executive ledger"),
        createElement("strong", { translate: "no" }, "Revenue assurance"),
        createElement("code", null, "paid"),
        createElement("input", { placeholder: "Customer name" }),
      ),
      message => translateMessage("pt-PT", message),
    );
    const html = renderToStaticMarkup(localized);
    expect(html).toContain('aria-label="Abrir navegação"');
    expect(html).toContain("Resumo executivo");
    expect(html).toContain('<strong translate="no">Revenue assurance</strong>');
    expect(html).toContain("<code>paid</code>");
    expect(html).toContain('placeholder="Nome do cliente"');
  });

  it("rebuilds translated fragments without passing host-only props", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const localized = localizeNode(
        createElement(Fragment, null, createElement("span", null, "Campaigns")),
        message => translateMessage("pt-PT", message),
      );
      expect(renderToStaticMarkup(localized)).toBe("<span>Campanhas</span>");
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });
});
