import { describe, it, expect, vi, afterEach } from "vitest";
import { navigate, getCurrentPageContent } from "../src/tools/navigate.js";

/**
 * navigate-page-text.test.ts — reading a page's text never changes the live
 * page. The read used to delete every nav, footer and ad element from the
 * document, so a control inside one (the character builder's footer
 * "Confirm") was gone for a later ddb_interact (found in the lukasadam fork,
 * c5d6d77). Those elements are now hidden only while their text is read, by a
 * constructed stylesheet that is adopted and then dropped, and the page's own
 * <style> sheets (which the old read also removed) are switched off for the
 * read, so the reply stays the same and nothing is removed. The page side runs
 * here against a stub document, from its source text as Playwright sends it;
 * the rendered result was checked in a real Chrome (history.md, 2026-12-03).
 */
type Ctx = Parameters<typeof navigate>[0];
const URL_ = "https://www.dndbeyond.com/characters/1/builder/species/choose";

class FakeSheet { text = ""; replaceSync(t: string) { this.text = t; } }

interface During { adopted: FakeSheet[]; styleOn: boolean; styleOff: boolean }

function stubPage(opts: { onlyMainInNav?: boolean; readThrows?: boolean } = {}) {
  const removed: string[] = [];
  const original = [new FakeSheet()];
  const seenDuringRead: During[] = [];
  // The page's <style> elements: one on, one the page itself switched off, one without a sheet.
  const styleOn = { disabled: false };
  const styleOff = { disabled: true };
  const styles = [{ sheet: styleOn }, { sheet: styleOff }, { sheet: null }];
  const el = (name: string, text: string, ancestorOf?: string) => ({
    name,
    remove: () => { removed.push(name); },
    closest: (sel: string) => (ancestorOf && sel.split(",").map(s => s.trim()).includes(ancestorOf) ? {} : null),
    get innerText() {
      seenDuringRead.push({ adopted: [...doc.adoptedStyleSheets as FakeSheet[]], styleOn: styleOn.disabled, styleOff: styleOff.disabled });
      if (opts.readThrows) throw new Error("layout failed");
      return text;
    },
  });
  const footer = el("footer", "Confirm");
  const navArticle = el("article in nav", "Menu", "nav");
  const main = el("main", "Choose a species");
  const doc = {
    adoptedStyleSheets: original as unknown[],
    body: el("body", "Body text"),
    querySelector: (sel: string) => (sel.includes("main") ? navArticle : null),
    querySelectorAll: (sel: string) =>
      sel === "style" ? styles
      : sel.includes("footer") ? [footer]
      : sel.includes("main") ? (opts.onlyMainInNav ? [navArticle] : [navArticle, main])
      : [],
  };
  vi.stubGlobal("document", doc);
  vi.stubGlobal("CSSStyleSheet", FakeSheet);
  const page = {
    url: () => URL_,
    goto: async () => {},
    waitForLoadState: async () => {},
    // As Playwright does: the function travels as source text, so it may not
    // use anything from its module (a helper, an import, a bundler's __name).
    evaluate: async (fn: (arg: unknown) => unknown, arg: unknown) =>
      (new Function(`return (${fn.toString()})`)() as (a: unknown) => unknown)(arg),
  };
  const context = { pages: () => [page], newPage: async () => page, route: async () => {} } as unknown as Ctx;
  return { context, removed, original, doc, seenDuringRead, styleOn, styleOff };
}

afterEach(() => { vi.unstubAllGlobals(); });

describe.each([
  ["ddb_navigate", (c: Ctx) => navigate(c, URL_)],
  ["ddb_get_page", (c: Ctx) => getCurrentPageContent(c)],
] as const)("%s reads the page without changing it", (_name, read) => {
  it("removes no element, so a footer control stays for ddb_interact", async () => {
    const { context, removed } = stubPage();
    await read(context);
    expect(removed).toEqual([]);
  });

  it("hides nav, footer and ads only while reading, then restores the page's own stylesheets exactly", async () => {
    const { context, original, doc, seenDuringRead } = stubPage();
    const out = await read(context);
    expect(out).toContain("Choose a species");
    // During the read, one extra sheet hides the excluded elements, in a
    // cascade layer (a page's unlayered !important rule can't outrank it).
    expect(seenDuringRead).toHaveLength(1);
    const [{ adopted }] = seenDuringRead;
    expect(adopted.slice(0, original.length)).toEqual(original);
    expect(adopted).toHaveLength(original.length + 1);
    expect(adopted.at(-1)!.text).toMatch(/^@layer \S+ \{.*nav.*footer.*\.ad-container.*display: none !important/s);
    // Afterwards the page has exactly the stylesheets it had.
    expect(doc.adoptedStyleSheets).toEqual(original);
  });

  it("switches the page's own <style> sheets off for the read, as removing them did, and back on after", async () => {
    const { context, seenDuringRead, styleOn, styleOff } = stubPage();
    await read(context);
    expect(seenDuringRead[0]).toMatchObject({ styleOn: true, styleOff: true });
    expect(styleOn.disabled).toBe(false);
    // One the page had switched off itself stays off.
    expect(styleOff.disabled).toBe(true);
  });

  it("restores the page when the read throws, so nothing stays hidden", async () => {
    const { context, original, doc, styleOn } = stubPage({ readThrows: true });
    await expect(read(context)).rejects.toThrow("layout failed");
    expect(doc.adoptedStyleSheets).toEqual(original);
    expect(styleOn.disabled).toBe(false);
  });

  it("with no main area outside the hidden elements, reads the body", async () => {
    const { context, seenDuringRead } = stubPage({ onlyMainInNav: true });
    const out = await read(context);
    expect(out).toContain("Body text");
    expect(out).not.toContain("Menu");
    expect(seenDuringRead[0].adopted).toHaveLength(2);
  });

  it("never picks a main area inside an excluded element (as when those were deleted first)", async () => {
    const { context } = stubPage();
    const out = await read(context);
    expect(out).not.toContain("Menu");
  });
});
