/** What the builds need of MapLibre's `LngLat` and `MercatorCoordinate`, with the same arithmetic: they also run in a worker, which has no MapLibre. */
const EARTH_CIRCUMFERENCE = 2 * Math.PI * 6371008.8;

export class LngLat {
  constructor(
    readonly lng: number,
    readonly lat: number,
  ) {}
  toArray(): [number, number] {
    return [this.lng, this.lat];
  }
}

export class MercatorCoordinate {
  constructor(
    readonly x: number,
    readonly y: number,
  ) {}
  static fromLngLat({ lng, lat }: { lng: number; lat: number }) {
    return new MercatorCoordinate((180 + lng) / 360, (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360);
  }
  toLngLat(): LngLat {
    return new LngLat(this.x * 360 - 180, (360 / Math.PI) * Math.atan(Math.exp(((180 - this.y * 360) * Math.PI) / 180)) - 90);
  }
  meterInMercatorCoordinateUnits(): number {
    return (1 / EARTH_CIRCUMFERENCE) * (1 / Math.cos((this.toLngLat().lat * Math.PI) / 180));
  }
}
