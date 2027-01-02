import { BridgeLayer } from "../bridges/BridgeLayer";
import { LandmarkLayer } from "../landmarks/LandmarkLayer";
import { Names } from "../names";
import { LiftLayer } from "../lifts/LiftLayer";
import type { MeshLayer, Piece } from "../MeshLayer";
import { Takeover } from "../RoadLayer";
import { StyleLines } from "../styleLines";
import type { FarWant } from "../tunnels/far";
import { TunnelLayer } from "../tunnels/TunnelLayer";
import { Mirror } from "./mirror";
import type { AddMessage, BuildMessage, FromWorker, ToWorker } from "./protocol";

type Without<T> = T extends unknown ? Omit<T, "run"> : never;
type Answer = Without<FromWorker>;

interface Known {
  layer: MeshLayer<string, Piece>;
  /** The last request, for what the options of a layer ask. */
  asked?: BuildMessage;
  /** Whether the courses of the last build have been given. */
  gaveCourses: boolean;
}

/** The side of the worker: the same layers as on the map, but for a view of it, and what they build goes back. */
export class Builder {
  private readonly mirror = new Mirror();
  private readonly layers = new Map<string, Known>();
  private takeover = this.newTakeover();
  /** By the source layer of the names. */
  private names = new Map<string, Names>();
  private lines?: { id: number; lines: StyleLines; given: number };
  private readonly allLines = new Map<number, NonNullable<Builder["lines"]>>();

  private run = 0;

  constructor(private readonly send: (message: FromWorker, transfer?: Transferable[]) => void) {}

  private post(message: Answer, transfer?: Transferable[]) {
    this.send({ ...message, run: this.run } as FromWorker, transfer);
  }

  private newTakeover() {
    return new Takeover((cut) => this.post({ type: "ground", cut }));
  }

  take(message: ToWorker) {
    if (message.type === "view") this.mirror.take(message);
    else if (message.type === "add") this.add(message);
    else if (message.type === "remove") this.layers.delete(message.id);
    else if (message.type === "far") this.give(message);
    else if (message.type === "clear") {
      this.run = message.run;
      this.layers.clear();
      this.takeover = this.newTakeover();
      this.names.clear();
    } else this.build(message);
  }

  private give({ id, gift }: Extract<ToWorker, { type: "far" }>) {
    const layer = this.layers.get(id)?.layer as unknown as TunnelLayer | undefined;
    if (layer?.far?.give(gift)) this.post({ type: "far", id, wants: [] });
  }

  private namesOf(labelLayer: string) {
    let names = this.names.get(labelLayer);
    if (!names) this.names.set(labelLayer, (names = new Names(labelLayer, (names) => this.post({ type: "names", ...names }))));
    return names;
  }

  private add({ id, kind, options, takeover, labels, names, landmarks }: AddMessage) {
    const known: Known = { layer: undefined as never, gaveCourses: true };
    const all = {
      ...options,
      id,
      lines: () => this.lines?.lines,
      takeover: takeover ? this.takeover : undefined,
      onLabels: labels ? (labels: Extract<FromWorker, { type: "labels" }>["labels"]) => this.post({ type: "labels", labels }) : undefined,
      names: names === undefined ? undefined : this.namesOf(names),
      loadFar: kind === "tunnels" ? (wants: FarWant[]) => this.post({ type: "far", id, wants }) : undefined,
      landmarks: landmarks && { source: landmarks, shown: () => !!known.asked?.shown, decks: () => known.asked?.decks },
    } as never;
    known.layer = (kind === "bridges"
      ? new BridgeLayer(all)
      : kind === "tunnels"
        ? new TunnelLayer(all)
        : kind === "lifts"
          ? new LiftLayer(all)
          : new LandmarkLayer(all)) as unknown as Known["layer"];
    this.layers.set(id, known);
  }

  private build(message: BuildMessage) {
    const { id, courses } = message;
    const start = performance.now();
    let isDone = false;
    try {
      const known = this.layers.get(id)!;
      known.asked = message;
      if (message.lines !== undefined) {
        const { layers } = message;
        if (layers) {
          this.allLines.clear();
          this.allLines.set(message.lines, { id: message.lines, lines: new StyleLines(layers.layers, layers.globalState), given: 0 });
        }
      }
      this.lines = message.lines === undefined ? undefined : this.allLines.get(message.lines);
      const { built, made, rest } = known.layer.buildFor(this.mirror.map!);
      if (built) known.gaveCourses = courses;
      const isLate = !built && courses && !known.gaveCourses;
      if (isLate) known.gaveCourses = true;
      const lines = this.lines;
      const rows = lines ? lines.lines.rowsFrom(lines.given) : [];
      if (lines) lines.given += rows.length;
      this.post(
        { type: "done", id, built, made: built || isLate ? made(courses) : undefined, took: performance.now() - start, lines: lines?.id, rows },
        built ? [built.mesh, ...[built.boxes, built.ribbons, built.ribbonBoxes].flatMap((data) => (data ? [data.buffer as ArrayBuffer] : []))] : [],
      );
      isDone = true;
      rest();
      this.post({ type: "rested", id });
    } catch (error) {
      if (isDone) {
        this.post({ type: "rested", id });
        return console.error(error);
      }
      this.post({ type: "done", id, took: 0, rows: [], error: String((error as Error)?.stack ?? error) });
    }
  }
}
