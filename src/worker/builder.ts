import { BridgeLayer } from "../bridges/BridgeLayer";
import { LandmarkLayer } from "../landmarks/LandmarkLayer";
import { Names } from "../names";
import { LiftLayer } from "../lifts/LiftLayer";
import type { MeshLayer, Piece } from "../MeshLayer";
import { Takeover } from "../RoadLayer";
import { StyleLines } from "../styleLines";
import type { FarWant } from "../tunnels/far";
import { TunnelLayer } from "../tunnels/TunnelLayer";
import { finish, type Steps } from "../mesh";
import { Mirror } from "./mirror";
import type { AddMessage, BuildMessage, First, FirstMessage, FromWorker, ToWorker } from "./protocol";

type Without<T> = T extends unknown ? Omit<T, "run"> : never;
type Answer = Without<FromWorker>;

interface Known {
  layer: MeshLayer<string, Piece>;
  /** The last request, for what the options of a layer ask. */
  asked?: BuildMessage;
  /** The last request for its first lines, and whether it has given any that are still on the map. */
  first?: FirstMessage;
  /** Whether the courses of the last build have been given. */
  gaveCourses: boolean;
}

/** A build goes on for this long (ms), then the messages that have come get their turn. */
const SLICE_MS = 8;
/** So many versions of the style's lines are kept, for the builds that wait. */
const LINES_MAX = 8;

const buffersOf = (...all: (ArrayBuffer | Float32Array | undefined)[]) =>
  all.flatMap((data) => (data ? [data instanceof ArrayBuffer ? data : (data.buffer as ArrayBuffer)] : []));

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
  /** What waits, and the build under way. */
  private waiting: BuildMessage[] = [];
  private work?: Steps<void>;
  private isPaused = false;

  /** `pause` takes messages before it goes on; without it a build is done in one go. */
  constructor(
    private readonly send: (message: FromWorker, transfer?: Transferable[]) => void,
    private readonly pause?: (go: () => void) => void,
  ) {}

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
      this.waiting = [];
      this.work = undefined;
      this.layers.clear();
      this.takeover = this.newTakeover();
      this.names.clear();
    } else if (message.type === "first") {
      const known = this.layers.get(message.id);
      if (known) known.first = message;
      this.answerFirst(message);
    } else {
      this.waiting.push(message);
      if (!this.isPaused) this.advance();
    }
  }

  private advance() {
    const start = performance.now();
    for (;;) {
      const message = this.work ? undefined : this.waiting.shift();
      if (message) this.work = this.build(message);
      if (!this.work) return;
      if (this.work.next().done) this.work = undefined;
      if (!this.pause || performance.now() - start < SLICE_MS) continue;
      this.isPaused = true;
      this.pause(() => {
        this.isPaused = false;
        this.advance();
      });
      return;
    }
  }

  /** The style's lines a request is about. */
  private linesFor({ lines, layers }: BuildMessage | FirstMessage) {
    if (lines === undefined) return undefined;
    if (layers) {
      this.allLines.set(lines, { id: lines, lines: new StyleLines(layers.layers, layers.globalState), given: 0 });
      for (const id of this.allLines.keys()) if (this.allLines.size > LINES_MAX) this.allLines.delete(id);
    }
    return this.allLines.get(lines);
  }

  /** The rows of the style's lines that the map does not have yet. */
  private newRows(lines: Builder["lines"]) {
    const rows = lines ? lines.lines.rowsFrom(lines.given) : [];
    if (lines) lines.given += rows.length;
    return rows;
  }

  /** The lines of what a layer has not built, for the map as it is now. In the middle of a build that one keeps its own lines. */
  private firstOf({ id }: FirstMessage, lines: Builder["lines"]): First | undefined {
    const known = this.layers.get(id);
    if (!known || !this.mirror.map) return undefined;
    const before = this.lines;
    this.lines = lines;
    try {
      const others = [...this.layers.values()].flatMap(({ layer }) => (layer instanceof LandmarkLayer ? [layer.isMadeOf] : []));
      return finish(known.layer.firstSteps(this.mirror.map, others));
    } catch (error) {
      // The build comes anyway.
      console.error(error);
      return undefined;
    } finally {
      this.lines = before;
    }
  }

  private answerFirst(message: FirstMessage) {
    const lines = this.linesFor(message);
    const first = this.firstOf(message, lines);
    this.post({ type: "first", id: message.id, first, lines: lines?.id, rows: this.newRows(lines) }, buffersOf(first?.ribbons, first?.ribbonBoxes));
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

  private *build(message: BuildMessage): Steps<void> {
    const { id, courses } = message;
    let took = 0;
    let isDone = false;
    try {
      const known = this.layers.get(id);
      const { map } = this.mirror;
      if (!known || !map) return this.post({ type: "rested", id });
      known.asked = message;
      this.lines = this.linesFor(message);
      const work = known.layer.buildFor(map);
      let step: ReturnType<typeof work.next>;
      for (;;) {
        const start = performance.now();
        step = work.next();
        took += performance.now() - start;
        if (step.done) break;
        yield;
      }
      const { built, made, rest } = step.value;
      if (built) known.gaveCourses = courses;
      const isLate = !built && courses && !known.gaveCourses;
      if (isLate) known.gaveCourses = true;
      const lines = this.lines;
      // For tiles that have come since, or landmarks without their roads.
      const first = built && known.first ? this.firstOf(known.first, lines) : undefined;
      this.post(
        { type: "done", id, built, first, made: built || isLate ? made(courses) : undefined, took, lines: lines?.id, rows: this.newRows(lines) },
        buffersOf(built?.mesh, built?.boxes, built?.ribbons, built?.ribbonBoxes, first?.ribbons, first?.ribbonBoxes),
      );
      isDone = true;
      yield;
      yield* rest;
      // The roads on landmarks have been first lines of the bridges until now.
      if (built && known.layer instanceof LandmarkLayer) for (const { first } of this.layers.values()) if (first) this.answerFirst(first);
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
