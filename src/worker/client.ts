import type { Map as MaplibreMap } from "maplibre-gl";
import type { DeckLabels } from "../bridges/labels";
import type { GroundCut } from "../groundLines";
import type { Remote, RemoteDone, RemoteWish } from "../MeshLayer";
import { StyleLines } from "../styleLines";
import type { FarGift, FarWant } from "../tunnels/far";
import type { AddMessage, FromWorker, ToWorker } from "./protocol";
import { ViewReader } from "./view";

/** What a layer is over there, and what of its options changes from build to build. */
export interface RemoteLayer {
  message: Omit<AddMessage, "type" | "id">;
  shown?: () => boolean;
  decks?: () => string;
  /** Loads tiles beyond the view for it. */
  loadFar?: (wants: FarWant[], give: (gift: FarGift) => void) => void;
  /** All of these have come. */
  onFar?: () => void;
}

export interface RemoteEvents {
  onGround: (cut: GroundCut) => void;
  onLabels: (labels: DeckLabels) => void;
  onNames: (names: { cut?: GroundCut; labels?: DeckLabels }) => void;
}

/** What it needs of a `Worker`. */
export type Port = Pick<Worker, "postMessage" | "terminate" | "onmessage" | "onerror">;

/** The options of a layer that are plain values. */
export const plain = (options: object): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(options).filter(([, v]) => v !== undefined && typeof v !== "function" && (v === null || typeof v !== "object" || Array.isArray(v))),
  );

/**
 * Lets a worker build what the layers draw: a city's bridges take a phone seconds, in which the map would stutter. Where
 * there is no worker, or this version of MapLibre keeps its tiles in another way, it says so and the layers build themselves.
 */
export class RemoteBuilds implements Remote {
  private port?: Port;
  private broken = false;
  private reader = new ViewReader();
  /** Whether the worker has the map as it is. */
  private fresh = false;
  private sources = new Set<string>();
  /** Builds that are not all done yet: names and symbols come after the mesh. */
  private open = 0;
  /** The layers that wait for tiles beyond the view. */
  private readonly looking = new Set<string>();
  private readonly layers = new Map<string, RemoteLayer & { added: boolean; answer?: (done?: RemoteDone) => void }>();
  /** The style's lines the worker has, and the same with the rows it has given them. */
  private lines?: { from: StyleLines; id: number; drawn: StyleLines };
  private count = 0;
  private run = 0;

  constructor(
    private readonly map: MaplibreMap,
    private readonly create: () => Port,
    private readonly events: RemoteEvents,
  ) {
    for (const type of ["data", "render", "move"] as const) map.on(type, this.onChange);
  }

  private onChange = () => {
    this.fresh = false;
  };

  get isWorking() {
    return !!this.port && !this.broken;
  }

  /** Whether nothing is under way, names and symbols included. */
  get isIdle() {
    return !this.open && !this.looking.size;
  }

  add(id: string, layer: RemoteLayer) {
    this.layers.set(id, { ...layer, added: false });
  }

  remove(id: string) {
    if (this.layers.get(id)?.added) this.post({ type: "remove", id });
    this.layers.delete(id);
    this.looking.delete(id);
  }

  request(id: string, { lines, sources, courses }: RemoteWish, answer: (done?: RemoteDone) => void): boolean {
    const layer = this.layers.get(id);
    if (this.broken || !layer) return false;
    for (const source of sources)
      if (!this.sources.has(source)) {
        this.sources.add(source);
        this.fresh = false;
      }
    try {
      if (!this.fresh) {
        const message = this.reader.read(this.map, [...this.sources]);
        if (!message) {
          this.fail();
          return false;
        }
        if (!this.port) {
          this.port = this.start();
          this.post({ type: "clear", run: this.run });
        }
        this.post(message, [...message.tiles.map(({ buffer }) => buffer), ...message.dems.map(({ data }) => data.buffer as ArrayBuffer)]);
        this.fresh = true;
      }
      if (!layer.added) {
        layer.added = true;
        this.post({ type: "add", id, ...layer.message });
      }
      const isNew = !!lines && lines !== this.lines?.from;
      if (isNew) this.lines = { from: lines, id: ++this.count, drawn: new StyleLines(lines.spec, lines.globalState) };
      layer.answer = answer;
      this.open++;
      this.post({
        type: "build",
        id,
        lines: lines && this.lines!.id,
        layers: isNew ? { layers: lines.spec, globalState: lines.globalState } : undefined,
        shown: layer.shown?.() ?? false,
        decks: layer.decks?.(),
        courses,
      });
      return true;
    } catch (error) {
      layer.answer = undefined;
      this.fail(error);
      return false;
    }
  }

  private start(): Port {
    const port = this.create();
    port.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      if (port === this.port) this.take(data);
    };
    // A page's security policy may forbid workers.
    port.onerror = (e) => {
      e.preventDefault?.();
      if (port === this.port) this.fail(e.message);
    };
    return port;
  }

  private post(message: ToWorker, transfer: Transferable[] = []) {
    this.port?.postMessage(message, transfer);
  }

  private take(message: FromWorker) {
    // Still of the last scene.
    if (message.run !== this.run) return;
    if (message.type === "ground") this.events.onGround(message.cut);
    else if (message.type === "labels") this.events.onLabels(message.labels);
    else if (message.type === "names") this.events.onNames(message);
    else if (message.type === "rested") this.open--;
    else if (message.type === "far") {
      const { id, wants } = message;
      const layer = this.layers.get(id);
      if (!layer) return;
      if (!wants.length) {
        this.looking.delete(id);
        layer.onFar?.();
        return;
      }
      this.looking.add(id);
      layer.loadFar?.(wants, (gift) => {
        const { data } = gift;
        if (this.layers.get(id) === layer) this.post({ type: "far", id, gift }, data ? [data] : []);
      });
    } else {
      const { id, built, made, took, rows, error } = message;
      if (error !== undefined) {
        this.fail(error);
        return;
      }
      const lines = message.lines === this.lines?.id ? this.lines?.drawn : undefined;
      lines?.addRows(rows);
      const layer = this.layers.get(id);
      const answer = layer?.answer;
      if (!layer || !answer) return;
      layer.answer = undefined;
      // Built with lines the style no longer has: the next build comes anyway, and only the rows it names are known.
      answer(built && message.lines !== undefined && !lines ? { took } : { built, made, took, lines });
    }
  }

  /** From now on the layers build themselves, also what they are waiting for. */
  private fail(error?: unknown) {
    if (this.broken) return;
    this.broken = true;
    this.open = 0;
    this.looking.clear();
    if (error !== undefined) console.warn("Scene3dControl: no worker for the bridges, tunnels and lifts, the map builds them itself.", error);
    this.port?.terminate();
    this.port = undefined;
    const waiting = [...this.layers.values()].flatMap(({ answer }) => (answer ? [answer] : []));
    for (const layer of this.layers.values()) layer.answer = undefined;
    for (const answer of waiting) answer();
  }

  /** Forgets the layers; the worker stays for those of the next style. */
  clear() {
    this.layers.clear();
    this.sources.clear();
    this.open = 0;
    this.looking.clear();
    this.fresh = false;
    this.post({ type: "clear", run: ++this.run });
  }

  destroy() {
    for (const type of ["data", "render", "move"] as const) this.map.off(type, this.onChange);
    this.port?.terminate();
    this.port = undefined;
    this.broken = true;
    this.layers.clear();
  }
}
