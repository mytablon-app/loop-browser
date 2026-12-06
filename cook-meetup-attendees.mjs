#!/usr/bin/env node
// meetup-event-attendees — READ-ONLY dish. For each Meetup event URL: open the event page
// (title/date/counts), open its /attendees/ view, read every RSVP tab, write CSVs to dishes/.
//
//   LOOP_CDP_PORT=<meetup port> LOOP_PROFILE_DIR=<meetup profile> \
//     node cook-meetup-attendees.mjs <url> [<url> ...]          (or: --file urls.txt)
//
// RULES (hard): read-only. Never RSVP, never message, never change anything on Meetup.
// The ONLY clicks are (1) an RSVP tab by exact "<N> <Label>" name, (2) dismissing the
// Meetup+ upsell via its "Continue with free plan" button. Never click Continue / plan
// radios / "Keep group going" / "Become the Organizer" / "Start your 7 day free trial".
// Only the human logs in (login has an hCaptcha); if a login page shows, stop and ask.
import { connect, activePage } from "./lib.mjs";
import fs from "fs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.random() * (b - a);
const args = process.argv.slice(2);
const fi = args.indexOf("--file");
const oi = args.indexOf("--out");
const outBase = oi >= 0 ? args[oi + 1] : null;           // e.g. dishes/meetup-event-attendees-sharjah-sat-full
const urls = fi >= 0
  ? fs.readFileSync(args[fi + 1], "utf8").split(/\s+/).filter(Boolean)
  : args.filter((a) => /^https?:\/\//.test(a));
if (!urls.length) { console.error("usage: node cook-meetup-attendees.mjs <event-url> [...]"); process.exit(2); }
for (const u of urls) if (!/^https:\/\/(www\.)?meetup\.com\/|^https:\/\/meetu\.ps\//.test(u)) { console.error("refusing non-Meetup url:", u); process.exit(2); }

const TAB = /^(\d+)\s+(Went|Going|Canceled|Cancelled|Waitlist(?:ed)?|Not going|No[- ]?shows?|Attended)$/i;
const BADGE = /^(Co-host|Super Organizer|Familiar face|First event|Host|Organizer|Event host|Assistant organizer|Event organizer|\d+\s+guests?|Waitlist(?:ed)?|Going|Went|Canceled|Cancelled|Not going|No[- ]?shows?|Attended)$/i;
const csvq = (s) => `"${String(s ?? "").replace(/"/g, '""')}"`;

const browser = await connect({ autostart: false });
const { page } = await activePage(browser);

// The Meetup+ upsell reappears on fresh loads. Dismiss ONLY via the free-plan button.
// "Join Meetup+" renders late and closes slowly (animation + request). Judge only by a VISIBLE
// dialog containing that title; click the free-plan link at most once per retry, then wait.
const upsellUp = () => page.evaluate(() => [...document.querySelectorAll('[role="dialog"]')].some((d) => /Join Meetup\+/.test(d.innerText || "") && d.getBoundingClientRect().width > 0)).catch(() => false);
async function dismissUpsell() {
  for (let i = 0; i < 8 && !(await upsellUp()); i++) await sleep(500);          // it can render late
  for (let t = 0; t < 3 && (await upsellUp()); t++) {
    // it is an <a> inside the dialog; Playwright text/role lookups miss it, so click it in-page by exact text
    await page.evaluate(() => { const e = [...document.querySelectorAll('[role="dialog"] a, [role="dialog"] button')].find((x) => (x.innerText || "").trim() === "Continue with free plan"); if (e) e.click(); }).catch(() => {});
    for (let i = 0; i < 30 && (await upsellUp()); i++) await sleep(1000);         // wait up to 30s to close
  }
  return !(await upsellUp());
}
const loggedOut = () => /\/login|\/register/.test(page.url());

function parseCards(text) {
  let a = text.indexOf("Start your 7 day free trial");
  if (a < 0) a = text.search(/\d+\s+(Went|Going|Canceled|Cancelled|Waitlist)/);
  const lines = text.slice(Math.max(a, 0)).split("\n").map((s) => s.trim()).filter(Boolean).slice(1);
  const end = lines.findIndex((l) => l === "." || /people platform/i.test(l) || l === "Your account");
  const L = end < 0 ? lines : lines.slice(0, end);
  const out = []; let cur = null;
  for (const l of L) {
    if (l === "View" || l.length === 1 || /^(Search attendees|Relevance|Back)$/.test(l) || TAB.test(l)) continue;
    if (BADGE.test(l)) { if (cur) cur.badges.push(l); continue; }
    cur = { name: l, badges: [] }; out.push(cur);
  }
  return out;
}
const memberIds = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('a[href*="/members/"]')].map((a) => {
  let c = a; for (let i = 0; i < 6 && c.parentElement; i++) { c = c.parentElement; if ((c.innerText || "").split("\n").length >= 3) break; }
  const name = (c.innerText || "").split("\n").map((s) => s.trim()).filter((s) => s && s !== "View" && s.length > 1)[0];
  return [name, (a.href.match(/members\/(\d+)/) || [])[1]];
})));

