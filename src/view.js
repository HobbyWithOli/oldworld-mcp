/* ---------------------------------------------------------------------
   WHAT AN ASSISTANT IS ALLOWED TO SEE

   Every tool answer is built here, field by field, from the stored
   campaign. Nothing is passed through wholesale, so a field added to
   the campaign later stays private until someone chooses to show it.

   Never shown, whatever the state of the round:
     - turn.orders and turn.claims  sealed until the host reveals
     - hostAuth                     the host passphrase record
     - draft, live, roll            work in progress on someone's screen

   Before a reveal the only thing said about orders is WHO has given
   them — the campaign's own public log already says that much.
--------------------------------------------------------------------- */

const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const arr = (v) => (Array.isArray(v) ? v : []);
const norm = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function index(c) {
  const generals = arr(c.generals);
  const territories = arr(c.territories);
  const gById = new Map(generals.map((g) => [g.id, g]));
  const tById = new Map(territories.map((t) => [t.id, t]));
  return {
    generals,
    territories,
    gName: (id) => (id ? gById.get(id)?.name ?? "an unknown general" : null),
    tName: (id) => (id ? tById.get(id)?.name ?? "an unknown region" : null),
  };
}

/* Match on what a player would actually type: "Oli", "oli", "Bretonnia". */
export function findGeneral(c, query) {
  const q = norm(query);
  if (!q) return null;
  const gs = arr(c.generals);
  return (
    gs.find((g) => norm(g.name) === q) ||
    gs.find((g) => norm(g.faction) === q) ||
    gs.find((g) => norm(g.name).startsWith(q)) ||
    gs.find((g) => norm(g.faction).includes(q)) ||
    null
  );
}

export function findRegion(c, query) {
  const q = norm(query);
  if (!q) return null;
  const ts = arr(c.territories);
  return (
    ts.find((t) => norm(t.name) === q) ||
    ts.find((t) => norm(t.name).startsWith(q)) ||
    ts.find((t) => norm(t.name).includes(q)) ||
    null
  );
}

const heldBy = (c, gid) =>
  Object.entries(obj(c.ownership)).filter(([, o]) => o === gid).map(([t]) => t);

function describeMove(ix, m) {
  const who = ix.gName(m.generalId);
  if (m.held) {
    return { general: who, action: "held", at: ix.tName(m.from), roundsCamped: m.idle ?? null };
  }
  return {
    general: who,
    action: "marched",
    from: ix.tName(m.from),
    to: ix.tName(m.to),
    by: m.kind ?? null,
    marchRoll: m.roll ? { result: m.roll.title, effect: m.roll.effect, total: m.roll.n } : null,
  };
}

export function campaignStatus(c) {
  const ix = index(c);
  const turn = obj(c.turn);
  const revealed = !!turn.reveal;
  const out = { campaign: c.title ?? "The Old World Campaign", round: c.round ?? 0 };

  if (!turn.running) {
    out.phase = "between rounds";
    out.summary = "No round is running. The host starts the next one.";
    return out;
  }

  if (!revealed) {
    /* Sealed. Names only — never what was ordered. */
    const given = Object.keys(obj(turn.orders));
    const waiting = ix.generals.filter((g) => !given.includes(g.id));
    out.phase = "orders being given";
    out.ordersIn = ix.generals.filter((g) => given.includes(g.id)).map((g) => g.name);
    out.stillToOrder = waiting.map((g) => g.name);
    out.nextToOrder = waiting[0]?.name ?? null;
    out.summary = waiting.length
      ? `Waiting on ${waiting[0].name} to give orders.`
      : "All orders are in. The host can reveal the round.";
    out.note = "Orders are sealed until the reveal, so what each general ordered is not available.";
    return out;
  }

  const rev = obj(turn.reveal);
  out.phase = "revealed";
  out.moves = arr(rev.moves).map((m) => describeMove(ix, m));
  out.battles = arr(turn.battles).map((b) => {
    const mo = obj(b.motive);
    return {
      region: ix.tName(b.region),
      between: arr(b.generals).map(ix.gName),
      attackers: arr(mo.attackers).map(ix.gName),
      defenders: arr(mo.defenders).map(ix.gName),
      groundOwnedBy: ix.gName(mo.owner),
      isCapitalOf: ix.gName(mo.capitalOf),
    };
  });
  out.groundTaken = arr(rev.tookGround).map((t) => ({
    general: ix.gName(t.generalId), region: ix.tName(t.region), from: ix.gName(t.from),
  }));
  out.claimsContested = arr(rev.brokenClaims).map((b) => ({
    claimant: ix.gName(b.generalId), region: ix.tName(b.region), contestedBy: arr(b.by).map(ix.gName),
  }));
  out.summary = out.battles.length
    ? `Round ${out.round} is revealed. ${out.battles.length} battle(s) to fight.`
    : `Round ${out.round} is revealed. No battles this round.`;
  return out;
}

