import { describe, it, expect } from "vitest";
import { parseSourcesFromLibraryHtml, extractArticleMarkdown } from "../src/tools/library.js";
import { buildFixture } from "./fixtures/library-rsc.js";

describe("parseSourcesFromLibraryHtml", () => {
  it("extracts owned books, derives slug from relativePath, dedupes duplicate emissions", () => {
    const html = buildFixture([
      { name: "Player's Handbook (2024)", relativePath: "/sources/dnd/phb-2024", isOwned: true, isSharedWithMe: false },
      { name: "Curse of Strahd",           relativePath: "/sources/dnd/cos",      isOwned: false, isSharedWithMe: false },
      { name: "Tasha's Cauldron of Everything", relativePath: "/sources/dnd/tce", isOwned: false, isSharedWithMe: true },
    ]);

    const books = parseSourcesFromLibraryHtml(html);
    expect(books).toEqual([
      { title: "Player's Handbook (2024)",       slug: "dnd/phb-2024", ownership: "Owned" },
      { title: "Tasha's Cauldron of Everything", slug: "dnd/tce",      ownership: "Shared with you" },
    ]);
  });

  it("marks books owned AND shared with the combined ownership label", () => {
    const html = buildFixture([
      { name: "Player's Handbook (2024)", relativePath: "/sources/dnd/phb-2024", isOwned: true, isSharedWithMe: true },
    ]);
    expect(parseSourcesFromLibraryHtml(html)[0].ownership).toBe("Owned, Shared");
  });

  it("returns [] when the HTML has no sources payload", () => {
    expect(parseSourcesFromLibraryHtml("<html><body>no rsc here</body></html>")).toEqual([]);
  });

  it("skips entries with missing name or non-sources relativePath", () => {
    const html = buildFixture([
      { name: "",                  relativePath: "/sources/dnd/blank", isOwned: true },
      { name: "Outside Library",   relativePath: "/marketplace/foo",   isOwned: true },
      { name: "Valid",             relativePath: "/sources/dnd/v",     isOwned: true },
    ]);
    const books = parseSourcesFromLibraryHtml(html);
    expect(books).toEqual([
      { title: "Outside Library", slug: "", ownership: "Owned" }, // empty-slug entry kept
      { title: "Valid",           slug: "dnd/v", ownership: "Owned" },
    ]);
  });
});

