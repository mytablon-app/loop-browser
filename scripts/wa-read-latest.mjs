#!/usr/bin/env node
// Read-only: newest messages of ONE WhatsApp chat, BOTTOM FIRST, counts only for numbered lists.
// Fixes the "scrolled up, missed the newest post" mistake: jumps to the true bottom, then
// refuses to call anything "newest" unless the last message time matches the chat-list preview time.
// Usage: LOOP_CDP_PORT=9223 node scripts/wa-read-latest.mjs "<exact chat title>" [--raw]
import { connect, activePage, sleep } from "../lib.mjs";
import { openChatExact, withLock, ensureWhatsApp } from "../wa.mjs";
const title = process.argv[2]; const raw = process.argv.includes("--raw");
if (!title) { console.error('usage: wa-read-latest.mjs "<exact chat title>" [--raw]'); process.exit(1); }
const to = (p, ms, l) => Promise.race([p, new Promise((_, r) => setTimeout(() => r(new Error(l + " timeout")), ms))]);
const b = await to(connect({ autostart: false }), 10000, "connect");
await to(ensureWhatsApp(b, { timeoutMs: 40000 }), 50000, "ensureWA");
const { page } = await activePage(b);
const header = () => page.evaluate(() => (document.querySelector("#main header")?.innerText || "").split("\n")[0]);
const preview = (t) => page.evaluate((t) => {
  const s = [...document.querySelectorAll("span[title]")].find((e) => e.getAttribute("title") === t);
  const row = s?.closest('[role="listitem"],[role="row"],[data-testid="cell-frame-container"]') || s?.parentElement?.parentElement?.parentElement?.parentElement;
  const m = (row?.innerText || "").match(/\b\d{1,2}:\d{2}\b|Yesterday/);
  return m ? m[0] : null;
}, t);
const readBottom = () => page.evaluate(() => {
  let e = document.querySelector("[data-pre-plain-text]");
  while (e && e !== document.body) { const s = getComputedStyle(e); if ((s.overflowY === "auto" || s.overflowY === "scroll") && e.scrollHeight > e.clientHeight) break; e = e.parentElement; }
  if (e) e.scrollTop = e.scrollHeight;
  return null;
});
const blocks = () => page.evaluate(() => [...document.querySelectorAll("[data-pre-plain-text]")].map((e) => ({ pre: e.getAttribute("data-pre-plain-text").trim(), t: e.innerText })));
let out;
await withLock("read-latest", async () => {
  if ((await header()) !== title) await to(openChatExact(page, title), 30000, "open");
  await sleep(2500);
  const prev = await preview(title);
  let msgs = [], lastTime = null, ok = false;
  for (let i = 0; i < 4 && !ok; i++) {
    await readBottom(); await sleep(2500);
    msgs = await blocks();
    const tm = msgs.map((m) => (m.pre.match(/^\[(\d{1,2}:\d{2}),/) || [])[1]).filter(Boolean);
    lastTime = tm.at(-1) || null;
    ok = !prev || prev === "Yesterday" || (lastTime && lastTime.replace(/^0/, "") === prev.replace(/^0/, ""));
  }
  out = { prev, lastTime, ok, msgs };
});
const T = (m) => (m.pre.match(/^\[(\d{1,2}:\d{2}), (\d+\/\d+\/\d+)\]/) || []).slice(1);
const heads = out.msgs.map((m, k) => k).filter((k) => /meetup|list|game/i.test(out.msgs[k].t) && T(out.msgs[k])[0]);
console.log(`chat: ${title}\nchat-list preview time: ${out.prev ?? "n/a"} | last message read: ${out.lastTime ?? "n/a"} | newest verified: ${out.ok ? "YES" : "NO (do not call anything newest)"}`);
console.log(`messages in view: ${out.msgs.length}`);
heads.forEach((k, a) => {
  const end = heads[a + 1] ?? out.msgs.length; let items = 0, filled = 0, max = 0;
  for (const m of out.msgs.slice(k + 1, end)) { const n = m.pre.match(/^(\d+)\.$/); if (n) { items++; max = Math.max(max, +n[1]); if (m.t.trim()) filled++; } }
  const bare = (out.msgs[k].t.match(/^\s*\d+\.\s*$/gm) || []).length;
  const status = out.msgs[k].t.trim().split("\n").filter(Boolean).at(-1).slice(0, 40);
  console.log(`  post ${T(out.msgs[k]).join(" ")}: filled ${filled + 0} of ${Math.max(max, filled + bare)} numbered lines, bare empty numbers ${bare}, status "${status}"`);
});
if (raw) console.log(JSON.stringify(out.msgs, null, 1));
process.exit(out.ok ? 0 : 3);
