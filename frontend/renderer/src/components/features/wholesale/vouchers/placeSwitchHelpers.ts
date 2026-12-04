import { type Receiving } from "../receiving/receivings";
import { type Shipment } from "../delivery/shipments";

export type PlaceChoice = { shipment: Shipment; stop: Shipment["stops"][number] };

/** Places that are not a gate and have no count yet: any of them can still be counted. */
export function otherPlaces(
  shipments: Shipment[],
  receivings: Receiving[],
): PlaceChoice[] {
  return shipments.flatMap((shipment) =>
    shipment.stops
      .filter(
        (stop) =>
          !stop.is_gate &&
          !receivings.some((receiving) => receiving.stop_id === stop.stop_id),
      )
      .map((stop) => ({ shipment, stop })),
  );
}

/** The gate on the same shipment as a temporary count at another place. */
export function receivingGateForStop(
  shipments: Shipment[],
  stopId: string | undefined,
): PlaceChoice | undefined {
  const shipment = shipments.find((entry) =>
    entry.stops.some((stop) => stop.stop_id === stopId),
  );
  const stop = shipment?.stops.find((entry) => entry.is_gate);
  return shipment && stop ? { shipment, stop } : undefined;
}