const rows = []; const summary = [];
for (const [n, url] of urls.entries()) {
  if (n) await sleep(rnd(7000, 12000));
  console.log(`\n[${n + 1}/${urls.length}] ${url}`);
  await page.goto(url, { waitUntil: "domcontentloaded" }); await sleep(3500);
  if (loggedOut()) { console.error("LOGGED OUT: the human must log in (hCaptcha). Stopping."); break; }
  const eventId = (page.url().match(/events\/(\d+)/) || [])[1] || "";
  const base = page.url().replace(/\/(attendees\/?)?(\?.*)?$/, "/");
  const title0 = await page.title();                       // "<title>, Sat, Nov 14, 2026, 7:00 PM | Meetup"
  const tm = title0.replace(/\s*\|\s*Meetup\s*$/, "").match(/^(.*?),\s*((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[^|]*)$/);
  const eventTitle = tm ? tm[1] : title0, eventDate = tm ? tm[2] : "";
  const body = await page.evaluate(() => document.body.innerText);
  const pick = (re) => (body.match(re) || [])[1] || "";
  const evt = {
    capacity: pick(/(\d+)\s+(?:spots? (?:total|max)|attendee limit)/i) || pick(/limit(?:ed)? to (\d+)/i),
    spots_left: pick(/(\d+)\s+spots?\s+left/i),
    attendees_headline: pick(/Attendees\s*\n\s*(\d+)/),
  };

  await page.goto(base + "attendees/", { waitUntil: "domcontentloaded" }); await sleep(3500);
  if (loggedOut()) { console.error("LOGGED OUT. Stopping."); break; }
  if (!(await dismissUpsell())) { console.error("Meetup+ upsell will not close (click 'Continue with free plan' in the window). Stopping."); break; }
  const tabBtns = await page.getByRole("button").evaluateAll((els) => els.map((e) => (e.innerText || "").replace(/\s+/g, " ").trim()));
  const tabs = tabBtns.filter((t) => TAB.test(t));
  const counts = {};
  for (const t of tabs) { const m = t.match(TAB); counts[m[2].toLowerCase()] = +m[1]; }
  console.log("  tabs:", JSON.stringify(counts));
  const shown = {};
  for (const t of tabs) {
    const label = t.match(TAB)[2].toLowerCase();
    await page.getByRole("button", { name: t, exact: true }).first().click(); await sleep(2500);
    const seen = new Map(); const ids = {}; let last = -1, same = 0;
    for (let i = 0; i < 80 && same < 6; i++) {
      await page.mouse.wheel(0, 1300); await sleep(rnd(800, 1300));
      for (const e of parseCards(await page.evaluate(() => document.body.innerText))) { const k = e.name + "|" + e.badges.join(","); if (!seen.has(k)) seen.set(k, e); }
      Object.assign(ids, await memberIds());
      same = seen.size === last ? same + 1 : 0; last = seen.size;
    }
    shown[label] = seen.size;
    for (const e of seen.values()) {
      const g = e.badges.find((b) => /^\d+\s+guests?$/i.test(b));
      rows.push({
        event_id: eventId, event_date: eventDate, event_title: eventTitle, member_id: ids[e.name] || "", member_name: e.name,
        rsvp_status: label, rsvp_timestamp: "", guests: g ? parseInt(g, 10) : 0, attended: "", badges: e.badges.filter((b) => b !== g).join("; "),
      });
    }
    console.log(`  ${label}: ${seen.size} of ${counts[label]} shown`);
  }
  summary.push({
    event_id: eventId, event_date: eventDate, event_title: eventTitle, url: base,
    capacity: evt.capacity, spots_left: evt.spots_left, event_page_attendees: evt.attendees_headline,
    going_count: counts.going ?? "", went_count: counts.went ?? "", waitlist_count: counts.waitlist ?? counts.waitlisted ?? "",
    canceled_count: counts.canceled ?? counts.cancelled ?? "", rows_shown: Object.values(shown).reduce((a, b) => a + b, 0),
  });
}

fs.mkdirSync("dishes", { recursive: true });
const stamp = new Date().toISOString().slice(0, 10);
const aCols = ["event_id", "event_date", "event_title", "member_id", "member_name", "rsvp_status", "rsvp_timestamp", "guests", "attended", "badges"];
const sCols = ["event_id", "event_date", "event_title", "url", "capacity", "spots_left", "event_page_attendees", "going_count", "went_count", "waitlist_count", "canceled_count", "rows_shown"];
const aPath = outBase ? `${outBase}.csv` : `dishes/meetup-event-attendees-${stamp}.csv`;
const sPath = outBase ? (/attendees/.test(outBase) ? outBase.replace(/attendees/, "summary") : `${outBase}-summary`) + ".csv" : `dishes/meetup-event-summary-${stamp}.csv`;
fs.writeFileSync(aPath, aCols.join(",") + "\n" + rows.map((r) => aCols.map((c) => csvq(r[c])).join(",")).join("\n") + "\n");
fs.writeFileSync(sPath, sCols.join(",") + "\n" + summary.map((r) => sCols.map((c) => csvq(r[c])).join(",")).join("\n") + "\n");
console.log(`\nwrote ${aPath} (${rows.length} rows) and ${sPath} (${summary.length} events)`);
process.exit(0);
