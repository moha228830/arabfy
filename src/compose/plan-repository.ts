// The plans repository with the owners of the tables it asks to change (the request queue and the AI limits).
import type { Database } from '../kernel/db/index.ts';
import { openPlanUpgradeRequest } from '../modules/compat/infra/upgrade-request-sql.ts';
import { createPostgresPlans } from '../modules/plans/infra/postgres-plans.ts';
import { followPlanCredit } from '../modules/studio/infra/usage/limit-writes.ts';

export const planRepository = (db: Pick<Database, 'withStore' | 'withPlatform'>): ReturnType<typeof createPostgresPlans> => createPostgresPlans(db, { openPlanUpgradeRequest, followPlanCredit });
