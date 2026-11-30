// Admin API shapes of search. Test-only; the admin contract specs compare them with `docs/api/openapi.json`.

import type * as Admin from "../../admin-types.js";
import type { Shape } from "../shape.js";
import { paginated } from "./common.js";

export const nullableTimestamp = { nullable: "string" } as const;
export const searchStatus: Shape<Admin.AdminSearchStatus> = {
  object: {
    engine: {
      object: {
        reachable: "boolean",
        code: { nullable: "string" },
        rejectedSearches: {
          object: { count: "integer", lastCode: { nullable: "string" }, lastAt: nullableTimestamp },
        },
        interactiveLane: {
          object: {
            maxConcurrency: "integer",
            maxQueue: "integer",
            inFlight: "integer",
            queued: "integer",
            inFlightHighWater: "integer",
            queuedHighWater: "integer",
            admitted: "integer",
            calls: "integer",
            refused: { object: { queueFull: "integer", waitExceeded: "integer" } },
            abandoned: "integer",
            since: "string",
          },
        },
      },
    },
    locales: {
      array: {
        object: {
          locale: "string",
          liveIndex: { nullable: "string" },
          documents: { nullable: "integer" },
          builtAt: nullableTimestamp,
          settingsFresh: "boolean",
          documentsFresh: "boolean",
          rebuildRequestedAt: nullableTimestamp,
          build: {
            nullable: { object: { index: "string", startedAt: "string", documents: "integer" } },
          },
          failedAttempts: "integer",
          lastErrorCode: { nullable: "string" },
          lastErrorAt: nullableTimestamp,
          nextAttemptAt: nullableTimestamp,
        },
      },
    },
    queue: {
      object: {
        depth: "integer",
        due: "integer",
        leased: "integer",
        dead: "integer",
        oldestEnqueuedAt: nullableTimestamp,
        oldestDueAt: nullableTimestamp,
        errorCodes: { array: { object: { code: "string", count: "integer" } } },
      },
    },
  },
};
export const searchRebuild: Shape<Admin.AdminSearchRebuild> = {
  object: { requestedAt: "string", locales: { array: "string" } },
};
export const synonymGroup: Shape<Admin.AdminSynonymGroup> = {
  object: {
    id: "string",
    locale: "string",
    terms: { array: "string" },
    createdAt: "string",
    updatedAt: "string",
  },
};
export const synonymGroupList: Shape<Admin.AdminSynonymGroupList> = paginated(synonymGroup);
