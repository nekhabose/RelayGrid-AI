import { httpJson } from './http';
import type { GeocodeResult, HealthStatus, MapsProvider } from './types';

/**
 * Geocoding + distance over a generic HTTP geocoder (spec §13 / Workstream G2.8).
 * Modeled on the common `{ features: [{ geometry, place_name }] }` shape (Mapbox /
 * Nominatim style). Distance is computed locally with the haversine formula — no
 * second round-trip needed and no dependency on a routing API for the great-circle
 * estimate the matching engine uses.
 */
export interface HttpMapsOptions {
  apiKey: string;
  /** Forward-geocode endpoint template with `{q}`; a fake server URL in tests. */
  geocodeUrl: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface GeocodeResponse {
  features?: { center?: [number, number]; place_name?: string }[];
  lat?: number;
  lng?: number;
  normalized?: string;
}

const R_MILES = 3958.7613;
const toRad = (d: number) => (d * Math.PI) / 180;

export class HttpMapsProvider implements MapsProvider {
  readonly name = 'http-maps';
  private readonly opts: Required<HttpMapsOptions>;

  constructor(options: HttpMapsOptions) {
    this.opts = {
      apiKey: options.apiKey,
      geocodeUrl: options.geocodeUrl,
      timeoutMs: options.timeoutMs ?? 15_000,
      fetchImpl: options.fetchImpl ?? fetch,
    };
  }

  async health(): Promise<HealthStatus> {
    return { provider: this.name, healthy: true };
  }

  async geocode(address: string): Promise<GeocodeResult> {
    const url = this.opts.geocodeUrl
      .replace('{q}', encodeURIComponent(address))
      .replace('{key}', encodeURIComponent(this.opts.apiKey));
    const json = await httpJson<GeocodeResponse>(url, {
      provider: 'maps',
      timeoutMs: this.opts.timeoutMs,
      fetchImpl: this.opts.fetchImpl,
    });
    const feature = json.features?.[0];
    if (feature?.center) {
      return { lng: feature.center[0], lat: feature.center[1], normalized: feature.place_name ?? address };
    }
    if (typeof json.lat === 'number' && typeof json.lng === 'number') {
      return { lat: json.lat, lng: json.lng, normalized: json.normalized ?? address };
    }
    throw new Error(`maps: no geocode result for "${address}"`);
  }

  async distanceMiles(a: GeocodeResult, b: GeocodeResult): Promise<number> {
    const dLat = toRad(b.lat - a.lat);
    const dLng = toRad(b.lng - a.lng);
    const h =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R_MILES * Math.asin(Math.min(1, Math.sqrt(h)));
  }
}
