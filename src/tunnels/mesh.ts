import { MeshBuilder, VERTEX_FLOATS, type Vec, type Vertex } from "../mesh";
import type { Portal, Tunnel, TunnelStation } from "./tunnels";
import { TUNNEL_PROFILES, widthOf, type TunnelPart } from "./types";

export const TUNNEL_PARTS: readonly TunnelPart[] = ["portal", "mouth", "motorway", "road", "rail", "path"];
/** Thickness (m) of a portal's frame, and how far behind its front the dark begins. */
const FRAME = 0.8;
const RECESS = 1.2;
/** The portal reaches this far into the ground. */
const FOOT = 3;
/** Width of a line as a share of what runs in it; tracks lie many side by side. */
const SHARE: Record<TunnelPart, number> = { portal: 1, mouth: 1, motorway: 0.7, road: 0.6, rail: 0.45, path: 0.6 };
/** Length (m) of a dash and of the gap behind it, at the zoom where a road has its real width. */
const DASH = 14;
const GAP = 9;

const direction = (a: TunnelStation, b: TunnelStation): [number, number] => {
  const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  return [(b.x - a.x) / d, (b.y - a.y) / d];
};

/** A frame around the mouth, and behind it a box until the ground covers it. */
function addPortal(mesh: MeshBuilder<TunnelPart>, portal: Portal, width: number, height: number) {
  const inner = width / 2 + 0.3;
  const outer = inner + FRAME;
  const [first] = portal;
  const [dx, dy] = direction(first, portal[portal.length - 1]);
  const at = (s: TunnelStation, side: number, up: number, along = 0): Vertex => [s.x - dy * side + dx * along, s.y + dx * side + dy * along, s.base, up];
  const front: Vec = [-dx, -dy, 0];
  const top = first.roof;
  for (const s of [1, -1]) {
    mesh.quad(at(first, s * inner, -FOOT), at(first, s * outer, -FOOT), at(first, s * outer, top), at(first, s * inner, top), front, "portal");
    mesh.quad(
      at(first, s * inner, -FOOT),
      at(first, s * inner, -FOOT, RECESS),
      at(first, s * inner, height, RECESS),
      at(first, s * inner, height),
      [dy * s, -dx * s, 0],
      "portal",
    );
  }
  mesh.quad(at(first, -inner, height), at(first, inner, height), at(first, inner, top), at(first, -inner, top), front, "portal");
  mesh.quad(at(first, -inner, height), at(first, inner, height), at(first, inner, height, RECESS), at(first, -inner, height, RECESS), [0, 0, -1], "portal");
  mesh.quad(
    at(first, -inner, -FOOT, RECESS),
    at(first, inner, -FOOT, RECESS),
    at(first, inner, height, RECESS),
    at(first, -inner, height, RECESS),
    front,
    "mouth",
  );
  for (let i = 1; i < portal.length; i++) {
    const [a, b] = [portal[i - 1], portal[i]];
    mesh.quad(at(a, -outer, a.roof), at(a, outer, a.roof), at(b, outer, b.roof), at(b, -outer, b.roof), [0, 0, 1], "portal");
    for (const s of [1, -1])
      mesh.quad(at(a, s * outer, -FOOT), at(b, s * outer, -FOOT), at(b, s * outer, b.roof), at(a, s * outer, a.roof), [-dy * s, dx * s, 0], "portal");
  }
}

/** The line of a tunnel, `half` to each side; with dashes only every other stretch of it. */
function addLine(mesh: MeshBuilder<TunnelPart>, stations: TunnelStation[], half: number, part: TunnelPart, dash?: [length: number, gap: number]) {
  const sides = stations.map((_, i): [number, number] => {
    const [ax, ay] = direction(stations[Math.max(0, i - 1)], stations[Math.max(1, i)]);
    const [bx, by] = direction(stations[Math.min(stations.length - 2, i)], stations[Math.min(stations.length - 1, i + 1)]);
    const [x, y] = [ax + bx, ay + by];
    const l = Math.hypot(x, y);
    if (l < 0.5) return [-by * half, bx * half];
    // Longer in a bend, so that the line keeps its width.
    const scale = half / Math.max(0.6, (x * bx + y * by) / l) / l;
    return [-y * scale, x * scale];
  });
  for (let i = 1; i < stations.length; i++) {
    const [a, b] = [stations[i - 1], stations[i]];
    const edge = (at: number, s: number): Vertex => {
      const t = (at - a.at) / (b.at - a.at || 1);
      const mix = (p: number, q: number) => p + (q - p) * t;
      return [mix(a.x + sides[i - 1][0] * s, b.x + sides[i][0] * s), mix(a.y + sides[i - 1][1] * s, b.y + sides[i][1] * s), mix(a.base, b.base), 0];
    };
    const stretch = (from: number, to: number) => {
      if (to - from > 0.01) mesh.quad(edge(from, -1), edge(from, 1), edge(to, 1), edge(to, -1), [0, 0, 1], part);
    };
    if (!dash) stretch(a.at, b.at);
    else
      for (let k = Math.floor(a.at / (dash[0] + dash[1])); k * (dash[0] + dash[1]) < b.at; k++)
        stretch(Math.max(a.at, k * (dash[0] + dash[1])), Math.min(b.at, k * (dash[0] + dash[1]) + dash[0]));
  }
}

/** Portals and, as the last `buried` vertices, the lines under the ground, `grow` times as wide as built. */
export function buildTunnelMesh(tunnels: Tunnel[], { grow = 1, line = "solid" }: { grow?: number; line?: "dashed" | "solid" | "none" } = {}) {
  const mesh = new MeshBuilder(TUNNEL_PARTS);
  for (const tunnel of tunnels) for (const portal of tunnel.portals) addPortal(mesh, portal, widthOf(tunnel), TUNNEL_PROFILES[tunnel.kind].height);
  const solid = mesh.result().length;
  if (line !== "none")
    for (const tunnel of tunnels) {
      const { part } = TUNNEL_PROFILES[tunnel.kind];
      addLine(mesh, tunnel.stations, (widthOf(tunnel) / 2) * SHARE[part] * grow, part, line === "dashed" ? [DASH * grow, GAP * grow] : undefined);
    }
  const vertices = mesh.result();
  return { vertices, buried: (vertices.length - solid) / VERTEX_FLOATS };
}
