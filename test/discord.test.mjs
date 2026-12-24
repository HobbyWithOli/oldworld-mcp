import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handleInteraction, verifySignature, runCommand, suggest, COMMANDS } from "../src/discord.js";

const snap = JSON.parse(readFileSync(new URL("./fixture.json", import.meta.url), "utf8"));
const load = async () => ({ campaign: structuredClone(snap) });
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const PUBLIC = toHex(await crypto.subtle.exportKey("raw", pair.publicKey));
const env = { DISCORD_PUBLIC_KEY: PUBLIC };

async function signed(payload, { tamper = false } = {}) {
  const body = JSON.stringify(payload);
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = toHex(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, new TextEncoder().encode(ts + body)));
  return new Request("https://example.test/discord", {
    method: "POST",
    headers: { "x-signature-ed25519": sig, "x-signature-timestamp": ts },
    body: tamper ? body.replace("turn", "army") : body,
  });
}
const cmd = (name, options) => ({ type: 2, data: { name, options } });

test("Discord's ping is answered", async () => {
  const res = await handleInteraction(await signed({ type: 1 }), env, load);
  assert.deepEqual(await res.json(), { type: 1 });
});

test("unsigned, tampered and malformed requests are refused", async () => {
  const bare = new Request("https://example.test/discord", { method: "POST", body: JSON.stringify({ type: 1 }) });
  assert.equal((await handleInteraction(bare, env, load)).status, 401);
  assert.equal((await handleInteraction(await signed(cmd("turn"), { tamper: true }), env, load)).status, 401);
  assert.equal(await verifySignature(PUBLIC, "zz", "1", "{}"), false);
  assert.equal(await verifySignature("", "", "", ""), false);
  assert.equal((await handleInteraction(await signed({ type: 1 }), {}, load)).status, 503);
});

test("every command answers within Discord's length limit and pings nobody", async () => {
  const g = snap.generals[0].name, r = snap.territories[0].name;
  for (const c of [cmd("turn"), cmd("standings"), cmd("events"), cmd("events", [{ name: "count", value: 15 }]),
    cmd("army", [{ name: "general", value: g }]), cmd("army", [{ name: "general", value: "nobody" }]),
    cmd("region", [{ name: "name", value: r }]), cmd("region", [{ name: "name", value: "nowhere" }])]) {
    const out = await (await handleInteraction(await signed(c), env, load)).json();
    assert.equal(out.type, 4);
    assert.ok(out.data.content.length > 10 && out.data.content.length <= 2000, c.data.name);
    assert.deepEqual(out.data.allowed_mentions, { parse: [] });
  }
});

test("sealed orders never reach Discord", () => {
  const c = structuredClone(snap);
  const ids = c.generals.map((x) => x.id);
  c.turn = { running: true, index: 2, reveal: null, battles: [], orders: { [ids[0]]: { to: "t-SECRET" } }, claims: { [ids[0]]: "t-SECRET" } };
  c.hostAuth = { salt: "SECRET", hash: "SECRET" };
  const all = [runCommand(c, { name: "turn" }), runCommand(c, { name: "standings" }), runCommand(c, { name: "events" }),
    ...c.generals.map((x) => runCommand(c, { name: "army", options: [{ name: "general", value: x.name }] })),
    ...c.territories.map((t) => runCommand(c, { name: "region", options: [{ name: "name", value: t.name }] }))].join("\n");
  assert.ok(!all.includes("SECRET"));
  assert.match(runCommand(c, { name: "turn" }), /Still to order/);
});

test("names from the campaign cannot ping or break formatting", () => {
  const c = structuredClone(snap);
  c.generals[0].name = "@everyone **x**";
  const out = runCommand(c, { name: "standings" });
  assert.ok(!out.includes("@everyone **x**"));
  assert.ok(out.includes("\\@everyone"));
});

test("autocomplete offers matching names", async () => {
  const some = snap.territories[3].name;
  const choices = suggest(snap, { name: "region", options: [{ name: "name", value: some.slice(0, 3).toLowerCase(), focused: true }] });
  assert.ok(choices.some((x) => x.value === some));
  assert.equal(suggest(snap, { name: "army", options: [{ name: "general", value: "", focused: true }] }).length, snap.generals.length);
  const res = await handleInteraction(await signed({ type: 4, data: { name: "army", options: [{ name: "general", value: "", focused: true }] } }), env, load);
  assert.equal((await res.json()).type, 8);
});

test("the command list is valid for Discord", () => {
  for (const c of COMMANDS) {
    assert.match(c.name, /^[a-z]{1,32}$/);
    assert.ok(c.description.length <= 100, c.name);
  }
});
