# Old World Campaign connector

A small [MCP](https://modelcontextprotocol.io) server that lets an AI assistant
answer questions about our shared
[Warhammer: The Old World campaign map](https://hobbywitholi.github.io/oldworld/):
whose turn it is, who holds what, where the armies are.

The same answers are available in Discord as slash commands.

It is **read-only**. It cannot move an army, change a score or touch the map.

## What you can ask

| Tool | Answers |
| --- | --- |
| `campaign_status` | The round and where it has got to: who still has to order, or, once revealed, who marched where and which battles need fighting |
| `standings` | Every general ranked by points, with capital and regions held |
| `general_report` | One general: army location, supply line, time camped, capital, regions, roster |
| `region_report` | One region: owner, armies present, neighbours and the kind of route to each |
| `recent_events` | The latest entries from the campaign log |

Try: *"Whose turn is it in the Old World campaign?"*, *"Who is winning?"*,
*"What borders Tilea, and who owns each?"*

## In Discord

`/turn` · `/standings` · `/army` · `/region` · `/events`

Discord sends each command to the Worker as a signed HTTP request and the Worker
answers in the same response, so there is no bot process to host. Requests are
checked against the application's Ed25519 public key; anything unsigned is
refused. Replies switch mentions off, so a name stored in the campaign can never
ping the server.

Setup: put the application's ID and public key in `wrangler.jsonc`, save the bot
token in Cloudflare as a secret named `DISCORD_BOT_TOKEN`, set the application's
Interactions Endpoint URL to `<worker address>/discord`, then open
`<worker address>/discord/register` once to publish the commands.

## How it works

```
AI assistant  --MCP over HTTPS-->  Cloudflare Worker  --one GET-->  Firebase Realtime Database
```

The campaign app keeps the whole campaign as one record in Firebase. The Worker
reads that record, builds an answer from it, and returns it. It runs as a
stateless Worker using `createMcpHandler` from Cloudflare's Agents SDK and the
MCP TypeScript SDK, over Streamable HTTP.

## Design decisions

**It cannot write.** The only request ever made to the campaign database is a
single HTTP `GET`. There is no Firebase SDK and no database credential. A test fails the build if a
write call is ever added.

**Sealed orders stay sealed.** In the campaign, orders are hidden until the host
reveals the round, but they sit in the same record as everything else. Every
answer is therefore built field by field from an allow-list (`src/view.js`)
rather than by passing data through. Before a reveal the connector says only
*who* has ordered, which the campaign's own log already shows. The host
passphrase record and on-screen drafts are never returned. Tests plant marker
values in each private field and check that none appears in any answer.

**It cannot crowd out the live map.** The connector shares the database's
download allowance with the map itself. Answers are cached for five minutes
(`CACHE_SECONDS`), so however often it is asked, it reads the database at most
once every five minutes per Cloudflare location. Each answer says when its data
was read.

**No sign-in.** The data is already public to anyone with the campaign link, and
there is nothing to protect on a server that can only read it.

## Run the tests

```sh
npm install
npm test
```

Tests run against a saved copy in `test/fixture.json`, never the live database.

## Deploy

```sh
npx wrangler login
npm run deploy
```

Wrangler prints the address. Add `/mcp` to the end and add it to your assistant
as a custom connector, for example
`https://oldworld-mcp.<your-subdomain>.workers.dev/mcp`.

To point at a different campaign, change `CAMPAIGN_CODE` in `wrangler.jsonc`.
