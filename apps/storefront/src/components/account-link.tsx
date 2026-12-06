"use client";

import { VisuallyHidden, type Locale, type Translator } from "@fluxkit/ui";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRef, type ReactNode } from "react";
import { accountLinks, guestLinks, sessionLinks } from "../layout/navigation";
import { failureText, type Failure } from "../lib/failure";
import { localizedHref } from "../lib/locale-path";
import type { SessionState } from "../lib/account-store";
import { HeaderDisclosure, menuItem } from "./header-menu";
import { useI18n } from "./i18n-provider";
import { UserIcon } from "./icons";
import { useAccount } from "./session-provider";
import { useLogout } from "./use-logout";

/**
 * The account as an icon with a menu (owner decision 2026-11-02). A guest gets "Sign in" and "Create an account"; a signed-in
 * customer the account pages (`accountLinks`) and "Sign out"; when the session could not be read, a plain link to the
 * account page (the account pages handle a missing session themselves). While the session is read the slot keeps its size
 * and says so to assistive technology. The customer's name is their own text: rendered as text only.
 */
export function AccountLinkView({
  state,
  t,
  locale,
  signOut = null,
  canonicalAuthPath,
}: {
  state: SessionState;
  t: Translator;
  locale: Locale;
  /** The "Sign out" entry of a signed-in customer's menu (`SignOutItem`, which needs the router). */
  signOut?: ReactNode;
  canonicalAuthPath?: string | undefined;
}) {
  if (state.status === "loading") {
    return (
      <div className="fk-header-slot text-muted-foreground" aria-live="polite">
        {/* The icon, muted and not a control yet: a grey placeholder pill read as broken (review N9). */}
        <UserIcon />
        <VisuallyHidden>{t("nav.account.loading")}</VisuallyHidden>
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <Link
        href={localizedHref(locale, sessionLinks.account)}
        aria-label={t("nav.account.account")}
        className="fk-header-button"
      >
        <UserIcon />
      </Link>
    );
  }
  const signedIn = state.status === "signedIn";
  const firstName = signedIn ? state.customer.firstName : null;
  return (
    <HeaderDisclosure
      label={
        firstName !== null
          ? t("nav.account.named", { name: firstName })
          : t(signedIn ? "nav.account.account" : "nav.account.menu")
      }
      summary={
        <>
          <UserIcon />
          {firstName !== null ? (
            // Shown from `md`; cut with an ellipsis when it is long.
            <span aria-hidden="true" className="hidden max-w-32 truncate text-sm md:inline">
              {firstName}
            </span>
          ) : null}
        </>
      }
    >
      <ul className="flex flex-col">
        {(signedIn ? accountLinks : guestLinks).map((link) => (
          <li key={link.href}>
            {link.href === canonicalAuthPath ? (
              <a href={localizedHref(locale, link.href)} className={menuItem}>
                {t(link.labelKey)}
              </a>
            ) : (
              <Link href={localizedHref(locale, link.href)} className={menuItem}>
                {t(link.labelKey)}
              </Link>
            )}
          </li>
        ))}
        {signedIn ? <li className="mt-1 border-t border-border pt-1">{signOut}</li> : null}
      </ul>
    </HeaderDisclosure>
  );
}

/** "Sign out" in the account menu: the shared logout (one request, home page after it), its failure under the button. */
export function SignOutItemView({
  t,
  pending,
  failure,
  onLogout,
}: {
  t: Translator;
  pending: boolean;
  failure: Failure | null;
  onLogout: () => void;
}) {
  return (
    <>
      <button
        type="button"
        onClick={onLogout}
        disabled={pending}
        aria-busy={pending}
        className={`${menuItem} disabled:opacity-50`}
      >
        {pending ? t("account.logout.pending") : t("account.logout")}
      </button>
      {failure === null ? null : (
        <p role="alert" className="px-3 py-2 text-sm text-danger">
          {failureText(t, failure)}
        </p>
      )}
    </>
  );
}

function SignOutItem() {
  const { t } = useI18n();
  const { pending, failure, logout } = useLogout();
  const ref = useRef<HTMLSpanElement>(null);
  return (
    <span ref={ref} className="contents">
      <SignOutItemView
        t={t}
        pending={pending}
        failure={failure}
        onLogout={() => {
          // On the home page the path does not change after signing out, so close the menu here (review m5 of PR 211).
          const menu = ref.current?.closest("details") ?? null;
          void logout().then((done) => {
            if (done && menu !== null) menu.open = false;
          });
        }}
      />
    </span>
  );
}

/** The session comes from the shared account store (`SessionProvider`): one `GET /store/account/me` per page load; 401 means guest. */
export function AccountLink() {
  const { locale, t } = useI18n();
  const { state } = useAccount();
  const pathname = usePathname();
  const canonicalAuthPath = [sessionLinks.signIn, sessionLinks.register].find(
    (path) => pathname === localizedHref(locale, path),
  );
  return (
    <AccountLinkView
      canonicalAuthPath={canonicalAuthPath}
      state={state.session}
      t={t}
      locale={locale}
      signOut={state.session.status === "signedIn" ? <SignOutItem /> : null}
    />
  );
}
