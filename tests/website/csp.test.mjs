// Guards CSP compliance, the vaccine due-date calculator, mobile nav scoping,
// above-the-fold hero image loading, and script.js defensive/bfcache behavior.
// Run: node --test "tests/website/*.test.mjs" (CI: "Website & tooling tests").

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";

import { SITE, htmlFiles } from "../../tools/bump-asset-versions.mjs";

const ALLOWED_INLINE_SCRIPT_TYPES = new Set(["application/ld+json", "application/json"]);

function stripComments(html) {
  return html.replace(/<!--[\s\S]*?-->/g, "");
}

function parseAttributes(attrText) {
  const attrs = new Map();
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const m of attrText.matchAll(re)) {
    const name = m[1].toLowerCase();
    const value = m[2] ?? m[3] ?? m[4] ?? "";
    attrs.set(name, value);
  }
  return attrs;
}

function findInlineScriptViolations(html) {
  const clean = stripComments(html);
  const violations = [];
  for (const m of clean.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = parseAttributes(m[1]);
    const body = m[2];
    const hasSrc = attrs.has("src") && attrs.get("src").trim().length > 0;
    if (hasSrc) continue;

    const type = (attrs.get("type") || "").trim().toLowerCase();
    if (!ALLOWED_INLINE_SCRIPT_TYPES.has(type)) {
      violations.push(`executable inline <script${m[1]}>`);
      continue;
    }
    try {
      JSON.parse(body);
    } catch (err) {
      violations.push(`invalid JSON in <script type="${type}">: ${err.message}`);
    }
  }
  return violations;
}

function findInlineHandlerViolations(html) {
  // Strip comments and raw-text elements so we inspect real HTML element tags only.
  const clean = stripComments(html).replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  const violations = [];
  for (const m of clean.matchAll(/<([a-z][a-z0-9:-]*)\b([^>]*?)>/gi)) {
    const tag = m[1];
    const attrs = parseAttributes(m[2]);
    for (const attr of attrs.keys()) {
      if (/^on[a-z]+$/i.test(attr)) {
        violations.push(`<${tag}> has inline event handler "${attr}"`);
      }
    }
  }
  return violations;
}

describe("CSP compliance across every HTML page", () => {
  const pages = htmlFiles();

  test("discovers all website HTML pages", () => {
    assert.ok(pages.length >= 11, `expected at least 11 HTML pages, found ${pages.length}`);
  });

  test("zero executable inline <script> tags across website/", () => {
    const problems = [];
    for (const page of pages) {
      const html = readFileSync(page, "utf8");
      for (const v of findInlineScriptViolations(html)) {
        problems.push(`${relative(SITE, page)}: ${v}`);
      }
    }
    assert.deepEqual(problems, []);
  });

  test("zero inline on*= event handlers across website/", () => {
    const problems = [];
    for (const page of pages) {
      const html = readFileSync(page, "utf8");
      for (const v of findInlineHandlerViolations(html)) {
        problems.push(`${relative(SITE, page)}: ${v}`);
      }
    }
    assert.deepEqual(problems, []);
  });

  test("scanner catches executable inline scripts and inline event handlers", () => {
    assert.equal(findInlineScriptViolations("<script>alert(1)</script>").length, 1);
    assert.equal(findInlineScriptViolations('<script type="text/javascript">x()</script>').length, 1);
    assert.equal(findInlineScriptViolations('<script type="application/json">{"ok":true}</script>').length, 0);
    assert.equal(findInlineScriptViolations('<script type="application/ld+json">{bad</script>').length, 1);
    assert.equal(findInlineHandlerViolations('<button onclick="go()">Go</button>').length, 1);
    assert.equal(findInlineHandlerViolations("<img src=/a.png onerror=x()>").length, 1);
    assert.equal(findInlineHandlerViolations('<a href="/" data-cookie-settings>Cookie settings</a>').length, 0);
  });
});

// Minimal DOM mock for testing browser scripts under Node without dependencies.
function makeElement(tag) {
  const listeners = new Map();
  const children = [];
  const classes = new Set();
  const attrs = new Map();
  const el = {
    tagName: tag.toUpperCase(),
    className: "",
    style: {},
    dataset: {},
    disabled: false,
    value: "",
    _text: "",
    children,
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, force) => {
        const next = force === undefined ? !classes.has(c) : Boolean(force);
        if (next) classes.add(c);
        else classes.delete(c);
        return next;
      },
    },
    get textContent() {
      if (children.length === 0) return this._text;
      return children.map((c) => c.textContent).join("");
    },
    set textContent(v) {
      this._text = String(v);
      children.length = 0;
    },
    appendChild(child) {
      children.push(child);
      return child;
    },
    cloneNode() {
      const copy = makeElement(tag);
      copy.className = el.className;
      copy._text = el._text;
      for (const [k, v] of attrs) copy.setAttribute(k, v);
      return copy;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) || []) fn(event);
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    focus() { el._focused = true; },
    scrollIntoView() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  return el;
}

