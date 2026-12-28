import type { FilterSpecification } from "maplibre-gl";
import type { Scope, TileOptions } from "../MeshLayer";
import { above } from "../groundLines";
import { finish } from "../mesh";
import { RoadLayer, type LabelOptions, type Takeover } from "../RoadLayer";
import { looksAlong, sidesOf, type Ribbon } from "../styleLines";
import { BRIDGE_PARTS } from "../bridges/frames";
import { BRIDGE_COLORS, type BridgePart, type BridgePiece, type Ground } from "../bridges/types";
import { comeDown, ON_LANDMARK, type LandmarkOptions } from "./decks";

export interface LandmarkLayerOptions extends TileOptions, LabelOptions {
  id: string;
  landmarks: LandmarkOptions;
  /** Whether a layer builds the bridges beside the landmarks and takes them out of the style's lines while there is terrain. */
  bridges: boolean;
  /** Gets the ways on the ground that this layer draws. */
  takeover?: Takeover;
}

/** Of the ways on landmarks, those that the style still draws where the bridges are 3D. */
const NO_BRIDGE = ["all", ON_LANDMARK, ["!=", ["get", "crossing"], "bridge"]] as unknown as FilterSpecification;

/**
 * Draws the roads on the decks of landmarks as the style draws its lines: a bridge with a model of its own gets no
 * generic one, but the map's road. It is there without terrain as well, as the models are.
 */
export class LandmarkLayer extends RoadLayer<BridgePart, BridgePiece> {
  protected readonly onFlat = true;
  protected readonly takeover?: Takeover;

  constructor(private readonly options: LandmarkLayerOptions) {
    super(options.id, options, { parts: BRIDGE_PARTS, defaults: BRIDGE_COLORS });
    this.landmarks = options.landmarks;
    this.takeover = options.takeover;
  }

  protected keyOf({ kind }: BridgePiece) {
    return `${kind}${this.shownKey}`;
  }

  protected pieces(scope: Scope): BridgePiece[] {
    return this.onLandmarks(scope);
  }

  protected build(pieces: BridgePiece[], ground: Ground, scope: Scope): Float32Array {
    const bridges = this.options.bridges && !scope.flat;
    this.takenFrom = bridges ? NO_BRIDGE : ON_LANDMARK;
    const { ways, rest } = this.lift(pieces, ground, scope);
    if (ways.length) {
      const isBridge = ({ properties }: BridgePiece) => bridges && properties?.crossing === "bridge";
      const others = bridges ? this.bridgesBeside(scope) : [];
      const exaggeration = scope.map.getTerrain()?.exaggeration ?? 1;
      comeDown(ways, [...others, ...rest.filter(isBridge)], this.ways(scope, rest), ground, exaggeration);
      this.taken = ways.flatMap(({ stations }) => above(stations, exaggeration)).map((line) => line.map(scope.toMercator));
    } else this.taken = [];
    // A passage through a tower is no tunnel up there.
    const looks = looksAlong(
      pieces.map(({ points, kind, properties = {}, tileZoom = this.tiles.tileZoom }) => ({
        points,
        kind,
        properties: properties.crossing === "tunnel" ? { ...properties, crossing: "bridge" } : properties,
        tileZoom,
      })),
    );
    this.ribbons = ways.map(({ kind, stations }): Ribbon => {
      const sides = sidesOf(stations);
      return { points: stations.map((s, i) => ({ ...s, side: sides[i], offset: s.camber })), looks: looks(kind, stations), whole: true };
    });
    this.course(ways, (i) => this.ribbons[i].points, scope);
    finish(this.label(ways, pieces, scope, this.options));
    return new Float32Array(0);
  }
}
