// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ShipmentMap } from "./ShipmentMap";
import { COLUMN, layoutLane, type RouteWarehouseNode } from "./shipmentMapLayout";
import { type Shipment } from "./shipments";

class ResizeObserverMock {
  observe(): void {}
  disconnect(): void {}
}
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;
}

afterEach(cleanup);

function makeShipment(): Shipment {
  return {
    shipment_id: "shp-1",
    shipment_no: "SHP-1",
    voucher_no: "VCH-1",
    supplier_name: "Supplier A",
    carrier_name: "Apex Logistics",
    sent_on: "2026-11-20",
    total_packages: 2,
    total_quantity_pairs: 12,
    total_unit: "set",
    packages_sent_by_cargo: 2,
    final_received_packages: 0,
    stops: [
      {
        stop_id: "stop-gate-1",
        parent_stop_id: null,
        leg_order: 1,
        stop_name: "North City Gate",
        carrier_name: "Apex Logistics",
        packages_received: 2,
        packages_sent: 2,
        lost_packages: 0,
        is_gate: true,
      },
    ],
  };
}

describe("ShipmentMap Gate Quantity & Warehouse Nodes", () => {
  it("lays out forked Warehouse nodes after a receiving gate", () => {
    const shp = makeShipment();
    const whMap: Record<string, RouteWarehouseNode[]> = {
      "stop-gate-1": [
        {
          id: "wh-1",
          gateStopId: "stop-gate-1",
          location: "Main Warehouse",
          quantityPairs: 6,
          movedOn: "2026-11-21",
        },
        {
          id: "wh-2",
          gateStopId: "stop-gate-1",
          location: "North Warehouse",
          quantityPairs: 3,
          movedOn: "2026-11-22",
        },
      ],
    };

    const { lane, rows } = layoutLane(shp, 0, COLUMN, whMap);
    expect(rows).toBe(2);
    expect(lane.warehouses).toHaveLength(2);
    const gatePlaced = lane.places[0];
    expect(lane.warehouses[0].x).toBe(gatePlaced.x + COLUMN);
    expect(lane.warehouses[1].x).toBe(gatePlaced.x + COLUMN);
    // Gate centers vertically between the 2 warehouse rows
    expect(gatePlaced.y).toBe((lane.warehouses[0].y + lane.warehouses[1].y) / 2);
  });

  it("displays 'Received 1 set 3 pairs' on the gate and renders Warehouse node bubbles", () => {
    const shp = makeShipment();
    const noop = vi.fn();
    render(
      <ShipmentMap
        supplierName="Supplier A"
        shipments={[shp]}
        selectedId="shp-1"
        counts={{ "stop-gate-1": { receivedPairs: 9 } }}
        warehousesByStopId={{
          "stop-gate-1": [
            {
              id: "wh-1",
              gateStopId: "stop-gate-1",
              location: "Main Warehouse",
              quantityPairs: 9,
              movedOn: "2026-11-21",
            },
          ],
        }}
        actions={{
          onStopSent: noop,
          onStopArrived: noop,
          onCargoChange: noop,
          onStopChange: noop,
          onRemove: noop,
          onLinkAdd: noop,
          onLinkChange: noop,
          onLinkRemove: noop,
          onInsert: noop,
          onInsertOnLink: noop,
          onAddRoute: noop,
        }}
        onSelect={noop}
      />,
    );

    expect(screen.getByText("Received 1 set 3 pairs")).toBeInTheDocument();
    expect(screen.getByText("In warehouse 1 set 3 pairs")).toBeInTheDocument();
    expect(screen.getByText("Main Warehouse")).toBeInTheDocument();
  });
});
