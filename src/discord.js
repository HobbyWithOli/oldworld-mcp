/* ---------------------------------------------------------------------
   DISCORD SLASH COMMANDS

   /turn  /standings  /army  /region  /events

   Discord sends each command to this Worker as a signed HTTP request;
   the Worker answers in the same response. No bot process runs
   anywhere, and nothing here reads channel messages.

   Answers are built from the same allow-listed views as the MCP tools,
   so sealed orders stay sealed here too.

   The only request this file makes is to Discord itself, once, when
   the owner opens /discord/register to publish the command list. It
   never talks to the campaign database.
--------------------------------------------------------------------- */

import { campaignStatus, standings, generalReport, regionReport, recentEvents } from "./view.js";

const PING = 1, COMMAND = 2, AUTOCOMPLETE = 4;
const PONG = 1, MESSAGE = 4, CHOICES = 8;
const STRING = 3, INTEGER = 4;
const LIMIT = 1900; /* Discord allows 2000 characters a message */

export const COMMANDS = [
  { name: "turn", description: "The current round: who still has to order, or who marched where and the battles to fight" },
  { name: "standings", description: "Every general ranked by campaign points" },
  {
    name: "army",
    description: "One general's army, supply line, capital and regions",
    options: [{ type: STRING, name: "general", description: "Player name or faction", required: true, autocomplete: true }],
  },
  {
    name: "region",
    description: "Who owns a region, which armies are there, and what borders it",
    options: [{ type: STRING, name: "name", description: "Region name", required: true, autocomplete: true }],
  },
  {
    name: "events",
    description: "The latest entries from the campaign log",
    options: [{ type: INTEGER, name: "count", description: "How many (1 to 15)", required: false, min_value: 1, max_value: 15 }],
  },
].map((c) => ({ type: 1, ...c }));

/* ---- signature check: only Discord can call this endpoint ---- */

const hex = (s) => {
  if (typeof s !== "string" || s.length % 2 || /[^0-9a-f]/i.test(s)) return null;
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
  return out;
};

