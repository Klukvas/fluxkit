"use client";

import { Button, type Translator } from "@fluxkit/ui";
import Link from "next/link";
import { useMemo, useState, type ReactNode, type Ref } from "react";
import type { Customer } from "@fluxkit/api-client";
import { createAccountEmailFlows, type AccountEmailFlows } from "../lib/account-email-flows";
import { clientFailure, type Failure } from "../lib/failure";
import { localizedHref } from "../lib/locale-path";
import { loginHref } from "../lib/safe-next";
import {
  CheckingView,
  EmailPageFrame,
  EmailUnavailableView,
  FailureAlert,
  useHeadingFocus,
} from "./account-email-parts";
import { ResendVerification } from "./account-verify-notice";
import { useI18n } from "./i18n-provider";
import { LoginForm } from "./login-form";
import { useAccount, useStoreClient } from "./session-provider";
import { SignInModal } from "./sign-in-modal";
import { linkButton } from "./styles";
import { useFragmentTokenRead } from "./use-fragment-token";

export function VerifyEmailDoneView({
  t,
  accountHref,
  ordersHref,
  headingRef,
  children,
}: {
  t: Translator;
  accountHref: string;
  ordersHref: string;
  headingRef?: Ref<HTMLHeadingElement>;
  children?: ReactNode;
}) {
  return (
    <EmailPageFrame title={t("account.verify.done.title")} headingRef={headingRef}>
      <p role="status" className="text-foreground">
        {t("account.verify.done.description")}
      </p>
      <p className="text-foreground">
        <Link href={ordersHref} className="underline underline-offset-2">
          {t("account.verify.done.guestOrders")}
        </Link>
      </p>
      <Link href={accountHref} className={`${linkButton} self-start`}>
        {t("account.verify.toAccount")}
      </Link>
      {children}
    </EmailPageFrame>
  );
}

/**
 * A link that is missing, malformed, unknown, used, expired or replaced: one state. What to do next depends on who is
 * looking: a signed-in customer can ask for a new link here (`children`), a guest is sent to sign in first.
 */
export function VerifyEmailInvalidView({
  t,
  headingRef,
  children,
}: {
  t: Translator;
  headingRef?: Ref<HTMLHeadingElement>;
  children?: ReactNode;
}) {
  return (
    <EmailPageFrame title={t("account.verify.invalid.title")} headingRef={headingRef}>
      <p role="status" className="text-foreground">
        {t("account.verify.invalid.description")}
      </p>
      {children}
    </EmailPageFrame>
  );
}

/** The request could not be made (a network error, a wait): the token is still in memory, so the person can try again. */
export function VerifyEmailErrorView({
  t,
  failure,
  onRetry,
  headingRef,
  children,
  disabled = false,
}: {
  t: Translator;
  failure: Failure;
  onRetry: () => void;
  headingRef?: Ref<HTMLHeadingElement>;
  children?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <EmailPageFrame title={t("account.verify.error.title")} headingRef={headingRef}>
      <FailureAlert t={t} failure={failure} />
      <Button className="self-start" disabled={disabled} onClick={onRetry}>
        {t("account.verify.retry")}
      </Button>
      {children}
    </EmailPageFrame>
  );
}

/**
 * A link that looks usable, before anything is sent: what the button does, and the button. Confirming needs this press
 * (email review F4): a mail scanner that opens the link, or a person who never registered here, confirms nothing.
 */
export function VerifyEmailConfirmView({
  t,
  onConfirm,
  headingRef,
  children,
  pending = false,
  disabled = false,
}: {
  t: Translator;
  onConfirm: () => void;
  headingRef?: Ref<HTMLHeadingElement>;
  children?: ReactNode;
  pending?: boolean;
  disabled?: boolean;
}) {
  return (
    <EmailPageFrame title={t("account.verify.ready.title")} headingRef={headingRef}>
      <p className="text-foreground">{t("account.verify.ready.description")}</p>
      <Button className="self-start" disabled={pending || disabled} onClick={onConfirm}>
        {t(pending ? "account.verify.confirming" : "account.verify.confirm")}
      </Button>
      <p role="status" className="sr-only">
        {pending ? t("account.verify.confirming") : null}
      </p>
      {children}
    </EmailPageFrame>
  );
}

export function VerifyEmailSignInView({ t, onSignIn }: { t: Translator; onSignIn: () => void }) {
  return (
    <EmailPageFrame title={t("account.verify.signIn.title")}>
      <p className="text-foreground">{t("account.verify.signIn.description")}</p>
      <Button className="self-start" aria-haspopup="dialog" onClick={onSignIn}>
        {t("account.verify.signIn")}
      </Button>
    </EmailPageFrame>
  );
}

export function VerifyEmailSessionView({
  t,
  email,
  onSignOut,
  pending = false,
  disabled = false,
  failure,
}: {
  t: Translator;
  email: string;
  onSignOut: () => void;
  pending?: boolean;
  disabled?: boolean;
  failure: Failure | null;
}) {
  return (
    <>
      <p className="break-all text-foreground">{t("account.verify.signedInAs", { email })}</p>
      <Button
        className="self-start"
        variant="secondary"
        disabled={pending || disabled}
        onClick={onSignOut}
      >
        {t(pending ? "account.logout.pending" : "account.verify.signOut")}
      </Button>
      {failure ? <FailureAlert t={t} failure={failure} /> : null}
    </>
  );
}

function VerifyEmailSignIn() {
  const { locale, t } = useI18n();
  const [open, setOpen] = useState(true);
  return (
    <>
      <VerifyEmailSignInView t={t} onSignIn={() => setOpen(true)} />
      {open ? (
        <SignInModal onDismissInPlace={() => setOpen(false)}>
          <LoginForm
            inModal
            stayOnPage
            next={localizedHref(locale, "/account/verify-email")}
            emailDelivery
          />
        </SignInModal>
      ) : null}
    </>
  );
}

