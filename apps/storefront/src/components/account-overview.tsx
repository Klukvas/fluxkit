"use client";

import type { Customer } from "@fluxkit/api-client";
import { Alert, Button, textStyles, type Locale, type Translator } from "@fluxkit/ui";
import Link from "next/link";
import type { ReactNode } from "react";
import { checkoutConfig } from "../config/checkout";
import { failureText, type Failure } from "../lib/failure";
import { formatDate } from "../lib/date";
import { localizedHref } from "../lib/locale-path";
import { storedPhoneDisplay } from "../lib/phone";
import { AccountGate } from "./account-gate";
import { VerifyEmailNotice } from "./account-verify-notice";
import { useI18n } from "./i18n-provider";
import { useLogout } from "./use-logout";
import { linkButton } from "./styles";

/** The signed-in customer's overview: who they are, a way to edit the profile, and sign out. */
export function AccountOverviewView({
  customer,
  t,
  locale,
  pending,
  failure,
  onLogout,
  emailDelivery = false,
  emailNotice = null,
}: {
  customer: Customer;
  t: Translator;
  locale: Locale;
  pending: boolean;
  failure: Failure | null;
  onLogout: () => void;
  /** The shop sends email: the address shows whether it is confirmed. */
  emailDelivery?: boolean;
  /** The "confirm your address" notice with its "send again" control (a client island, so the caller builds it). */
  emailNotice?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-6">
      <h1 className={textStyles.pageTitle}>{t("account.title")}</h1>
      {emailNotice}
      <h2 className={textStyles.sectionTitle}>{t("account.overview.profile")}</h2>
      <dl className="flex max-w-md flex-col gap-2 text-foreground">
        <div className="flex flex-wrap gap-x-6">
          <dt className="w-40 text-muted-foreground">{t("account.field.firstName")}</dt>
          <dd className="min-w-0">{customer.firstName ?? t("account.overview.noName")}</dd>
        </div>
        <div className="flex flex-wrap gap-x-6">
          <dt className="w-40 text-muted-foreground">{t("account.field.lastName")}</dt>
          <dd className="min-w-0">{customer.lastName ?? t("account.overview.noName")}</dd>
        </div>
        <div className="flex flex-wrap gap-x-6">
          <dt className="w-40 text-muted-foreground">{t("account.field.email")}</dt>
          <dd className="min-w-0 break-all">
            {customer.email}
            {emailDelivery && customer.emailVerified ? (
              <span className="ms-2 text-sm text-muted-foreground">
                {t("account.verifyNotice.verified")}
              </span>
            ) : null}
          </dd>
        </div>
        <div className="flex flex-wrap gap-x-6">
          <dt className="w-40 text-muted-foreground">{t("account.field.phone")}</dt>
          <dd className="min-w-0">
            {customer.phone == null
              ? t("account.overview.noPhone")
              : storedPhoneDisplay(customer.phone, checkoutConfig.phoneDefaultCountry)}
          </dd>
        </div>
        <div className="flex flex-wrap gap-x-6">
          <dt className="w-40 text-muted-foreground">{t("account.overview.since")}</dt>
          <dd className="min-w-0">{formatDate(customer.createdAt, locale)}</dd>
        </div>
      </dl>
      {failure === null ? null : <Alert variant="danger">{failureText(t, failure)}</Alert>}
      <div className="flex flex-wrap gap-3">
        {/* My orders and Privacy and data are in the account menu beside the page (2026-11-02). */}
        <Link href={localizedHref(locale, "/account/profile")} className={linkButton}>
          {t("account.overview.edit")}
        </Link>
        <Button variant="secondary" onClick={onLogout} disabled={pending} aria-busy={pending}>
          {pending ? t("account.logout.pending") : t("account.logout")}
        </Button>
      </div>
    </div>
  );
}

export function AccountOverview({ emailDelivery }: { emailDelivery: boolean }) {
  const { locale, t } = useI18n();
  const { pending, failure, logout } = useLogout();

  return (
    <AccountGate titleKey="account.title">
      {(customer) => (
        <AccountOverviewView
          customer={customer}
          t={t}
          locale={locale}
          pending={pending}
          failure={failure}
          onLogout={() => void logout()}
          emailDelivery={emailDelivery}
          emailNotice={<VerifyEmailNotice customer={customer} emailDelivery={emailDelivery} />}
        />
      )}
    </AccountGate>
  );
}