describe("vaccine-calculator.js across EN, FR, ES", () => {
  const calcSource = readFileSync(`${SITE}vaccine-calculator.js`, "utf8");
  const pages = [
    { file: "vaccine-schedule/index.html", dogFirst: "DHPP #1", catFirst: "FVRCP #1", pastMarker: "likely done" },
    { file: "fr/vaccine-schedule/index.html", dogFirst: "CHPPi n°\u00a01", catFirst: "Typhus-coryza (RCP) n°\u00a01", pastMarker: "probablement déjà fait" },
    { file: "es/vaccine-schedule/index.html", dogFirst: "Polivalente (DHPPi), 1.ª dosis", catFirst: "Trivalente felina, 1.ª dosis", pastMarker: "seguramente ya puesta" },
  ];

  for (const { file, dogFirst, catFirst, pastMarker } of pages) {
    test(`${file}: loads external calculator and renders dog/cat schedules from #vx-config`, () => {
      const html = readFileSync(`${SITE}${file}`, "utf8");
      assert.match(html, /<script src="\/vaccine-calculator\.js\?v=[0-9a-f]{10}" defer><\/script>/);

      const configMatch = html.match(/<script type="application\/json" id="vx-config">([\s\S]*?)<\/script>/);
      assert.ok(configMatch, `${file} missing #vx-config`);
      const config = JSON.parse(configMatch[1]);
      assert.equal(config.schedules.dog.length, 5);
      assert.equal(config.schedules.cat.length, 5);

      const species = makeElement("select");
      species.value = "dog";
      const dob = makeElement("input");
      const out = makeElement("div");
      const configEl = makeElement("script");
      configEl.textContent = configMatch[1];

      const byId = { "vx-species": species, "vx-dob": dob, "vx-results": out, "vx-config": configEl };
      const document = {
        getElementById: (id) => byId[id] || null,
        createElement: (tag) => makeElement(tag),
      };

      vm.runInNewContext(calcSource, { document, Intl, Date, Array, isNaN });

      // Past birth date -> all 5 doses marked past + note paragraph
      dob.value = "2020-01-01";
      dob.dispatch("input");
      assert.equal(out.children.length, 6);
      assert.ok(out.children[0].textContent.includes(dogFirst));
      assert.ok(out.children[0].children[1].className.includes("past"));
      assert.ok(out.children[0].children[1].textContent.includes(pastMarker));
      assert.equal(out.children[5].textContent, config.note);

      // Switch to cat + future birth date -> none marked past
      species.value = "cat";
      dob.value = "2099-06-01";
      species.dispatch("change");
      assert.equal(out.children.length, 6);
      assert.ok(out.children[0].textContent.includes(catFirst));
      assert.equal(out.children[0].children[1].className, "vx-date");
      assert.ok(!out.children[0].children[1].textContent.includes(pastMarker));
    });
  }
});

