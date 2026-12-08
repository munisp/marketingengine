import { describe, expect, it } from "vitest";
import { fitWords, flyerLayout, inkOn, luminance, pictureSize } from "./providers/local-media";

describe("AI picture size", () => {
  it("asks for about one megapixel in multiples of 16, keeping the frame's shape", () => {
    for (const [w, h] of [[1080, 1920], [1080, 1080], [1080, 1350], [1080, 950]] as const) {
      const [pw, ph] = pictureSize(w, h);
      expect(pw % 16).toBe(0);
      expect(ph % 16).toBe(0);
      expect(pw * ph).toBeGreaterThan(900_000);
      expect(pw * ph).toBeLessThan(1_200_000);
      expect(Math.abs(pw / ph - w / h)).toBeLessThan(0.05);
    }
  });
});

describe("flyer colours", () => {
  it("puts white text on dark brand colours and dark text on light ones", () => {
    expect(inkOn("#1F3A2D")).toBe("#FFFFFF");
    expect(inkOn("#102A43")).toBe("#FFFFFF");
    expect(inkOn("#F4B942")).toBe("#15181C");
    expect(inkOn("#D3BA7A")).toBe("#15181C");
    expect(luminance("#000000")).toBe(0);
    expect(luminance("#FFFFFF")).toBeCloseTo(1);
  });
});

describe("flyer layout", () => {
  const long = "Sell where your customers already chat, take payment by link and prove every delivery with a PIN and a photo";
  for (const aspectRatio of ["1:1", "4:5", "9:16"] as const) {
    it(`keeps text inside the panel and above the button (${aspectRatio})`, () => {
      const layout = flyerLayout({ aspectRatio, headline: long, body: long + ". " + long });
      expect(layout.labelY).toBeGreaterThan(layout.pictureHeight);
      const bodyLines = layout.body.split("\n").length;
      const bodyBottom = layout.bodyY + bodyLines * Math.round(layout.sizes.body * 1.28);
      expect(bodyBottom).toBeLessThan(layout.buttonY);
      expect(layout.linkY).toBeLessThan(layout.height);
      expect(layout.headline.split("\n").length).toBeLessThanOrEqual(4);
    });
  }
  it("never cuts the supporting line short: it fits whole or is left out", () => {
    for (const aspectRatio of ["1:1", "4:5", "9:16"] as const) {
      const layout = flyerLayout({ aspectRatio, headline: "Keep chatting, let OAK handle the rest.", body: long + ". " + long + ". " + long });
      expect(layout.body.endsWith("…")).toBe(false);
    }
    expect(flyerLayout({ aspectRatio: "1:1", headline: "Short headline", body: "Customers order and pay in the chat." }).body).not.toBe("");
  });
  it("leaves the supporting line out when it is empty", () => {
    expect(flyerLayout({ aspectRatio: "1:1", headline: "Open your shop", body: "" }).body).toBe("");
  });
});

describe("long words", () => {
  it("shrinks text so a long web address fits on one line", () => {
    const size = fitWords("Open your shop at https://kampusforce.newfire.app", 1080, 76);
    expect(size).toBeLessThan(76);
    expect("https://kampusforce.newfire.app".length * size * 0.66).toBeLessThanOrEqual(1080 * 0.84);
    expect(fitWords("Become a Campus Rep: kampusforce.newfire.app", 1080, 76)).toBeLessThan(76);
    expect(fitWords("Open your shop", 1080, 76)).toBe(76);
  });
});
