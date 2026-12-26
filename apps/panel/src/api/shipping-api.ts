// The panel's calls for shipping (spec 18.7): the methods, areas, pickup locations and windows of a store, the parcels of an order,
// its waybills and its returns. One group per area, each method one route of docs/design/permissions.md.
import './zod-setup.ts';
import { z } from 'zod';
import type { Http } from './http.ts';
import { OrderDetail } from './sales-schemas.ts';
import { Area, CarrierSettlements, Location, Settlement, Method, Return, Slot, type LocationBody, type SettlementBody, type MethodBody, type ParcelBody, type ReceiveBody, type ReturnBody, type SlotsBody } from './shipping-schemas.ts';

const e = encodeURIComponent;
const shipping = (storeId: string): string => `/v1/stores/${e(storeId)}/shipping`;
const sales = (storeId: string): string => `/v1/stores/${e(storeId)}/sales`;
const order = (storeId: string, orderId: string): string => `/v1/stores/${e(storeId)}/sales/orders/${e(orderId)}`;
const parcel = (storeId: string, orderId: string, shipmentId: string): string => `${order(storeId, orderId)}/shipments/${e(shipmentId)}`;

/** The path word of a parcel button: its action with the underscore as a dash, as the routes spell it. */
export const parcelPath = (action: string): string => action.replaceAll('_', '-');

export function createShippingApi(http: Http) {
  return {
    shipping: {
      methods: (storeId: string, zoneId: string) => http.json('GET', `${shipping(storeId)}/zones/${e(zoneId)}/methods`, { schema: z.array(Method) }),
      createMethod: (storeId: string, zoneId: string, body: MethodBody) => http.json('POST', `${shipping(storeId)}/zones/${e(zoneId)}/methods`, { body, schema: Method }),
      updateMethod: (storeId: string, zoneId: string, methodId: string, body: MethodBody) => http.json('PUT', `${shipping(storeId)}/zones/${e(zoneId)}/methods/${e(methodId)}`, { body, schema: Method }),
      removeMethod: (storeId: string, zoneId: string, methodId: string) => http.empty('DELETE', `${shipping(storeId)}/zones/${e(zoneId)}/methods/${e(methodId)}`),
      areas: (storeId: string, zoneId: string) => http.json('GET', `${shipping(storeId)}/zones/${e(zoneId)}/areas`, { schema: z.array(Area) }),
      addArea: (storeId: string, zoneId: string, body: { readonly country: string; readonly region?: string; readonly city?: string }) => http.json('POST', `${shipping(storeId)}/zones/${e(zoneId)}/areas`, { body, schema: Area }),
      removeArea: (storeId: string, zoneId: string, areaId: string) => http.empty('DELETE', `${shipping(storeId)}/zones/${e(zoneId)}/areas/${e(areaId)}`),
      locations: (storeId: string) => http.json('GET', `${shipping(storeId)}/pickup`, { schema: z.array(Location) }),
      createLocation: (storeId: string, body: LocationBody) => http.json('POST', `${shipping(storeId)}/pickup`, { body, schema: Location }),
      updateLocation: (storeId: string, locationId: string, body: LocationBody) => http.json('PUT', `${shipping(storeId)}/pickup/${e(locationId)}`, { body, schema: Location }),
      removeLocation: (storeId: string, locationId: string) => http.empty('DELETE', `${shipping(storeId)}/pickup/${e(locationId)}`),
      slots: (storeId: string, from?: string) => http.json('GET', `${shipping(storeId)}/slots`, { query: { from }, schema: z.array(Slot) }),
      createSlots: (storeId: string, body: SlotsBody) => http.json('POST', `${shipping(storeId)}/slots`, { body, schema: z.array(Slot) }),
      updateSlot: (storeId: string, slotId: string, body: { readonly capacity?: number; readonly active?: boolean }) => http.empty('PATCH', `${shipping(storeId)}/slots/${e(slotId)}`, { body }),
    },
    parcels: {
      act: (storeId: string, orderId: string, shipmentId: string, action: string, body: ParcelBody) => http.json('POST', `${parcel(storeId, orderId, shipmentId)}/${parcelPath(action)}`, { body, schema: OrderDetail }),
      split: (storeId: string, orderId: string, shipmentId: string, parts: readonly { readonly orderLineId: string; readonly quantity: number }[]) => http.json('POST', `${parcel(storeId, orderId, shipmentId)}/split`, { body: { parts }, schema: OrderDetail }),
      merge: (storeId: string, orderId: string, shipmentId: string, intoId: string) => http.json('POST', `${parcel(storeId, orderId, shipmentId)}/merge`, { body: { intoId }, schema: OrderDetail }),
      createWaybill: (storeId: string, orderId: string, shipmentId: string, carrierApp: string) => http.json('POST', `${parcel(storeId, orderId, shipmentId)}/waybill`, { body: { carrierApp }, schema: OrderDetail }),
      cancelWaybill: (storeId: string, orderId: string, shipmentId: string) => http.json('DELETE', `${parcel(storeId, orderId, shipmentId)}/waybill`, { schema: OrderDetail }),
      label: (storeId: string, orderId: string, shipmentId: string) => http.file(`${parcel(storeId, orderId, shipmentId)}/label`),
      refresh: (storeId: string, orderId: string, shipmentId: string) => http.json('POST', `${parcel(storeId, orderId, shipmentId)}/tracking/refresh`, { body: {}, schema: OrderDetail }),
    },
    settlements: {
      list: (storeId: string) => http.json('GET', `${sales(storeId)}/carrier-settlements`, { schema: CarrierSettlements }),
      record: (storeId: string, body: SettlementBody) => http.json('POST', `${sales(storeId)}/carrier-settlements`, { body, schema: Settlement }),
    },
    returns: {
      list: (storeId: string, orderId: string) => http.json('GET', `${order(storeId, orderId)}/returns`, { schema: z.array(Return) }),
      request: (storeId: string, orderId: string, body: ReturnBody) => http.json('POST', `${order(storeId, orderId)}/returns`, { body, schema: Return }),
      approve: (storeId: string, orderId: string, returnId: string, note: string) => http.json('POST', `${order(storeId, orderId)}/returns/${e(returnId)}/approve`, { body: note === '' ? {} : { note }, schema: Return }),
      refuse: (storeId: string, orderId: string, returnId: string, note: string) => http.json('POST', `${order(storeId, orderId)}/returns/${e(returnId)}/refuse`, { body: note === '' ? {} : { note }, schema: Return }),
      receive: (storeId: string, orderId: string, returnId: string, body: ReceiveBody) => http.json('POST', `${order(storeId, orderId)}/returns/${e(returnId)}/receive`, { body, schema: Return }),
    },
  };
}
