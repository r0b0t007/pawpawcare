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
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) || []) fn(event);
    },
    setAttribute() {},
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
  test("style.css scopes mobile nav rules to #primary-nav (never broad .site-header nav)", () => {
    const css = readFileSync(`${SITE}style.css`, "utf8");
    assert.match(css, /\.site-header\s+#primary-nav\s*\{/);
    assert.match(css, /\.site-header\.nav-open\s+#primary-nav\s*\{/);
    assert.doesNotMatch(css, /\.site-header(?:\.nav-open)?\s+nav\b/);
  });

  test("above-the-fold hero phone mockup is not lazy-loaded on EN, FR, ES", () => {
    for (const file of ["index.html", "fr/index.html", "es/index.html"]) {
      const html = readFileSync(`${SITE}${file}`, "utf8");
      const phoneHero = html.match(/<div class="phone phone-hero">[\s\S]*?<\/div>\s*<\/div>/);
      assert.ok(phoneHero, `${file} missing .phone-hero`);
      assert.doesNotMatch(phoneHero[0], /loading\s*=\s*["']?lazy/i, `${file} hero phone image should not be lazy-loaded`);
    }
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
});
