import { bar, type Vec, type Vertex } from "../mesh";
import { FOOT, growth, SLAB, type Frame, type MeshBuilder, type Spread } from "./frames";
import { closest, familyOf, Grid, type Bridge } from "./network";
import type { Run, Towers } from "./structures";

/** Decks side by side share their towers and trusses up to this gap (m), if both are built like that ... */
const GROUP_GAP = 8;
/** ... or if one of them is a sidewalk or has nothing said of it. */
const ASIDE_GAP = 4;
/** ... and at about the same height (m). */
const SAME_DECK = 2.5;
/** Under or over what already has its towers up to this height (m) a deck is another level of the same bridge. */
const LEVELS = 15;
/** They run along each other like this (cosine). */
const ALONG = 0.9;
/** A truss that stands higher than this (m) above the ground lies under the deck, a lower one beside the road. */
const TRUSS_BELOW_FROM = 18;
/** From this height (m) on a truss is closed over the road. */
const TRUSS_CLOSED = 5.5;

/** A bridge with what the mesh knows of it. */
export interface Deck {
  bridge: Bridge;
  half: number;
  at: (distance: number) => Frame;
  frames: Frame[];
  runs: (Run & { towers?: Towers })[];
}

/** An edge of the decks side by side: how far left of the axis, and which width moves it. */
export interface Side {
  side: number;
  spread?: Spread;
}
export interface Group {
  deck: Deck;
  from: number;
  to: number;
  edges: [left: Side, right: Side];
}

/** Height of a truss with spans of this length (m). */
export const trussHeight = (bridge: Bridge, span: number) =>
  familyOf(bridge.kind) === "path" ? Math.min(3.2, Math.max(1.6, span / 14)) : span < 35 ? Math.max(1.8, span / 12) : Math.min(11, Math.max(5.5, span / 9));

/** Whether the truss of a stretch at this height above the ground lies under the deck. */
export const isDeckTruss = (bridge: Bridge, height: number) => familyOf(bridge.kind) !== "path" && height > TRUSS_BELOW_FROM;

/** What the piers know: whether a stretch has flat arches, and the distance between its piers. */
interface Below {
  isArched: (deck: Deck, run: Run) => boolean;
  spanOf: (deck: Deck, run: Run) => number;
  addArches: (group: Group, run: Run) => void;
}

/** What all decks side by side have in common, once for all of them: towers with cables or stays, trusses, roofs and flat arches. */
export function addShared(mesh: MeshBuilder, decks: Deck[], below: Below) {
  const isShared = (deck: Deck, run: Deck["runs"][number]) =>
    !!run.towers || run.structure === "truss" || run.structure === "covered" || below.isArched(deck, run);
  if (!decks.some((deck) => deck.runs.some((run) => isShared(deck, run)))) return;
  const grid = new Grid<{ deck: Deck; i: number }>(40);
  for (const deck of decks)
    deck.frames.forEach((f, i) => {
      if (i) grid.add((deck.frames[i - 1].x + f.x) / 2, (deck.frames[i - 1].y + f.y) / 2, { deck, i });
    });
  const groups: Group[] = [];
  const todo = decks
    .flatMap((deck) =>
      deck.bridge.carried
        ? []
        : deck.runs.filter((run) => isShared(deck, run)).map((run) => ({ deck, run, level: Math.max(...deck.bridge.stations.map((s) => s.layer)) })),
    )
    // What the others belong to comes first: roads and tracks before paths, the upper level, the longest.
    .sort(
      (a, b) =>
        +(familyOf(a.deck.bridge.kind) === "path") - +(familyOf(b.deck.bridge.kind) === "path") ||
        b.level - a.level ||
        b.run.to - b.run.from - (a.run.to - a.run.from),
    );
  for (const { deck, run } of todo) {
    const length = run.to - run.from;
    const probes = [0.25, 0.5, 0.75].map((t) => deck.at(run.from + length * t));
    if (probes.filter((f) => groups.some((g) => isInside(g, f))).length > 1) continue;
    const group: Group = { deck, from: run.from, to: run.to, edges: edgesOf(deck, run, grid) };
    groups.push(group);
    if (run.towers) addTowers(mesh, group, run.towers);
    else if (run.structure === "truss") addTruss(mesh, group, below.spanOf(deck, run));
    else if (run.structure === "covered") addRoof(mesh, group);
    else below.addArches(group, run);
  }
}

