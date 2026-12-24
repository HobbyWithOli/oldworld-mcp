/* ---------------------------------------------------------------------
   THE OLD WORLD CAMPAIGN — MCP CONNECTOR (read-only)

   Lets an AI assistant answer questions about the shared campaign map:
   whose turn it is, who holds what, where the armies are.

   It cannot change the campaign. The only request ever made to the
   campaign database is one HTTP GET for the campaign record; there is
   no write to it, no Firebase SDK and no database credential anywhere
   in this project. (discord.js answers the same questions as slash
   commands in Discord.)

   Answers are cached for a few minutes so that heavy use here cannot
   eat into the database's download allowance, which the live map
   shares.
--------------------------------------------------------------------- */

import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { campaignStatus, standings, generalReport, regionReport, recentEvents } from "./view.js";
import { handleInteraction, registerCommands } from "./discord.js";

const STORAGE_KEY = "oldworld-campaign-v3";
const DEFAULT_DB = "https://oldworld-d81c1-default-rtdb.europe-west1.firebasedatabase.app";
const DEFAULT_CODE = "oldworld";
const DEFAULT_CACHE_SECONDS = 300;

function sourceUrl() {
  const db = String(env.FIREBASE_DB_URL || DEFAULT_DB).replace(/\/+$/, "");
  const code = encodeURIComponent(String(env.CAMPAIGN_CODE || DEFAULT_CODE).toLowerCase());
  return `${db}/campaigns/${code}/${STORAGE_KEY}.json`;
}

async function loadCampaign() {
  const url = sourceUrl();
  const ttl = Math.max(30, Number(env.CACHE_SECONDS) || DEFAULT_CACHE_SECONDS);
  const cache = caches.default;
  const cacheKey = new Request(url, { method: "GET" });

  let res = await cache.match(cacheKey);
  if (!res) {
    const upstream = await fetch(url, { method: "GET", headers: { accept: "application/json" } });
    if (!upstream.ok) throw new Error(`The campaign database answered ${upstream.status}.`);
    const body = await upstream.text();
    res = new Response(body, {
      headers: {
        "content-type": "application/json",
        "cache-control": `public, max-age=${ttl}`,
        "x-fetched-at": new Date().toISOString(),
      },
    });
    await cache.put(cacheKey, res.clone());
  }

  const fetchedAt = res.headers.get("x-fetched-at");
  const stored = await res.json();
  if (stored === null) throw new Error("No campaign is stored under that code.");
  /* The app stores the whole campaign as one JSON string. */
  const campaign = typeof stored === "string" ? JSON.parse(stored) : stored;
  return { campaign, fetchedAt, ttl };
}

async function answer(build) {
  try {
    const { campaign, fetchedAt, ttl } = await loadCampaign();
    const data = build(campaign);
    const payload = {
      ...data,
      dataAsOf: fetchedAt,
      freshness: `Read from the live campaign at the time shown; may be up to ${Math.round(ttl / 60)} minutes behind the map.`,
    };
    return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }], isError: !!data.error };
  } catch (e) {
    return { content: [{ type: "text", text: `Could not read the campaign: ${e.message}` }], isError: true };
  }
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

function createServer() {
  const server = new McpServer({ name: "Old World Campaign", version: "1.0.0" });

  server.registerTool(
    "campaign_status",
    {
      title: "Campaign status",
      description:
        "The current round of the Warhammer: The Old World campaign and where it has got to: who still has to give orders, or, once the round is revealed, who marched where and which battles need fighting. Sealed orders are never included.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async () => answer((c) => campaignStatus(c)),
  );

  server.registerTool(
    "standings",
    {
      title: "Standings",
      description: "Every general ranked by campaign points, with their faction, capital and the regions they hold.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async () => answer((c) => standings(c)),
  );

  server.registerTool(
    "general_report",
    {
      title: "General report",
      description:
        "One general's position: where their army is, whose ground it stands on, how long it has been camped, its supply line, their capital, regions held and army roster.",
      inputSchema: { general: z.string().min(1).max(60).describe("The player's name or faction, e.g. \"Oli\" or \"High Elves\"") },
      annotations: READ_ONLY,
    },
    async ({ general }) => answer((c) => generalReport(c, general)),
  );

  server.registerTool(
    "region_report",
    {
      title: "Region report",
      description: "One region of the map: who owns it, whose capital it is, which armies stand there, and the neighbouring regions with the kind of route to each.",
      inputSchema: { region: z.string().min(1).max(60).describe("The region's name, e.g. \"Athel Loren\"") },
      annotations: READ_ONLY,
    },
    async ({ region }) => answer((c) => regionReport(c, region)),
  );

  server.registerTool(
    "recent_events",
    {
      title: "Recent events",
      description: "The latest entries from the campaign's public log, newest first.",
      inputSchema: { limit: z.number().int().min(1).max(30).optional().describe("How many entries, 1 to 30. Default 10.") },
      annotations: READ_ONLY,
    },
    async ({ limit }) => answer((c) => recentEvents(c, limit)),
  );

  return server;
}

const handler = createMcpHandler(createServer);

export default {
  fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === "/") {
      return new Response(
        "Old World Campaign connector (read-only). Add this address with /mcp on the end as a custom connector in your AI assistant.\n",
        { headers: { "content-type": "text/plain; charset=utf-8" } },
      );
    }
    if (pathname === "/discord") return handleInteraction(request, env, loadCampaign);
    if (pathname === "/discord/register") return registerCommands(env);
    return handler(request, env, ctx);
  },
};
