/* Run: node --test test/        (uses a saved copy, never the live database)
   SNAPSHOT=/path/to/state.json to point at a different copy. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { campaignStatus, standings, generalReport, regionReport, recentEvents } from "../src/view.js";

const file = process.env.SNAPSHOT || new URL("./fixture.json", import.meta.url);
const raw = JSON.parse(readFileSync(file, "utf8"));
const snap = typeof raw === "string" ? JSON.parse(raw) : raw;
const clone = () => structuredClone(snap);

/* A round in progress: three generals have given sealed orders. */
function sealed() {
  const c = clone();
  const ids = c.generals.map((g) => g.id);
  c.turn = {
    running: true, index: 3, reveal: null, battles: [],
    orders: { [ids[0]]: { to: "t-SECRET-ORDER" }, [ids[1]]: { to: null, claim: "t-SECRET-CLAIM" }, [ids[2]]: { to: "t-SECRET-ORDER" } },
    claims: { [ids[1]]: "t-SECRET-CLAIM" },
  };
  c.hostAuth = { salt: "SECRET-SALT", hash: "SECRET-HASH" };
  c.draft = { secret: "SECRET-DRAFT" };
  c.live = { secret: "SECRET-LIVE" };
  c.roll = { secret: "SECRET-ROLL" };
  return c;
}

const everything = (c) => JSON.stringify([
  campaignStatus(c), standings(c), recentEvents(c, 30),
  ...c.generals.map((g) => generalReport(c, g.name)),
  ...c.territories.map((t) => regionReport(c, t.name)),
]);

test("sealed orders and private records never appear in any answer", () => {
  const out = everything(sealed());
  assert.ok(!out.includes("SECRET"), "a private value leaked");
  assert.ok(!/"(orders|claims|hostAuth|salt|hash|draft)"/.test(out));
});

test("before the reveal only names are given", () => {
  const c = sealed();
  const s = campaignStatus(c);
  assert.equal(s.phase, "orders being given");
  assert.deepEqual(s.ordersIn, c.generals.slice(0, 3).map((g) => g.name));
  assert.equal(s.nextToOrder, c.generals[3].name);
  assert.equal(s.moves, undefined);
});

test("a revealed round lists moves and battles", () => {
  const s = campaignStatus(clone());
  assert.equal(s.phase, "revealed");
  assert.equal(s.moves.length, snap.generals.length);
  assert.equal(s.battles.length, snap.turn.battles.length);
});

test("standings cover every general and every owned region once", () => {
  const s = standings(clone());
  assert.equal(s.standings.length, snap.generals.length);
  const total = s.standings.reduce((n, r) => n + r.regionsHeld, 0);
  assert.equal(total, Object.keys(snap.ownership).length);
});

test("generals are found by name or faction; unknown names list the options", () => {
  const c = clone();
  const g = c.generals[0];
  assert.equal(generalReport(c, g.name.toUpperCase()).general, g.name);
  assert.equal(generalReport(c, g.faction).general, g.name);
  assert.ok(generalReport(c, "nobody at all").error);
});

test("a region reports its neighbours", () => {
  const c = clone();
  const t = c.territories[0];
  const r = regionReport(c, t.name);
  const expected = c.routes.filter((x) => x.a === t.id || x.b === t.id).length;
  assert.equal(r.neighbours.length, expected);
});

test("undone log entries are left out and the limit is respected", () => {
  const c = clone();
  c.log[0].undone = true;
  const r = recentEvents(c, 5);
  assert.equal(r.newestFirst.length, 5);
  assert.ok(!r.newestFirst.some((e) => e.event === c.log[0].text && e.when === new Date(c.log[0].at).toISOString()));
});

test("an empty campaign does not crash", () => {
  for (const c of [{}, { generals: [], turn: null }]) {
    campaignStatus(c); standings(c); generalReport(c, "x"); regionReport(c, "x"); recentEvents(c);
  }
});

const source = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

test("nothing can write to the campaign database", () => {
  const core = source("index.js") + source("view.js");
  assert.ok(!/method:\s*["'](POST|PUT|PATCH|DELETE)/i.test(core));
  assert.ok(!/firebase-(app|database)|runTransaction|\.set\(|\.update\(|\.remove\(/.test(core));
  assert.equal((core.match(/\bfetch\(/g) || []).length, 2, "one upstream GET plus the Worker's own fetch handler");

  /* discord.js may talk to Discord, and only to Discord. */
  const d = source("discord.js");
  const calls = d.match(/\bfetch\(\s*`[^`]*`/g) || [];
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes("https://discord.com/api/"));
  assert.ok(!/firebase|loadCampaign\s*=|databaseURL/i.test(d));
});
