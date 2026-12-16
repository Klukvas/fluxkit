/*
 * The public entry of the API kit (ADR 0049, contract: `docs/contracts/README.md`, "Feature extension points"): the minimum a feature package needs
 * to raise the API's problems, declare rate limits and admin permissions, reach the API's database, media and locales, and take part in
 * pricing (price adjusters, the transaction read port, the discount usage reader, the discount admin write scope, the
 * discount targets port, the discount history reader, the cart extension port). Nothing else
 * is exported here on purpose; the API's own internals use `@fluxkit/api-kit/internal`, which features must not import.
 */
export {
  ProblemException,
  type FieldError,
  type ProblemCode,
  type ProblemExtensions,
  type ProblemInit,
} from "./problem.js";
export { RequirePermission, type DefaultPermissions } from "./route-access.js";
export {
  FEATURE_RATE_LIMIT_NAMES,
  FeatureRateLimit,
  type FeatureRateLimitName,
} from "./rate-limit.js";
export { AdminController } from "./admin-controller.js";
export { FEATURE_DATABASE, LOCALE_CONFIG, MEDIA_PORT, type LocaleConfig } from "./tokens.js";
export {
  PriceAdjuster,
  type DiscountUsageLimits,
  type PriceAdjusterContext,
  type PriceAdjusterMetadata,
  type PriceAdjusterPort,
  type PriceAdjusterRequest,
  type PriceAdjusterResult,
  type PriceAdjusterStep,
} from "./price-adjuster.js";
export type {
  TransactionReadParameter,
  TransactionReadPort,
  TransactionReadRow,
} from "./transaction-read.js";
export {
  DISCOUNT_USAGE,
  type DiscountLimitFacts,
  type DiscountUsageReader,
} from "./discount-usage.js";
export {
  DISCOUNT_ADMIN_WRITES,
  type DiscountAdminWriteScope,
  type DiscountAdminWritesPort,
} from "./discount-admin-writes.js";
export {
  DISCOUNT_TARGETS,
  DISCOUNT_TARGETS_FIND_MAX,
  DISCOUNT_TARGETS_LOCK_MAX,
  type DiscountTargetKind,
  type DiscountTargetsPort,
} from "./discount-targets.js";
export {
  DISCOUNT_HISTORY,
  DISCOUNT_HISTORY_MAX_DAYS,
  DISCOUNT_USES_MAX_LIMIT,
  DISCOUNT_USES_MAX_OFFSET,
  type DiscountHistoryPeriod,
  type DiscountHistoryReader,
  type DiscountReport,
  type DiscountReportQuery,
  type DiscountReportRefunds,
  type DiscountReportRow,
  type DiscountUseRecord,
  type DiscountUseState,
  type DiscountUsesPage,
  type DiscountUsesQuery,
} from "./discount-history.js";
export {
  CART_EXTENSION_PORT,
  type CartExtensionCall,
  type CartExtensionCart,
  type CartExtensionPort,
} from "./cart-extension.js";
