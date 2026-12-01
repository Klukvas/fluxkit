import { PlusIcon, type Translator } from "@fluxkit/ui";
import { Link, useSearchParams } from "react-router";
import { useI18n } from "../../i18n/i18n-context";
import { exponentOf } from "../../lib/currency-exponent";
import { useResource } from "../../lib/use-resource";
import { secondaryLinkClass } from "../../views/links";
import { ConfigGate, useAdminConfig } from "../../areas/catalog-dictionaries/config-gate";
import { primaryLinkClass } from "../../areas/catalog-dictionaries/dictionary-frame";
import { couponApi } from "./coupon-api";
import { CouponFrame } from "./coupon-display";
import { CouponFilters, CouponListView } from "./coupon-list-view";
import {
  COUPON_PATHS,
  couponListHref,
  listOptionsOf,
  pageOfOffset,
  readCouponListQuery,
  writeCouponListQuery,
  type CouponListQuery,
} from "./coupon-paths";
import { useCouponPermissions } from "./coupon-permissions";

function CouponResults({ query, canManage }: { query: CouponListQuery; canManage: boolean }) {
  const { t, locale } = useI18n();
  const config = useAdminConfig();
  const resource = useResource(
    (signal) => couponApi.listCoupons({ ...listOptionsOf(query), signal }),
    [writeCouponListQuery(query)],
  );
  return (
    <CouponListView
      t={t}
      uiLocale={locale}
      exponentOf={(currency) => exponentOf(config, currency)}
      query={query}
      state={resource}
      onRetry={resource.reload}
      createLink={canManage ? <CouponCreateLink t={t} /> : null}
      hrefForOffset={(offset) => couponListHref({ ...query, page: pageOfOffset(offset) })}
    />
  );
}

export function CouponCreateLink({ t }: { t: Translator }) {
  return (
    <Link to={COUPON_PATHS.create} className={`${primaryLinkClass} gap-2`}>
      <PlusIcon className="size-5" />
      {t("features.coupons.new")}
    </Link>
  );
}

/** `/features/coupons`: every coupon, the most recently changed first; filters and page in the URL. */
export function CouponListPage() {
  const { t } = useI18n();
  const { canManage } = useCouponPermissions();
  const [params, setParams] = useSearchParams();
  const query = readCouponListQuery(params);
  return (
    <CouponFrame
      title={t("features.coupons.page.list.title")}
      description={t("features.coupons.list.intro")}
      actions={
        <span className="flex flex-wrap gap-3">
          <Link to={COUPON_PATHS.report} className={secondaryLinkClass}>
            {t("features.coupons.report.open")}
          </Link>
          {canManage ? <CouponCreateLink t={t} /> : null}
        </span>
      }
    >
      <CouponFilters
        t={t}
        query={query}
        onChange={(next) => setParams(writeCouponListQuery(next))}
      />
      <ConfigGate>
        <CouponResults query={query} canManage={canManage} />
      </ConfigGate>
    </CouponFrame>
  );
}