export async function verifySignature(publicKeyHex, signatureHex, timestamp, body) {
  const key = hex(publicKeyHex), sig = hex(signatureHex);
  if (!key || !sig || key.length !== 32 || sig.length !== 64 || !timestamp) return false;
  try {
    const k = await crypto.subtle.importKey("raw", key, { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, k, sig, new TextEncoder().encode(timestamp + body));
  } catch {
    return false;
  }
}

/* ---- wording ---- */

/* Names come from the campaign; stop them pinging anyone or breaking the formatting. */
const clean = (s) => String(s ?? "").replace(/([\\*_~`|>@#])/g, "\\$1");
const list = (a) => a.map(clean).join(", ");
const clip = (s) => (s.length > LIMIT ? s.slice(0, LIMIT - 1).trimEnd() + "…" : s);

export function sayStatus(s) {
  const out = [`**${clean(s.campaign)} · Round ${s.round}**`];
  if (s.phase === "between rounds") return out.concat(s.summary).join("\n");
  if (s.phase === "orders being given") {
    out.push(s.summary);
    if (s.ordersIn.length) out.push(`Orders in: ${list(s.ordersIn)}`);
    if (s.stillToOrder.length) out.push(`Still to order: ${list(s.stillToOrder)}`);
    out.push("_Orders stay sealed until the reveal._");
    return out.join("\n");
  }
  out.push(s.summary);
  if (s.battles.length) {
    out.push("", "**Battles**");
    for (const b of s.battles) {
      const sides = b.attackers.length && b.defenders.length
        ? `${list(b.attackers)} attacking ${list(b.defenders)}`
        : list(b.between);
      out.push(`- ${clean(b.region)}: ${sides}`);
    }
  }
  out.push("", "**Moves**");
  for (const m of s.moves) {
    out.push(
      m.action === "held"
        ? `- ${clean(m.general)} held at ${clean(m.at)}`
        : `- ${clean(m.general)} marched ${clean(m.from)} → ${clean(m.to)}${m.marchRoll ? ` (${clean(m.marchRoll.result)})` : ""}`,
    );
  }
  return out.join("\n");
}

export function sayStandings(s) {
  const out = [`**Standings · Round ${s.round}**`];
  s.standings.forEach((r, i) => {
    const pts = `${r.points} pt${r.points === 1 ? "" : "s"}`;
    const regs = `${r.regionsHeld} region${r.regionsHeld === 1 ? "" : "s"}`;
    out.push(`${i + 1}. **${clean(r.general)}** (${clean(r.faction)}): ${pts}, ${regs}`);
  });
  return out.join("\n");
}

export function sayGeneral(g) {
  if (g.error) return `${clean(g.error)}\nTry one of: ${list(g.generals)}`;
  const a = g.army;
  const out = [`**${clean(g.general)}** (${clean(g.faction)}) · ${g.points} pt${g.points === 1 ? "" : "s"}`];
  out.push(`Army: ${clean(a.location ?? "not on the map")}${a.location ? `, on ${clean(a.groundOwnedBy)}'s ground` : ""}`
    .replace("on nobody's ground", "on unclaimed ground"));
  if (a.otherArmiesHere.length) out.push(`Also here: ${list(a.otherArmiesHere)}`);
  if (a.consecutiveRoundsCamped) out.push(`Camped for ${a.consecutiveRoundsCamped} round${a.consecutiveRoundsCamped === 1 ? "" : "s"}`);
  if (a.supplyLine) {
    out.push(a.supplyLine.connectedToCapital
      ? `Supply line: connected, length ${a.supplyLine.length} (at last march)`
      : "Supply line: cut (at last march)");
  }
  if (g.capital.region) out.push(`Capital: ${clean(g.capital.region)}${g.capital.stillHeld ? "" : " (lost)"}`);
  out.push(`Regions: ${g.regionsHeld.length ? list(g.regionsHeld) : "none"}`);
  if (g.roster) out.push(`Roster: ${g.roster.map((u) => `${u.models > 1 ? `${u.models} ` : ""}${clean(u.unit)}`).join(", ")}`);
  return out.join("\n");
}

export function sayRegion(r) {
  if (r.error) return `${clean(r.error)}\nStart typing and pick from the list.`;
  const out = [`**${clean(r.region)}**`, `Owner: ${clean(r.ownedBy)}`];
  if (r.capitalOf.length) out.push(`Capital of: ${list(r.capitalOf)}`);
  out.push(`Armies here: ${r.armiesHere.length ? list(r.armiesHere) : "none"}`);
  out.push("", "**Borders**");
  for (const n of r.neighbours) out.push(`- ${clean(n.region)} (${clean(n.route)}): ${clean(n.ownedBy)}`);
  return out.join("\n");
}

export function sayEvents(e) {
  const out = ["**Latest from the campaign log**"];
  for (const x of e.newestFirst) {
    const t = x.when ? `<t:${Math.floor(new Date(x.when).getTime() / 1000)}:d> ` : "";
    out.push(`- ${t}${clean(x.event)}`);
  }
  if (out.length === 1) out.push("Nothing logged yet.");
  return out.join("\n");
}

/* ---- commands ---- */

const option = (data, name) => (data.options || []).find((o) => o.name === name)?.value;

export function runCommand(campaign, data) {
  switch (data.name) {
    case "turn": return sayStatus(campaignStatus(campaign));
    case "standings": return sayStandings(standings(campaign));
    case "army": return sayGeneral(generalReport(campaign, option(data, "general")));
    case "region": return sayRegion(regionReport(campaign, option(data, "name")));
    case "events": return sayEvents(recentEvents(campaign, option(data, "count") ?? 5));
    default: return "I don't know that command.";
  }
}

export function suggest(campaign, data) {
  const focused = (data.options || []).find((o) => o.focused);
  const typed = String(focused?.value ?? "").toLowerCase();
  const names = data.name === "army"
    ? (campaign.generals || []).map((g) => g.name)
    : (campaign.territories || []).map((t) => t.name).sort();
  return names
    .filter((n) => typeof n === "string" && n.toLowerCase().includes(typed))
    .slice(0, 25)
    .map((n) => ({ name: n.slice(0, 100), value: n.slice(0, 100) }));
}

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/* mentions switched off, so a name in the campaign can never ping anyone */
const say = (content) => json({ type: MESSAGE, data: { content: clip(content), allowed_mentions: { parse: [] } } });

export async function handleInteraction(request, env, loadCampaign) {
  if (!env.DISCORD_PUBLIC_KEY) return new Response("Discord is not set up on this connector.", { status: 503 });
  if (request.method !== "POST") return new Response("Discord interactions endpoint.", { status: 405 });

  const body = await request.text();
  const ok = await verifySignature(
    env.DISCORD_PUBLIC_KEY,
    request.headers.get("x-signature-ed25519"),
    request.headers.get("x-signature-timestamp"),
    body,
  );
  if (!ok) return new Response("Bad request signature.", { status: 401 });

  const interaction = JSON.parse(body);
  if (interaction.type === PING) return json({ type: PONG });

  try {
    const { campaign } = await loadCampaign();
    if (interaction.type === AUTOCOMPLETE) return json({ type: CHOICES, data: { choices: suggest(campaign, interaction.data) } });
    if (interaction.type === COMMAND) return say(runCommand(campaign, interaction.data));
  } catch (e) {
    if (interaction.type === AUTOCOMPLETE) return json({ type: CHOICES, data: { choices: [] } });
    return say("I couldn't read the campaign just now. Try again in a minute.");
  }
  return new Response("Unsupported interaction.", { status: 400 });
}

/* Publishes the command list to Discord. Safe to open more than once:
   it always sends the same fixed list. */
export async function registerCommands(env) {
  if (!env.DISCORD_APPLICATION_ID || !env.DISCORD_BOT_TOKEN) {
    return new Response(
      "Not ready: this needs DISCORD_APPLICATION_ID in wrangler.jsonc and DISCORD_BOT_TOKEN saved as a secret in Cloudflare.\n",
      { status: 503 },
    );
  }
  const res = await fetch(`https://discord.com/api/v10/applications/${encodeURIComponent(env.DISCORD_APPLICATION_ID)}/commands`, {
    method: "PUT",
    headers: { "content-type": "application/json", authorization: `Bot ${env.DISCORD_BOT_TOKEN}` },
    body: JSON.stringify(COMMANDS),
  });
  if (!res.ok) return new Response(`Discord refused the command list (${res.status}). Check the bot token secret.\n`, { status: 502 });
  return new Response(`Commands registered: ${COMMANDS.map((c) => "/" + c.name).join(" ")}\n`);
}
