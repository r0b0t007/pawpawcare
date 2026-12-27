// Cloudflare Pages Function — replaces Netlify Forms for the waitlist signup.
// Both waitlist forms in website/index.html POST here (same-origin, no JS
// required; script.js only disables the submit button while the browser
// navigates). On success or on a soft failure the visitor still lands on
// /thanks.html — an infra hiccup on our side shouldn't look like a form error
// to a pet owner who just typed their email correctly.
//
// Each signup sends two emails through Resend: a notification to WAITLIST_TO,
// and the branded welcome email (../_lib/welcome-email.js) to the visitor.
//
// Required config (see docs/deploy-website-cloudflare.md):
//   RESEND_API_KEY  - secret, from resend.com/api-keys
//   WAITLIST_FROM   - sender, e.g. "PawPawCare <waitlist@pawpawcare.app>"
//                     (must be on a domain verified in Resend); also the
//                     From of the welcome email
//   WAITLIST_TO     - inbox that receives each new signup notification

import { CONTACT_EMAIL, LANGUAGES, LIST_UNSUBSCRIBE, welcomeEmail } from "../_lib/welcome-email.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL_LENGTH = 254; // RFC 5321 maximum path length for an email address

function isCrossOrigin(request, expectedOrigin) {
  const requestOrigin = request.headers.get("origin");
  if (requestOrigin !== null) {
    let parsedOrigin = null;
    try {
      parsedOrigin = new URL(requestOrigin).origin;
    } catch {
      parsedOrigin = null;
    }
    if (parsedOrigin !== expectedOrigin) return true;
  }

  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite.toLowerCase() === "cross-site") return true;

  return false;
}

export async function onRequestPost({ request, env, waitUntil }) {
  const origin = new URL(request.url).origin;

  if (isCrossOrigin(request, origin)) {
    return new Response("Forbidden", {
      status: 403,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }

  let form;
  try {
    form = await request.formData();
  } catch {
    return Response.redirect(`${origin}/`, 303);
  }

  // The page's language (a hidden field on /fr/ and /es/; absent on English
  // pages): the visitor lands on that language's pages and gets that
  // language's welcome email. Anything unknown is English.
  const posted = String(form.get("lang") || "");
  const lang = LANGUAGES.includes(posted) ? posted : "en";
  const base = lang === "en" ? origin : `${origin}/${lang}`;
  const thanksUrl = `${base}/thanks.html`;
  const homeUrl = `${base}/`;
  const welcome = welcomeEmail(lang);

  // Honeypot: real visitors never see or fill this CSS-hidden field. If it
  // has a value, pretend success so the bot doesn't learn it was caught.
  if (form.get("bot-field")) {
    return Response.redirect(thanksUrl, 303);
  }

  const email = String(form.get("email") || "").trim().toLowerCase();
  if (email.length > MAX_EMAIL_LENGTH || !EMAIL_RE.test(email)) {
    return Response.redirect(`${homeUrl}#waitlist`, 303);
  }

  if (!env.RESEND_API_KEY || !env.WAITLIST_FROM || !env.WAITLIST_TO) {
    console.error("waitlist: missing RESEND_API_KEY / WAITLIST_FROM / WAITLIST_TO");
    return new Response("Signup is temporarily unavailable. Please try again shortly.", {
      status: 500,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }

  // Anyone can type any address into the form, so the welcome email is the
  // one thing a stranger could aim at someone else. Its content is fixed (no
  // visitor input is rendered) and Resend honours the idempotency key for
  // 24h, so resubmitting the same address sends it at most once a day.
  // Because `email` is normalized to lowercase before both `to` and the key,
  // case variants ("Foo@" / "foo@") produce the same `to` payload and the same
  // idempotency key (avoiding both 2^N case-variant inbox bombing and Resend
  // 409 payload mismatches). The key also covers a hash of the template so an
  // email edit deployed within 24h won't 409 a resubmit.
  // Spraying many different addresses is throttled by a Cloudflare
  // rate-limiting rule on /api/waitlist (see docs/deploy-website-cloudflare.md).
  const welcomeKey = `waitlist-welcome/${await welcomeVersion(lang)}/${await sha256Hex(email)}`;

  // Neither send changes the response, so don't make the visitor wait on
  // Resend: redirect now and let the sends finish in the background.
  waitUntil(Promise.all([
    sendEmail(env, "notification", {
      from: env.WAITLIST_FROM,
      to: env.WAITLIST_TO,
      reply_to: email,
      subject: "New PawPawCare waitlist signup",
      text: `${email} joined the PawPawCare waitlist at ${new Date().toISOString()} (language: ${lang}).`,
    }),
    sendEmail(
      env,
      "welcome",
      {
        from: env.WAITLIST_FROM,
        to: email,
        reply_to: CONTACT_EMAIL,
        subject: welcome.subject,
        html: welcome.html,
        text: welcome.text,
        headers: { "List-Unsubscribe": LIST_UNSUBSCRIBE },
      },
      welcomeKey,
    ),
  ]));

  return Response.redirect(thanksUrl, 303);
}

export function onRequestGet({ request }) {
  return Response.redirect(new URL(request.url).origin + "/", 302);
}

// Never throws: a failed send is logged and the visitor still lands on
// /thanks.html (see the header comment).
async function sendEmail(env, label, payload, idempotencyKey) {
  const headers = {
    Authorization: `Bearer ${env.RESEND_API_KEY}`,
    "Content-Type": "application/json",
  };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      console.error(`waitlist: Resend API error (${label})`, res.status, await res.text());
    }
  } catch (err) {
    console.error(`waitlist: Resend request failed (${label})`, err);
  }
}

// Per language: each one is a different payload, so a different key.
const welcomeVersions = new Map();
function welcomeVersion(lang) {
  if (!welcomeVersions.has(lang)) {
    const { subject, html, text } = welcomeEmail(lang);
    welcomeVersions.set(lang, sha256Hex(lang + subject + html + text).then((h) => h.slice(0, 12)));
  }
  return welcomeVersions.get(lang);
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