describe("mobile nav CSS scoping and hero image loading", () => {
  test("style.css scopes mobile nav rules to #primary-nav and compacts 320px header + footer targets", () => {
    const css = readFileSync(`${SITE}style.css`, "utf8");
    assert.match(css, /\.site-header\s+#primary-nav\s*\{/);
    assert.match(css, /\.site-header\.nav-open\s+#primary-nav\s*\{/);
    assert.doesNotMatch(css, /\.site-header(?:\.nav-open)?\s+nav\b/);
    assert.match(css, /@media\s*\(max-width:\s*390px\)/);
    assert.match(css, /\.site-header\.nav-open\s+\.lang-switch-drawer\s*\{/);
    assert.match(css, /\.site-footer\s+\.nav-links\s+a,\s*\n\.lang-switch-footer\s+a\s*\{[^}]*min-height:\s*36px/);
    assert.match(css, /\.hero-copy[^{]*\{[^}]*min-width:\s*0/);
    assert.match(css, /\.site-header\s*\{[^}]*background:\s*var\(--paper\)/);
    assert.match(css, /\.site-header\.nav-open\s+#primary-nav\s*\{[^}]*overflow-y:\s*auto/);
  });

  test("hero H1 contains no &nbsp; and vaccine tables adapt cleanly at <=480px across EN, FR, ES", () => {
    for (const file of ["index.html", "fr/index.html", "es/index.html"]) {
      const html = readFileSync(`${SITE}${file}`, "utf8");
      const h1 = html.match(/<h1 id="hero-title">([\s\S]*?)<\/h1>/);
      assert.ok(h1, `${file} missing #hero-title`);
      assert.doesNotMatch(h1[1], /&nbsp;|&#160;|&#xa0;|\u00a0/i, `${file} hero H1 must not chain words with non-breaking spaces (overflows 320px)`);
    }
    for (const file of ["vaccine-schedule/index.html", "fr/vaccine-schedule/index.html", "es/vaccine-schedule/index.html"]) {
      const html = readFileSync(`${SITE}${file}`, "utf8");
      assert.match(html, /@media\s*\(max-width:\s*700px\)\s*\{\s*\.vx-row\s*\{[^}]*flex-direction:\s*column[^}]*\}\s*\.vx-date\s*\{[^}]*white-space:\s*normal/);
      assert.match(html, /@media\s*\(max-width:\s*480px\)\s*\{\s*table\.vx-table\s*\{[^}]*table-layout:\s*fixed/);
    }
  });

  test("_headers CSP keeps script-src free of unsafe-inline and unconsented third-party analytics", () => {
    const headers = readFileSync(`${SITE}_headers`, "utf8");
    const cspLine = headers.split(/\r?\n/).find((l) => l.includes("Content-Security-Policy:"));
    assert.ok(cspLine, "missing Content-Security-Policy header");
    const scriptSrc = cspLine.match(/script-src\s+([^;]+)/)?.[1] || "";
    assert.ok(!scriptSrc.includes("unsafe-inline"));
    assert.ok(!cspLine.includes("cloudflareinsights.com"), "privacy policy promises opt-in GA only");
  });

  test("above-the-fold hero phone mockup is not lazy-loaded on EN, FR, ES", () => {
    for (const file of ["index.html", "fr/index.html", "es/index.html"]) {
      const html = readFileSync(`${SITE}${file}`, "utf8");
      const phoneHero = html.match(/<div class="phone phone-hero">[\s\S]*?<\/div>\s*<\/div>/);
      assert.ok(phoneHero, `${file} missing .phone-hero`);
      assert.doesNotMatch(phoneHero[0], /loading\s*=\s*["']?lazy/i, `${file} hero phone image should not be lazy-loaded`);
    }
  });

  test("hero scenario switcher has localized accessible tablists, linked tabpanel, safe centering, and no-JS/reduced-motion CSS", () => {
    const expected = [
      { file: "index.html", tabs: ["Today", "Vaccines", "Weight", "Community"] },
      { file: "fr/index.html", tabs: ["Aujourd'hui", "Vaccins", "Poids", "Communauté"] },
      { file: "es/index.html", tabs: ["Hoy", "Vacunas", "Peso", "Comunidad"] },
    ];
    for (const { file, tabs } of expected) {
      const html = readFileSync(`${SITE}${file}`, "utf8");
      assert.match(html, /class="phone-frame" id="hero-phone-panel" role="tabpanel" aria-labelledby="hero-tab-today"/);
      const block = html.match(/<div class="hero-scenes"[\s\S]*?<\/div>/);
      assert.ok(block, `${file} missing .hero-scenes tablist`);
      assert.match(block[0], /role="tablist"/);
      assert.doesNotMatch(block[0], /aria-controls=/, "tabs should omit unused aria-controls");
      const buttons = [...block[0].matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)];
      assert.equal(buttons.length, 4);
      assert.deepEqual(buttons.map((m) => m[2].trim()), tabs);
      assert.match(buttons[0][1], /id="hero-tab-today"/);
      assert.match(buttons[0][1], /aria-selected="true"/);
      assert.match(buttons[0][1], /tabindex="0"/);
      for (const b of buttons.slice(1)) {
        assert.match(b[1], /aria-selected="false"/);
        assert.match(b[1], /tabindex="-1"/);
      }
    }
    const css = readFileSync(`${SITE}style.css`, "utf8");
    assert.match(css, /\.hero-scenes\s+\[role="tab"\]:first-child\s*\{\s*margin-inline-start:\s*auto/);
    assert.match(css, /\.hero-scenes\s+\[role="tab"\]:last-child\s*\{\s*margin-inline-end:\s*auto/);
    assert.match(css, /\.hero-scenes\s+\[role="tab"\]\[aria-selected="true"\]::after\s*\{[^}]*border-bottom:/);
    assert.match(css, /@media\s*\(scripting:\s*none\)\s*\{\s*\.hero-scenes\s*\{\s*display:\s*none/);
    assert.match(css, /::view-transition\s*\{\s*pointer-events:\s*none/);
    assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*::view-transition-group\(\*\)/);
  });
});

describe("script.js defensive guards and bfcache restore", () => {
  const scriptSource = readFileSync(`${SITE}script.js`, "utf8");

  test("does not throw when #site-header is absent and restores disabled waitlist button on pageshow", () => {
    const form = makeElement("form");
    const submitBtn = makeElement("button");
    submitBtn.textContent = "Get the free preview";
    form.querySelector = (sel) => (sel === 'button[type="submit"]' ? submitBtn : null);

    const winListeners = new Map();
    const window = {
      scrollY: 0,
      addEventListener(type, fn) {
        if (!winListeners.has(type)) winListeners.set(type, []);
        winListeners.get(type).push(fn);
      },
      dispatch(type, event = {}) {
        for (const fn of winListeners.get(type) || []) fn(event);
      },
    };
    const document = {
      documentElement: Object.assign(makeElement("html"), { lang: "en" }),
      getElementById: () => null, // intentionally no #site-header
      querySelector: () => null,
      querySelectorAll(sel) {
        if (sel === 'form[name="waitlist"]') return [form];
        if (sel === 'form[name="waitlist"] button[type="submit"]') return [submitBtn];
        return [];
      },
      addEventListener() {},
    };

    vm.runInNewContext(scriptSource, { window, document, setTimeout });

    // Submit disables button and changes text
    form.dispatch("submit");
    assert.equal(submitBtn.disabled, true);
    assert.equal(submitBtn.textContent, "Joining…");

    // Back navigation from bfcache fires pageshow and restores button
    window.dispatch("pageshow", { persisted: true });
    assert.equal(submitBtn.disabled, false);
    assert.equal(submitBtn.textContent, "Get the free preview");
  });

  test("clones header language links into mobile drawer and swaps menu icon on toggle", () => {
    const header = makeElement("header");
    const primaryNav = makeElement("nav");
    const headerLang = makeElement("nav");
    headerLang.setAttribute("aria-label", "Language");
    const enLink = makeElement("a");
    enLink.textContent = "English";
    const frLink = makeElement("a");
    frLink.textContent = "Français";
    headerLang.querySelectorAll = (sel) => (sel === "a" ? [enLink, frLink] : []);

    const navToggle = makeElement("button");
    const togglePath = makeElement("path");
    navToggle.querySelector = (sel) => (sel === "svg path" ? togglePath : null);

    header.querySelector = (sel) => (sel === ".header-actions .lang-switch" ? headerLang : null);
    header.querySelectorAll = () => [];
    header.contains = () => true;

    const document = {
      documentElement: Object.assign(makeElement("html"), { lang: "en" }),
      getElementById: (id) => (id === "site-header" ? header : id === "primary-nav" ? primaryNav : null),
      createElement: (tag) => makeElement(tag),
      querySelector: (sel) => (sel === ".nav-toggle" ? navToggle : null),
      querySelectorAll: () => [],
      addEventListener() {},
    };
    const window = { scrollY: 0, addEventListener() {} };

    vm.runInNewContext(scriptSource, { window, document, setTimeout });

    assert.equal(primaryNav.children.length, 1);
    assert.equal(primaryNav.children[0].className, "lang-switch lang-switch-drawer");
    assert.equal(primaryNav.children[0].getAttribute("role"), "group");
    assert.equal(primaryNav.children[0].children.length, 2);

    navToggle.dispatch("click");
    assert.equal(header.classList.contains("nav-open"), true);
    assert.equal(navToggle.getAttribute("aria-expanded"), "true");
    assert.equal(navToggle.getAttribute("aria-label"), "Close menu");
    assert.equal(togglePath.getAttribute("d"), "M6 6l12 12M18 6l-12 12");

    navToggle.dispatch("click");
    assert.equal(header.classList.contains("nav-open"), false);
    assert.equal(navToggle.getAttribute("aria-expanded"), "false");
    assert.equal(togglePath.getAttribute("d"), "M3 6h18M3 12h18M3 18h18");
  });

  test("hero scenario switcher handles non-ViewTransitions fallback, deferred rapid-tab races, and phone-frame transition scoping", () => {
    const buildHarness = ({ withViewTransitions }) => {
      const switcher = makeElement("div");
      const panel = makeElement("div");
      const img = makeElement("img");
      img.setAttribute("src", "/images/dashboard.ef1b5bd3.webp");
      img.setAttribute("srcset", "/images/dashboard-480.webp 480w, /images/dashboard.ef1b5bd3.webp 780w");

      const makeTab = (id, selected, src, srcset, alt) => {
        const b = makeElement("button");
        b.setAttribute("id", id);
        b.setAttribute("role", "tab");
        b.setAttribute("aria-selected", selected ? "true" : "false");
        b.setAttribute("tabindex", selected ? "0" : "-1");
        b.setAttribute("data-hero-src", src);
        if (srcset) b.setAttribute("data-hero-srcset", srcset);
        b.setAttribute("data-hero-alt", alt);
        return b;
      };
      const tabs = [
        makeTab("hero-tab-today", true, "/images/dashboard.ef1b5bd3.webp", "/images/dashboard-480.webp 480w", "Home"),
        makeTab("hero-tab-vaccines", false, "/images/vaccinations.cb9f0ca4.webp", null, "Vaccines"),
        makeTab("hero-tab-weight", false, "/images/health.0c40cbca.webp", null, "Weight"),
      ];
      switcher.querySelectorAll = (sel) => (sel === '[role="tab"]' ? tabs : []);

      const pendingVts = [];
      const document = {
        documentElement: Object.assign(makeElement("html"), { lang: "en" }),
        getElementById: (id) => (id === "hero-phone-img" ? img : id === "hero-phone-panel" ? panel : null),
        querySelector: (sel) => (sel === "[data-hero-switcher]" ? switcher : null),
        querySelectorAll: () => [],
        addEventListener() {},
      };
      if (withViewTransitions) {
        document.startViewTransition = (cb) => {
          const entry = { cb, finallyFns: [] };
          pendingVts.push(entry);
          return {
            finished: {
              finally(fn) { entry.finallyFns.push(fn); },
            },
          };
        };
      }
      const window = { scrollY: 0, addEventListener() {} };
      vm.runInNewContext(scriptSource, { window, document, setTimeout, clearTimeout });
      return { tabs, panel, img, pendingVts };
    };

    // 1. Without View Transitions API: updates DOM, ARIA, panel aria-labelledby, and srcset immediately.
    const plain = buildHarness({ withViewTransitions: false });
    plain.tabs[1].dispatch("click");
    assert.equal(plain.img.getAttribute("src"), "/images/vaccinations.cb9f0ca4.webp");
    assert.equal(plain.img.getAttribute("srcset"), null);
    assert.equal(plain.img.getAttribute("alt"), "Vaccines");
    assert.equal(plain.panel.getAttribute("aria-labelledby"), "hero-tab-vaccines");
    assert.equal(plain.tabs[1].getAttribute("aria-selected"), "true");
    assert.equal(plain.tabs[0].getAttribute("tabindex"), "-1");

    // 2. With deferred async View Transitions: rapid ArrowRight then ArrowLeft updates ARIA synchronously,
    // puts viewTransitionName on the phone frame (keeping Dynamic Island intact), and never lets stale
    // transition callbacks overwrite the latest selection or clear the newer transition's name.
    const vt = buildHarness({ withViewTransitions: true });
    // Modifier shortcuts like Alt+ArrowLeft (browser Back) must never be intercepted.
    let altPrevented = false;
    vt.tabs[0].dispatch("keydown", { key: "ArrowLeft", altKey: true, preventDefault: () => { altPrevented = true; } });
    assert.equal(altPrevented, false);
    assert.equal(vt.tabs[0].getAttribute("aria-selected"), "true");

    let prevented = false;
    vt.tabs[0].dispatch("keydown", { key: "ArrowRight", preventDefault: () => { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(vt.tabs[1]._focused, true);
    assert.equal(vt.tabs[1].getAttribute("aria-selected"), "true");
    assert.equal(vt.panel.style.viewTransitionName, "hero-phone");
    assert.equal(vt.pendingVts.length, 1);

    // Before first VT callback runs, user immediately presses ArrowLeft back to tab 0.
    vt.tabs[1].dispatch("keydown", { key: "ArrowLeft", preventDefault() {} });
    assert.equal(vt.tabs[0]._focused, true);
    assert.equal(vt.tabs[0].getAttribute("aria-selected"), "true");
    assert.equal(vt.tabs[0].getAttribute("tabindex"), "0");
    assert.equal(vt.panel.getAttribute("aria-labelledby"), "hero-tab-today");
    assert.equal(vt.pendingVts.length, 2);

    // Stale first VT finishes -> must NOT overwrite image to Vaccines or clear active VT name.
    vt.pendingVts[0].cb();
    vt.pendingVts[0].finallyFns.forEach((fn) => fn());
    assert.equal(vt.img.getAttribute("src"), "/images/dashboard.ef1b5bd3.webp");
    assert.equal(vt.panel.style.viewTransitionName, "hero-phone");

    // Latest VT runs and finishes -> keeps Home + srcset and cleans up viewTransitionName.
    vt.pendingVts[1].cb();
    vt.pendingVts[1].finallyFns.forEach((fn) => fn());
    assert.equal(vt.img.getAttribute("src"), "/images/dashboard.ef1b5bd3.webp");
    assert.equal(vt.img.getAttribute("srcset"), "/images/dashboard-480.webp 480w");
    assert.equal(vt.panel.style.viewTransitionName, "");
  });

  test("hero scenario switcher preloads images via decode(), ignores stale decodes, and handles timeout fallback", async () => {
    const switcher = makeElement("div");
    const panel = makeElement("div");
    const img = makeElement("img");
    img.setAttribute("src", "/images/dashboard.ef1b5bd3.webp");
    img.setAttribute("sizes", "210px");

    const makeTab = (id, selected, src, alt) => {
      const b = makeElement("button");
      b.setAttribute("id", id);
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", selected ? "true" : "false");
      b.setAttribute("tabindex", selected ? "0" : "-1");
      b.setAttribute("data-hero-src", src);
      b.setAttribute("data-hero-alt", alt);
      return b;
    };
    const tabs = [
      makeTab("hero-tab-today", true, "/images/dashboard.ef1b5bd3.webp", "Home"),
      makeTab("hero-tab-vaccines", false, "/images/vaccinations.cb9f0ca4.webp", "Vaccines"),
      makeTab("hero-tab-weight", false, "/images/health.0c40cbca.webp", "Weight"),
    ];
    switcher.querySelectorAll = (sel) => (sel === '[role="tab"]' ? tabs : []);

    const decoders = new Map();
    class FakeImage {
      decode() {
        return new Promise((resolve) => {
          decoders.set(this.src, resolve);
        });
      }
    }

    const transitions = [];
    const document = {
      documentElement: Object.assign(makeElement("html"), { lang: "en" }),
      getElementById: (id) => (id === "hero-phone-img" ? img : id === "hero-phone-panel" ? panel : null),
      querySelector: (sel) => (sel === "[data-hero-switcher]" ? switcher : null),
      querySelectorAll: () => [],
      addEventListener() {},
      startViewTransition(cb) {
        cb();
        transitions.push(img.getAttribute("src"));
        return { ready: Promise.resolve(), finished: Promise.resolve() };
      },
    };
    const window = { scrollY: 0, addEventListener() {} };

    vm.runInNewContext(scriptSource, { window, document, Image: FakeImage, setTimeout, clearTimeout });

    // Hovering already-selected tab does NOT preload it.
    tabs[0].dispatch("pointerenter");
    assert.equal(decoders.size, 0);

    // Click Vaccines, then immediately click Weight while Vaccines is still decoding.
    tabs[1].dispatch("click");
    tabs[2].dispatch("click");
    assert.equal(decoders.has("/images/vaccinations.cb9f0ca4.webp"), true);
    assert.equal(decoders.has("/images/health.0c40cbca.webp"), true);

    // Stale Vaccines decode finishes first -> ignored!
    decoders.get("/images/vaccinations.cb9f0ca4.webp")();
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(transitions, []);

    // Weight decode finishes -> transitions straight to Weight.
    decoders.get("/images/health.0c40cbca.webp")();
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(transitions, ["/images/health.0c40cbca.webp"]);
    assert.equal(img.getAttribute("src"), "/images/health.0c40cbca.webp");

    // Switching back to Today with a stalled decode falls back cleanly after the 180ms timeout.
    tabs[0].dispatch("click");
    await new Promise((r) => setTimeout(r, 220));
    assert.deepEqual(transitions, ["/images/health.0c40cbca.webp", "/images/dashboard.ef1b5bd3.webp"]);
    // Late decode resolution after timeout does not double-commit.
    decoders.get("/images/dashboard.ef1b5bd3.webp")?.();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(transitions.length, 2);
  });
});
