import type { Paginated } from "./common.js";

// ------------------------------------------------------------------- search

/** `GET /admin/search/status` (only with search on). */
export interface AdminSearchStatus {
  engine: {
    reachable: boolean;
    code: string | null;
    /** Store searches the engine refused (HTTP 400) since this API process started; per process. */
    rejectedSearches: { count: number; lastCode: string | null; lastAt: string | null };
    /**
     * The engine client's interactive lane (store search and suggest) since this API process started; per process.
     * `inFlight`/`queued` are slots held/waited for now; one admission per search pass runs its calls on the slots it was granted.
     */
    interactiveLane: {
      maxConcurrency: number;
      maxQueue: number;
      inFlight: number;
      queued: number;
      inFlightHighWater: number;
      queuedHighWater: number;
      admitted: number;
      calls: number;
      refused: { queueFull: number; waitExceeded: number };
      /** Admissions given up while waiting for slots because the shopper left; not refusals. */
      abandoned: number;
      since: string;
    };
  };
  locales: {
    locale: string;
    liveIndex: string | null;
    documents: number | null;
    builtAt: string | null;
    /** The live index has the settings the current definitions and synonyms derive. */
    settingsFresh: boolean;
    /** The live index was built for the current document version and currency; false means a rebuild is due. */
    documentsFresh: boolean;
    rebuildRequestedAt: string | null;
    build: { index: string; startedAt: string; documents: number } | null;
    failedAttempts: number;
    lastErrorCode: string | null;
    lastErrorAt: string | null;
    nextAttemptAt: string | null;
  }[];
  queue: {
    depth: number;
    due: number;
    leased: number;
    /** Products that failed 10 times or more; they keep retrying hourly. */
    dead: number;
    oldestEnqueuedAt: string | null;
    oldestDueAt: string | null;
    errorCodes: { code: string; count: number }[];
  };
}

export interface AdminSearchRebuild {
  requestedAt: string;
  locales: string[];
}

/** Terms that find each other; stored normalized like a search query. */
export interface AdminSynonymGroup {
  id: string;
  locale: string;
  terms: string[];
  createdAt: string;
  updatedAt: string;
}

export type AdminSynonymGroupList = Paginated<AdminSynonymGroup>;

/** 2 to 20 distinct terms of at most 50 characters each. */
export interface CreateSynonymGroupBody {
  locale: string;
  terms: string[];
}

export interface UpdateSynonymGroupBody {
  terms: string[];
}