export function standings(c) {
  const ix = index(c);
  const pts = obj(c.points);
  const rows = ix.generals.map((g) => {
    const held = heldBy(c, g.id);
    return {
      general: g.name,
      faction: g.faction,
      points: Number(pts[g.id] ?? 0),
      regionsHeld: held.length,
      regions: held.map(ix.tName).sort(),
      capital: ix.tName(obj(c.capitals)[g.id]),
    };
  });
  rows.sort((a, b) => b.points - a.points || b.regionsHeld - a.regionsHeld || a.general.localeCompare(b.general));
  return { campaign: c.title ?? null, round: c.round ?? 0, standings: rows };
}

function rosterSummary(roster) {
  const units = arr(obj(roster).units);
  if (!units.length) return null;
  return units.map((u) => ({
    unit: u.name,
    models: u.n ?? 1,
    category: u.cat ?? null,
  }));
}

export function generalReport(c, query) {
  const g = findGeneral(c, query);
  if (!g) {
    return { error: `No general matches "${query}".`, generals: arr(c.generals).map((x) => `${x.name} (${x.faction})`) };
  }
  const ix = index(c);
  const at = obj(c.armies)[g.id] ?? null;
  const capital = obj(c.capitals)[g.id] ?? null;
  const groundOwner = at ? obj(c.ownership)[at] ?? null : null;
  const eff = obj(c.effects)[g.id];
  const held = heldBy(c, g.id);
  const sharing = at
    ? Object.entries(obj(c.armies)).filter(([id, t]) => t === at && id !== g.id).map(([id]) => ix.gName(id))
    : [];
  return {
    general: g.name,
    faction: g.faction,
    isHost: c.hostId === g.id,
    points: Number(obj(c.points)[g.id] ?? 0),
    army: {
      location: ix.tName(at),
      groundOwnedBy: ix.gName(groundOwner) ?? "nobody",
      otherArmiesHere: sharing,
      consecutiveRoundsCamped: Number(obj(c.idle)[g.id] ?? 0),
      supplyLine: eff?.supply
        ? { connectedToCapital: !!eff.supply.connected, length: eff.supply.length ?? 0, asOf: "last march roll" }
        : null,
      lastMarchRoll: eff ? { result: eff.title, effect: eff.effect, total: eff.n } : null,
    },
    capital: { region: ix.tName(capital), stillHeld: capital ? obj(c.ownership)[capital] === g.id : null },
    regionsHeld: held.map(ix.tName).sort(),
    roster: rosterSummary(obj(c.rosters)[g.id]),
  };
}

export function regionReport(c, query) {
  const t = findRegion(c, query);
  if (!t) {
    return { error: `No region matches "${query}".`, regions: arr(c.territories).map((x) => x.name).sort() };
  }
  const ix = index(c);
  const owner = obj(c.ownership)[t.id] ?? null;
  const capitalOf = Object.entries(obj(c.capitals)).filter(([, r]) => r === t.id).map(([id]) => ix.gName(id));
  const armies = Object.entries(obj(c.armies)).filter(([, r]) => r === t.id).map(([id]) => ix.gName(id));
  const neighbours = arr(c.routes)
    .filter((r) => r.a === t.id || r.b === t.id)
    .map((r) => {
      const other = r.a === t.id ? r.b : r.a;
      return { region: ix.tName(other), route: r.kind ?? "land", ownedBy: ix.gName(obj(c.ownership)[other]) ?? "nobody" };
    })
    .sort((a, b) => a.region.localeCompare(b.region));
  return {
    region: t.name,
    ownedBy: ix.gName(owner) ?? "nobody",
    capitalOf,
    armiesHere: armies,
    neighbours,
  };
}

export function recentEvents(c, limit = 10) {
  const n = Math.max(1, Math.min(30, Math.floor(Number(limit) || 10)));
  const events = arr(c.log)
    .filter((e) => e && !e.undone && typeof e.text === "string")
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
    .slice(0, n)
    .map((e) => ({ when: e.at ? new Date(e.at).toISOString() : null, event: e.text }));
  return { round: c.round ?? 0, newestFirst: events };
}
