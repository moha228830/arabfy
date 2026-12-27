// The traffic module's public surface (spec 18.11): visits counted without personal data, and the numbers for a store.
export { createTrafficRecorder } from './application/record.ts';
export type { CartVisit, TrafficRecorder, Visit } from './application/record.ts';
export { createTrafficReports, periodOf } from './application/report.ts';
export type { TrafficReports } from './application/report.ts';
export { createTrafficJobs } from './application/jobs.ts';
export type { TrafficJobs } from './application/jobs.ts';
export type { TrafficMaintenance, TrafficReader, TrafficWriter } from './application/ports.ts';
export { isBot, deviceOf } from './domain/agents.ts';
export { sourceOf } from './domain/sources.ts';
export { parseBeacon } from './domain/hit.ts';
export type { TrafficReport } from './domain/report.ts';
