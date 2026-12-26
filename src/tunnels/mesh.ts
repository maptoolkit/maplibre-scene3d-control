import { MeshBuilder, type Vec, type Vertex } from "../mesh";
import type { Portal, Tunnel, TunnelStation } from "./tunnels";
import { PORTAL_HEIGHTS, widthOf, type TunnelPart } from "./types";

export const TUNNEL_PARTS: readonly TunnelPart[] = ["portal", "mouth"];
/** Thickness (m) of a portal's frame, and how far behind its front the dark begins. */
const FRAME = 0.8;
const RECESS = 1.2;
/** The portal reaches this far into the ground. */
const FOOT = 3;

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

/** The portals. Below the ground the tunnels are lines of the style, see TunnelLayer. */
export function buildTunnelMesh(tunnels: Tunnel[]): Float32Array {
  const mesh = new MeshBuilder(TUNNEL_PARTS);
  for (const tunnel of tunnels) for (const portal of tunnel.portals) addPortal(mesh, portal, widthOf(tunnel), PORTAL_HEIGHTS[tunnel.kind]);
  return mesh.result();
}