describe("extractArticleMarkdown", () => {
  it("maps heading/paragraph/list/inline tags to markdown and strips chrome", () => {
    const html = `
      <html><body>
        <nav>NAV</nav>
        <header>HEAD</header>
        <article>
          <h1>The Basics</h1>
          <p>D&amp;D is <strong>a game</strong> in which <em>you</em> tell a story.</p>
          <h2>What Does a DM Do?</h2>
          <p>The DM plays many roles:</p>
          <ul><li>Actor</li><li>Director</li></ul>
          <hr/>
          <h3>DM Tips</h3>
          <p>Keep notes.</p>
        </article>
        <footer>FOOT</footer>
        <script>tracking()</script>
      </body></html>
    `;

    const md = extractArticleMarkdown(html);
    expect(md).toContain("## The Basics");
    expect(md).toContain("D&D is **a game** in which _you_ tell a story.");
    expect(md).toContain("## What Does a DM Do?");
    expect(md).toContain("- Actor");
    expect(md).toContain("- Director");
    expect(md).toContain("---");
    expect(md).toContain("### DM Tips");
    expect(md).toContain("Keep notes.");
    // Chrome and scripts must be gone
    expect(md).not.toContain("NAV");
    expect(md).not.toContain("HEAD");
    expect(md).not.toContain("FOOT");
    expect(md).not.toContain("tracking()");
  });

  it("falls back to .content-container then body when <article> is absent", () => {
    const html = `<html><body><div class="content-container"><p>fallback body</p></div></body></html>`;
    expect(extractArticleMarkdown(html)).toContain("fallback body");
    expect(extractArticleMarkdown("<html><body><p>just body</p></body></html>")).toContain("just body");
  });

  it("flattens tables to a [Table] placeholder", () => {
    const html = `<article><table><tr><td>cell A</td><td>cell B</td></tr></table></article>`;
    expect(extractArticleMarkdown(html)).toMatch(/\[Table\][\s\S]*cell A[\s\S]*cell B/);
  });

  it("returns empty string for HTML with no usable root", () => {
    expect(extractArticleMarkdown("")).toBe("");
  });
  it("collapses runs of blank lines to one (B14)", () => {
    const html = "<article><h2>Intro</h2><p>One</p><p></p><p>  </p><p>Two</p><ul><li>a</li></ul><p>Three</p></article>";
    expect(extractArticleMarkdown(html)).toBe("## Intro\n\nOne\n\nTwo\n\n- a\n\nThree");
  });
  it("collapses CRLF and U+2028 runs between blocks like plain newlines (deferred minor 2026-11-19)", () => {
    expect(extractArticleMarkdown("<article><p>A</p>\r\n\r\n\r\n<p>B</p></article>")).toBe("A\n\nB");
    expect(extractArticleMarkdown("<article><p>A\r\n\r\n\r\nB</p></article>")).toBe("A\n\nB");
    expect(extractArticleMarkdown("<article><p>A</p>\u2028\u2028\u2028<p>B</p></article>")).toBe("A\n\nB");
  });
  it("reads U+2028 and U+2029 inside a paragraph as newlines, like CRLF (cc)", () => {
    expect(extractArticleMarkdown("<article><p>A\u2028\u2028\u2028B</p></article>")).toBe("A\n\nB");
    expect(extractArticleMarkdown("<article><p>A\u2028B</p></article>")).toBe("A\nB");
    expect(extractArticleMarkdown("<article><p>A\u2029\u2029B</p></article>")).toBe("A\n\nB");
    expect(extractArticleMarkdown("<article><p>A \u2028 B</p></article>")).not.toMatch(/[\u2028\u2029]/);
  });
  it("treats whitespace-only lines, non-breaking spaces included, as blank", () => {
    const html = "<article><p>A</p><div>&nbsp; </div><div>\t</div><p>B</p></article>";
    expect(extractArticleMarkdown(html)).not.toMatch(/\n{3,}/);
    expect(extractArticleMarkdown(html)).toMatch(/^A\n\nB$/);
  });
  // Selector semantics pinned when cheerio (and its CSS engine) was replaced by plain predicates.
  it("matches chrome classes as whole, case-sensitive tokens", () => {
    const html = `<article><div class="x\tsidebar\ny">gone</div><div class="Sidebar">kept-case</div>` +
      `<div class="sidebar-x">kept-prefix</div><div class="breadcrumb ad-container">gone2</div><p>body</p></article>`;
    const md = extractArticleMarkdown(html);
    expect(md).not.toContain("gone");
    expect(md).toContain("kept-case");
    expect(md).toContain("kept-prefix");
    expect(md).toContain("body");
  });
  it("removes chrome before picking the root, so an article inside an aside is not the root", () => {
    expect(extractArticleMarkdown("<aside><article>inside aside</article></aside><main>main wins</main>")).toBe("main wins");
    expect(extractArticleMarkdown(`<article class="toc">toc</article><div class="content-container">cc</div>`)).toBe("cc");
  });
  it("takes the first root candidate in document order, by preference", () => {
    expect(extractArticleMarkdown(`<div class="p-content">p</div><div class="content-container">cc</div>`)).toBe("cc");
    expect(extractArticleMarkdown("<main><article>one</article></main><article>two</article>")).toBe("one");
    expect(extractArticleMarkdown("<ARTICLE><P>Upper</P></ARTICLE><p>outside</p>")).toBe("Upper");
  });
  it("parses as a browser does: implied body, <p> closed by a block, inert <template> content", () => {
    expect(extractArticleMarkdown("plain text")).toBe("plain text");
    expect(extractArticleMarkdown("<article><p>para<div>block</div>after</p></article>")).toBe("para\nblockafter");
    expect(extractArticleMarkdown("<template><article>in template</article></template><p>body</p>")).toBe("body");
  });
  it("keeps a single blank line and single newlines as they are", () => {
    expect(extractArticleMarkdown("<article><p>A</p><p>B</p></article>")).toBe("A\n\nB");
    expect(extractArticleMarkdown("<article><p>A<br>B</p></article>")).toBe("A\nB");
  });
});