function isInside({ deck, from, to, edges }: Group, f: Frame) {
  const { frames, bridge } = deck;
  for (let i = 1; i < frames.length; i++) {
    if (bridge.stations[i].at < from || bridge.stations[i - 1].at > to) continue;
    const [a, b] = [frames[i - 1], frames[i]];
    const { t, d } = closest([f.x, f.y], [a.x, a.y], [b.x, b.y]);
    if (d > 60 || (t === 0 && i > 1) || (t === 1 && i < frames.length - 1)) continue;
    const side = (f.x - a.x) * a.left[0] + (f.y - a.y) * a.left[1];
    if (side < edges[0].side && side > edges[1].side && Math.abs(a.base + a.deck - f.base - f.deck) < LEVELS) return true;
  }
  return false;
}

/** How far the decks side by side reach, in the middle of what they do along the stretch: straight lines. */
function edgesOf(deck: Deck, run: Run, grid: Grid<{ deck: Deck; i: number }>): [Side, Side] {
  const found: [{ side: number; of: Deck }[], { side: number; of: Deck }[]] = [[], []];
  const length = run.to - run.from;
  const steps = Math.max(3, Math.min(40, Math.round(length / 10)));
  for (let k = 0; k < steps; k++) {
    const f = deck.at(run.from + (length * (k + 0.5)) / steps);
    const beside = new Map<Deck, { side: number; d: number; alike: boolean }>();
    for (const { deck: other, i } of grid.near(f.x, f.y)) {
      if (other === deck) continue;
      const [a, b] = [other.frames[i - 1], other.frames[i]];
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      if (Math.abs(dx * f.dir[0] + dy * f.dir[1]) < ALONG * Math.hypot(dx, dy)) continue;
      const { t, d } = closest([f.x, f.y], [a.x, a.y], [b.x, b.y]);
      if (d >= (beside.get(other)?.d ?? Infinity) || Math.abs(a.base + a.deck + (b.base + b.deck - a.base - a.deck) * t - f.base - f.deck) > SAME_DECK)
        continue;
      const [x, y] = [a.x + dx * t - f.x, a.y + dy * t - f.y];
      // Not one that ends before it gets here.
      if (Math.abs(x * f.dir[0] + y * f.dir[1]) > 2) continue;
      beside.set(other, { side: x * -f.dir[1] + y * f.dir[0], d, alike: other.bridge.stations[i].structure === run.structure });
    }
    const all = [...beside].map(([of, { side, alike }]) => ({ of, from: side - of.half, to: side + of.half, gap: alike ? GROUP_GAP : ASIDE_GAP }));
    let left = { side: deck.half, of: deck };
    let right = { side: -deck.half, of: deck };
    for (const { of, from, to, gap } of all.sort((a, b) => a.from - b.from)) if (to > left.side && from - left.side < gap) left = { side: to, of };
    for (const { of, from, to, gap } of all.sort((a, b) => b.to - a.to)) if (from < right.side && right.side - to < gap) right = { side: from, of };
    found[0].push(left);
    found[1].push(right);
  }
  return found.map((list) => {
    const { side, of } = list.sort((a, b) => a.side - b.side)[list.length >> 1];
    return { side, spread: of.frames[0].spread };
  }) as [Side, Side];
}

/** A point at an edge of the group, `out` metres outside it and `up` above the deck. */
export function onEdge(f: Frame, { side, spread }: Side, sign: number, up: number, out = 0): Vertex {
  const [x, y] = [-f.dir[1], f.dir[0]];
  const at = side + sign * out;
  return [f.x + x * at, f.y + y * at, f.base, f.deck + up, ...growth({ ...f, spread: spread && { ...spread, half: 0.01 } }, [x, y], sign)];
}

/** Half the thickness of a bar along the bridge, across it, upwards. */
const vecs = (f: Frame, half: number): Record<"along" | "across" | "up", Vec> => ({
  along: [f.dir[0] * half, f.dir[1] * half, 0],
  across: [-f.dir[1] * half, f.dir[0] * half, 0],
  up: [0, 0, half],
});

/** An upright post at a point: half its thickness along and across the bridge, down to `bottom` above the deck or into the ground. */
function post(mesh: MeshBuilder, f: Frame, top: Vertex, along: number, across: number, bottom?: number) {
  const foot: Vertex = [...top];
  if (bottom === undefined) [foot[2], foot[3]] = [Math.min(f.ground, f.base), -FOOT];
  else foot[3] = f.deck + bottom;
  bar(mesh, foot, top, vecs(f, along).along, vecs(f, across).across, "structure");
  const { along: a, across: b } = { along: vecs(f, along).along, across: vecs(f, across).across };
  const corner = (i: number, j: number): Vertex => [top[0] + a[0] * i + b[0] * j, top[1] + a[1] * i + b[1] * j, top[2], top[3], top[4], top[5], top[6]];
  mesh.quad(corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1), [0, 0, 1], "structure");
}

