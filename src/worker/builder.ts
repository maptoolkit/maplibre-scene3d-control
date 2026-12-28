import { BridgeLayer } from "../bridges/BridgeLayer";
import { LandmarkLayer } from "../landmarks/LandmarkLayer";
import { LiftLayer } from "../lifts/LiftLayer";
import type { MeshLayer, Piece } from "../MeshLayer";
import { Takeover } from "../RoadLayer";
import { StyleLines } from "../styleLines";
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
    else if (message.type === "clear") {
      this.run = message.run;
      this.layers.clear();
      this.takeover = this.newTakeover();
    } else this.build(message);
  }

  private add({ id, kind, options, takeover, labels, landmarks }: AddMessage) {
    const known: Known = { layer: undefined as never, gaveCourses: true };
    const all = {
      ...options,
      id,
      lines: () => this.lines?.lines,
      far: () => known.asked?.far ?? true,
      takeover: takeover ? this.takeover : undefined,
      onLabels: labels ? (labels: Extract<FromWorker, { type: "labels" }>["labels"]) => this.post({ type: "labels", labels }) : undefined,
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
      const { built, made } = known.layer.buildFor(this.mirror.map!);
      if (built) {
        known.gaveCourses = courses;
        // The buffer may have room left.
        if (built.mesh.length * 4 < built.mesh.buffer.byteLength) built.mesh = built.mesh.slice();
      }
      const isLate = !built && courses && !known.gaveCourses;
      if (isLate) known.gaveCourses = true;
      const lines = this.lines;
      const rows = lines ? lines.lines.rowsFrom(lines.given) : [];
      if (lines) lines.given += rows.length;
      this.post(
        { type: "done", id, built, made: built || isLate ? made(courses) : undefined, took: performance.now() - start, lines: lines?.id, rows },
        built ? [built.mesh.buffer, ...(built.ribbons ? [built.ribbons.buffer] : [])] : [],
      );
    } catch (error) {
      this.post({ type: "done", id, took: 0, rows: [], error: String((error as Error)?.stack ?? error) });
    }
  }
}