type Phase =
  | { status: "ready" }
  | { status: "confirming" }
  | { status: "verified" }
  | { status: "invalid" }
  | { status: "unavailable" }
  | { status: "error"; failure: Failure };

function SignedInVerification({
  customer,
  token,
  flows,
}: {
  customer: Customer;
  token: string | null;
  flows: AccountEmailFlows;
}) {
  const { locale, t } = useI18n();
  const { store: account } = useAccount();
  const [phase, setPhase] = useState<Phase>({ status: "ready" });
  const [signingOut, setSigningOut] = useState(false);
  const [logoutFailure, setLogoutFailure] = useState<Failure | null>(null);
  const headingRef = useHeadingFocus(phase.status !== "ready" && phase.status !== "confirming");

  async function confirm() {
    if (token === null || signingOut || phase.status === "confirming") return;
    const { session: sessionAtSubmit, sessionRevision } = account.getState();
    if (sessionAtSubmit.status !== "signedIn" || sessionAtSubmit.customer.id !== customer.id) {
      return;
    }
    setPhase({ status: "confirming" });
    const outcome = await flows.confirmEmail(customer.id, token);
    const { session: current, sessionRevision: currentRevision } = account.getState();
    if (currentRevision !== sessionRevision) return;
    if (outcome.status === "signedOut") {
      // A late 401 must not sign out a session the account store has already replaced or refreshed.
      if (current === sessionAtSubmit) account.sessionEnded();
      else setPhase({ status: "ready" });
    } else if (outcome.status === "verified") {
      // Refresh the account so its verification notice does not linger.
      void account.refresh();
      setPhase({ status: "verified" });
    } else if (outcome.status === "failed") {
      setPhase({ status: "error", failure: outcome.failure });
    } else {
      setPhase(outcome);
    }
  }

  async function signOut() {
    if (signingOut || phase.status === "confirming") return;
    setSigningOut(true);
    setLogoutFailure(null);
    try {
      // The session change takes this page back to its dialog without navigating or discarding the link.
      const outcome = await account.logout();
      if (outcome.status === "failed") setLogoutFailure(outcome.failure);
    } finally {
      setSigningOut(false);
    }
  }

  const session = (
    <VerifyEmailSessionView
      t={t}
      email={customer.email}
      pending={signingOut}
      disabled={phase.status === "confirming"}
      failure={logoutFailure}
      onSignOut={() => void signOut()}
    />
  );
  if (phase.status === "unavailable") {
    return (
      <EmailUnavailableView
        t={t}
        signInHref={localizedHref(locale, "/account/login")}
        headingRef={headingRef}
      />
    );
  }
  if (token === null || phase.status === "invalid") {
    return (
      <VerifyEmailInvalidView t={t} headingRef={headingRef}>
        {session}
        <p className="text-foreground">{t("account.verify.invalid.signedIn")}</p>
        <ResendVerification />
      </VerifyEmailInvalidView>
    );
  }
  if (phase.status === "error") {
    return (
      <VerifyEmailErrorView
        t={t}
        failure={phase.failure}
        headingRef={headingRef}
        onRetry={() => void confirm()}
        disabled={signingOut}
      >
        {session}
      </VerifyEmailErrorView>
    );
  }
  if (phase.status === "verified") {
    return (
      <VerifyEmailDoneView
        t={t}
        accountHref={localizedHref(locale, "/account")}
        ordersHref={localizedHref(locale, "/account/orders")}
        headingRef={headingRef}
      >
        {session}
      </VerifyEmailDoneView>
    );
  }
  return (
    <VerifyEmailConfirmView
      t={t}
      onConfirm={() => void confirm()}
      headingRef={headingRef}
      pending={phase.status === "confirming"}
      disabled={signingOut}
    >
      {session}
    </VerifyEmailConfirmView>
  );
}

/** The verification page owns the link and its results. Neither sign-in nor sign-out navigates away from it. */
export function VerifyEmailPage({ emailDelivery }: { emailDelivery: boolean }) {
  const { locale, t } = useI18n();
  const client = useStoreClient();
  const {
    state: { session, sessionRevision },
    store: account,
  } = useAccount();
  const { token, reads } = useFragmentTokenRead();
  const flows = useMemo(
    () => createAccountEmailFlows(client, () => account.getState().sessionRevision),
    [client, account, reads, sessionRevision],
  );

  if (!emailDelivery) {
    return <EmailUnavailableView t={t} signInHref={localizedHref(locale, "/account/login")} />;
  }
  if (token === undefined || session.status === "loading") {
    return <CheckingView t={t} title={t("account.verify.title")} />;
  }
  if (session.status === "error") {
    return (
      <VerifyEmailErrorView
        t={t}
        failure={clientFailure("errors.generic")}
        onRetry={() => void account.refresh()}
      />
    );
  }
  if (session.status === "signedIn") {
    return (
      <SignedInVerification
        key={`${reads}:${sessionRevision}`}
        customer={session.customer}
        token={token}
        flows={flows}
      />
    );
  }
  if (token !== null) return <VerifyEmailSignIn key={reads} />;
  return (
    <VerifyEmailInvalidView t={t}>
      <p className="text-foreground">{t("account.verify.invalid.guest")}</p>
      <Link
        href={loginHref(locale, localizedHref(locale, "/account"))}
        className={`${linkButton} self-start`}
      >
        {t("account.verify.signIn")}
      </Link>
    </VerifyEmailInvalidView>
  );
}