/** Towers beside the decks, joined over the road and under it, with main cables and hangers or with stays. */
function addTowers(mesh: MeshBuilder, { deck, from, to, edges }: Group, { at: towers, height, zone, reach }: Towers) {
  const path = familyOf(deck.bridge.kind) === "path";
  const thick = Math.min(3.5, Math.max(path ? 0.2 : 0.6, height / 24));
  const out = thick * 0.6 + 0.2;
  const inView = (s: number) => s >= from - 0.5 && s <= to + 0.5;
  const signs = [1, -1] as const;
  const wire = (s0: number, up0: number, s1: number, up1: number, half: number) => {
    const [a, b] = [deck.at(s0), deck.at(s1)];
    const length = Math.hypot(s1 - s0, up1 - up0) || 1;
    // Square to the wire, also where it is steep.
    const [run, rise] = [(s1 - s0) / length, (up1 - up0) / length];
    signs.forEach((sign, k) => {
      const across = vecs(a, half).across;
      bar(
        mesh,
        onEdge(a, edges[k], sign, up0, out),
        onEdge(b, edges[k], sign, up1, out),
        [-a.dir[0] * rise * half, -a.dir[1] * rise * half, run * half],
        across,
        "steel",
      );
    });
  };
  for (const s of towers) {
    if (!inView(s)) continue;
    const f = deck.at(s);
    signs.forEach((sign, k) => post(mesh, f, onEdge(f, edges[k], sign, height, out), thick * 0.7, thick * 0.5));
    const beam = (up: number, half: number) => {
      const { along, up: tall } = { along: vecs(f, thick * 0.55).along, up: vecs(f, half).up };
      bar(mesh, onEdge(f, edges[0], 1, up, out), onEdge(f, edges[1], -1, up, out), along, tall, "structure");
    };
    beam(-SLAB - 1.5 - thick * 0.6, thick * 0.6);
    // Over the road only where a train or a lorry fits under it.
    if (height > (path ? 3.4 : 7)) beam(height - thick * 0.8, thick * 0.5);
    if (height > 45) beam(height * 0.55, thick * 0.5);
  }
  const cable = Math.min(0.45, Math.max(path ? 0.05 : 0.12, height / 220));
  if (reach) {
    const stays = Math.max(3, Math.min(12, Math.round(reach / 14)));
    for (const s of towers)
      for (const way of [1, -1])
        for (let i = 1; i <= stays; i++) {
          const foot = s + (way * reach * i) / stays;
          if (foot < zone[0] - 1 || foot > zone[1] + 1 || !inView(foot) || !inView(s)) continue;
          wire(s, height * (0.62 + (0.33 * i) / stays), foot, 0.4, cable * 0.7);
        }
    return;
  }
  const [t0, t1] = towers;
  const low = Math.min(2, height * 0.12) + 0.6;
  const heightAt = (s: number) => {
    if (s >= t0 && s <= t1) return low + (height - low) * ((2 * s - t0 - t1) / (t1 - t0)) ** 2;
    const u = s < t0 ? (s - zone[0]) / (t0 - zone[0] || 1) : (zone[1] - s) / (zone[1] - t1 || 1);
    // The side spans hang through a little.
    return 0.3 + (height - 0.3) * (u - 0.5 * u * (1 - u));
  };
  const spans: [number, number, number][] = [
    [zone[0], t0, 8],
    [t0, t1, 20],
    [t1, zone[1], 8],
  ];
  for (const [a, b, n] of spans) {
    if (b - a < 1) continue;
    for (let i = 0; i < n; i++) {
      const [s0, s1] = [a + ((b - a) * i) / n, a + ((b - a) * (i + 1)) / n];
      if (inView(s0) && inView(s1)) wire(s0, heightAt(s0), s1, heightAt(s1), cable);
    }
    const hangers = Math.max(2, Math.round((b - a) / Math.max(path ? 3 : 9, (t1 - t0) / 36)));
    for (let i = 1; i < hangers; i++) {
      const s = a + ((b - a) * i) / hangers;
      const top = heightAt(s);
      if (!inView(s) || top < 1) continue;
      const f = deck.at(s);
      const { along, across } = vecs(f, cable * 0.35);
      signs.forEach((sign, k) => bar(mesh, onEdge(f, edges[k], sign, 0, out), onEdge(f, edges[k], sign, top, out), along, across, "steel"));
    }
  }
}

/** A truss on both sides of the decks, or under them where the bridge is high. */
function addTruss(mesh: MeshBuilder, { deck, from, to, edges }: Group, span: number) {
  const { bridge } = deck;
  const length = to - from;
  const tall = trussHeight(bridge, span);
  const heights = [0.25, 0.5, 0.75].map((t) => deck.at(from + length * t)).map((f) => f.base + f.deck - f.ground);
  const below = isDeckTruss(bridge, Math.max(...heights));
  const [low, high] = below ? [-SLAB - tall, -SLAB - 0.2] : [-0.2, tall];
  const thick = Math.min(0.4, Math.max(0.09, tall / 26));
  const out = below ? -thick : thick + 0.1;
  const panels = Math.max(2, 2 * Math.round(length / (tall * 1.15) / 2));
  const stations = Array.from({ length: panels + 1 }, (_, i) => deck.at(from + (length * i) / panels));
  const member = (a: Frame, up0: number, b: Frame, up1: number, half: number, k: 0 | 1) => {
    const sign = k ? -1 : 1;
    const [p, q] = [onEdge(a, edges[k], sign, up0, out), onEdge(b, edges[k], sign, up1, out)];
    const flat = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const d = Math.hypot(flat, up1 - up0) || 1;
    const [run, rise] = [flat / d, (up1 - up0) / d];
    bar(mesh, p, q, [-a.dir[0] * rise * half, -a.dir[1] * rise * half, run * half], vecs(a, half).across, "steel");
  };
  for (const k of [0, 1] as const)
    for (let i = 0; i < panels; i++) {
      const [a, b] = [stations[i], stations[i + 1]];
      member(a, low, b, low, thick, k);
      const first = !below && i === 0;
      const last = !below && i === panels - 1;
      if (!first && !last) member(a, high, b, high, thick, k);
      // Diagonals up and down in turn; at the ends of a truss beside the road they come up from the deck.
      if (i % 2 === 0) member(a, low, b, high, thick * 0.8, k);
      else member(a, high, b, low, thick * 0.8, k);
      if (i && tall > 2.5) member(a, low, a, high, thick * 0.5, k);
    }
  if (!below && tall < TRUSS_CLOSED) return;
  stations.forEach((f, i) => {
    if (!i || i === panels) return;
    const { along, up } = vecs(f, thick * 0.7);
    bar(mesh, onEdge(f, edges[0], 1, below ? low : high, out), onEdge(f, edges[1], -1, below ? low : high, out), along, up, "steel");
  });
}

/** Posts and a gable roof. */
function addRoof(mesh: MeshBuilder, { deck, from, to, edges }: Group) {
  const length = to - from;
  const width = edges[0].side - edges[1].side;
  const eaves = familyOf(deck.bridge.kind) === "track" ? 5.8 : familyOf(deck.bridge.kind) === "path" ? 2.7 : 4;
  const ridge = eaves + Math.min(4, width * 0.32);
  const over = 0.5;
  const n = Math.max(1, Math.round(length / 4));
  const stations = Array.from({ length: n + 1 }, (_, i) => deck.at(from + (length * i) / n));
  const middle = (f: Frame, up: number): Vertex => {
    const [l, r] = [onEdge(f, edges[0], 1, up), onEdge(f, edges[1], -1, up)];
    const mix = (i: 0 | 1 | 4 | 5) => (l[i]! + r[i]!) / 2;
    return edges[0].spread?.index === edges[1].spread?.index ? [mix(0), mix(1), l[2], l[3], mix(4), mix(5), l[6]] : [mix(0), mix(1), l[2], l[3]];
  };
  stations.forEach((f, i) => {
    ([1, -1] as const).forEach((sign, k) => {
      post(mesh, f, onEdge(f, edges[k], sign, eaves, -0.15), 0.14, 0.14, -SLAB);
      if (!i) return;
      const e = stations[i - 1];
      const slope: Vec = [-f.dir[1] * sign, f.dir[0] * sign, 1.6];
      const drop = eaves - ((ridge - eaves) * over) / (width / 2);
      const [a, b] = [onEdge(e, edges[k], sign, drop, over), onEdge(f, edges[k], sign, drop, over)];
      mesh.quad(a, b, middle(f, ridge), middle(e, ridge), slope, "steel");
      // From below it is as closed as from above.
      const [p, q] = [onEdge(e, edges[k], sign, eaves - 0.3, -0.15), onEdge(f, edges[k], sign, eaves - 0.3, -0.15)];
      const [r, s] = [onEdge(f, edges[k], sign, eaves, -0.15), onEdge(e, edges[k], sign, eaves, -0.15)];
      mesh.quad(p, q, r, s, [slope[0], slope[1], 0], "structure");
    });
    if (i !== 0 && i !== n) return;
    const sign = i ? 1 : -1;
    mesh.quad(
      onEdge(f, edges[0], 1, eaves),
      onEdge(f, edges[1], -1, eaves),
      middle(f, ridge),
      middle(f, ridge),
      [f.dir[0] * sign, f.dir[1] * sign, 0],
      "structure",
    );
  });
}
