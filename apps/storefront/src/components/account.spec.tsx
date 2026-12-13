import { Button, createTranslator } from "@fluxkit/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { phoneFailure, phonePlaceholder } from "../lib/phone";
import { checkoutConfig } from "../config/checkout";
import { formatDate } from "../lib/date";
import { clientFailure, failureFromResult, missingRequired, type Failure } from "../lib/failure";
import { customer } from "../lib/test-fixtures";
import { messagesByLocale } from "../messages";
import { pickClientMessages } from "../lib/client-messages";
import { currentAccountLink } from "../layout/navigation";
import { AccountGateView } from "./account-gate";
import { AccountNavView, centredScrollLeft } from "./account-nav";
import { FormErrorSummary } from "./form-parts";
import { AccountOverviewView } from "./account-overview";
import {
  AlreadySignedInView,
  LoginForm,
  LoginFormView,
  type LoginFormViewProps,
} from "./login-form";
import { PasswordFormView, ProfileForm, ProfileFormView, ProfilePage } from "./profile-forms";
import { RegisterForm, RegisterFormView, type RegisterFormViewProps } from "./register-form";
import { CartNoticesView } from "./session-notices";
import {
  findElements,
  leftoverText,
  sentinelTranslator,
  textAttributes,
  textOf,
} from "./test-helpers";
import type { FormEvent, SetStateAction } from "react";
import { createAccountStore } from "../lib/account-store";
import { immediateClient, json } from "../lib/test-fetch";
import { AccountStoreContext } from "./session-provider";
import { I18nProvider } from "./i18n-provider";

// Persist only the profile controller's hooks between server renders; nested views use React normally.
const profileHooks = vi.hoisted(() => ({
  active: false,
  slots: [] as unknown[],
  cursor: 0,
  effects: [] as (() => void)[],
}));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: <T,>(initial: T) => {
      if (!profileHooks.active) return react.useState(initial);
      const index = profileHooks.cursor++;
      if (!(index in profileHooks.slots)) profileHooks.slots[index] = initial;
      return [
        profileHooks.slots[index],
        (next: SetStateAction<T>) => {
          profileHooks.slots[index] =
            typeof next === "function"
              ? (next as (previous: T) => T)(profileHooks.slots[index] as T)
              : next;
        },
      ];
    },
    useRef: <T,>(initial: T) => {
      if (!profileHooks.active) return react.useRef(initial);
      const index = profileHooks.cursor++;
      if (!(index in profileHooks.slots)) profileHooks.slots[index] = { current: initial };
      return profileHooks.slots[index];
    },
    useEffect: (effect: () => void, deps: readonly unknown[]) => {
      if (!profileHooks.active) return react.useEffect(effect, deps);
      const index = profileHooks.cursor++;
      const previous = profileHooks.slots[index] as readonly unknown[] | undefined;
      if (
        previous === undefined ||
        deps.some((value, position) => !Object.is(value, previous[position]))
      )
        profileHooks.effects.push(effect);
      profileHooks.slots[index] = deps;
    },
  };
});

vi.mock("next/navigation", () => ({
  usePathname: () => "/en/account/profile",
  useRouter: () => ({}),
}));
const { accountState } = vi.hoisted(() => ({ accountState: { isGuest: false } }));
// Partial mock: the profile phone harness renders inside a real AccountStoreContext and needs the real hook;
// everything else gets the canned session below.
vi.mock("./session-provider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./session-provider")>();
  const { useContext } = await import("react");
  return {
    ...actual,
    useAccount: () => {
      if (useContext(actual.AccountStoreContext) !== null) return actual.useAccount();
      return {
        state: {
          session: accountState.isGuest
            ? { status: "guest" }
            : { status: "signedIn", customer: customer({ firstName: null, lastName: null }) },
        },
        store: {},
      };
    },
  };
});

const { uk, en } = messagesByLocale;

const t = sentinelTranslator();

function failed(status: number, code: string, extra: Record<string, unknown> = {}): Failure {
  return failureFromResult({
    ok: false,
    status,
    retryAfter: null,
    problem: {
      type: "about:blank",
      title: "t",
      status,
      code,
      detail: "English detail",
      ...extra,
    } as never,
  });
}

const loginProps = (overrides: Partial<LoginFormViewProps> = {}): LoginFormViewProps => ({
  t,
  values: { email: "", password: "" },
  fieldIds: { email: "login-email", password: "login-password" },
  onValueChange: vi.fn(),
  onSubmit: vi.fn(),
  pending: false,
  failure: null,
  summaryRef: null,
  registerHref: "/uk/account/register?next=%2Fuk%2Fcart",
  ...overrides,
});

const registerProps = (overrides: Partial<RegisterFormViewProps> = {}): RegisterFormViewProps => ({
  t,
  values: { email: "", password: "" },
  fieldIds: { email: "register-email", password: "register-password" },
  onValueChange: vi.fn(),
  onSubmit: vi.fn(),
  pending: false,
  failure: null,
  summaryRef: null,
  loginHref: "/uk/account/login",
  ...overrides,
});

const formBase = {
  t,
  onSubmit: vi.fn(),
  pending: false,
  failure: null,
  saved: false,
  summaryRef: null,
};

/** The `<input ...>` tag of the control with this id. */
function inputOf(html: string, id: string): string {
  const match = html.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`));
  expect(match, `input #${id}`).not.toBeNull();
  return (match as RegExpMatchArray)[0];
}

describe("LoginFormView", () => {
  const html = renderToStaticMarkup(<LoginFormView {...loginProps()} />);

  it("labels both inputs and gives each the autocomplete value password managers expect", () => {
    expect(html).toContain('<label for="login-email"');
    expect(html).toContain('<label for="login-password"');
    const email = inputOf(html, "login-email");
    expect(email).toContain('type="email"');
    expect(email).toContain('autoComplete="email"');
    expect(email).toContain('autoCapitalize="off"');
    expect(email).toContain('spellCheck="false"');
    expect(email).toContain("required");
    const password = inputOf(html, "login-password");
    expect(password).toContain('type="password"');
    expect(password).toContain('autoComplete="current-password"');
    expect(password).toContain("required");
  });

  it("has one h1, a submit button and a link to registration that keeps next", () => {
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain('type="submit"');
    expect(html).toContain('href="/uk/account/register?next=%2Fuk%2Fcart"');
    expect(html).not.toContain('role="alert"');
  });

  it("disables the button and announces busy while a request is pending (no double submit)", () => {
    const pending = renderToStaticMarkup(<LoginFormView {...loginProps({ pending: true })} />);
    expect(pending).toMatch(
      /<button[^>]*type="submit"[^>]*disabled=""|<button[^>]*disabled=""[^>]*type="submit"/,
    );
    expect(pending).toContain('aria-busy="true"');
    expect(pending).toContain("§account.login.submitting");
    expect(html).not.toContain('aria-busy="true"');
  });

  it("shows a refused sign-in as ONE message that marks neither field", () => {
    const failure = failed(401, "unauthorized");
    const refused: Failure = { ...failure, messageKey: "account.login.invalid", fieldErrors: [] };
    const markup = renderToStaticMarkup(<LoginFormView {...loginProps({ failure: refused })} />);
    expect(markup).toContain('role="alert"');
    expect(markup).toContain("§account.login.invalid");
    expect(markup).not.toContain('aria-invalid="true"');
    expect(markup).not.toContain("aria-describedby");
  });

  it("marks the invalid field, links its error and lists it in the summary with a link to the field", () => {
    const failure = missingRequired({ email: "", password: "x" }, ["email", "password"]) as Failure;
    const markup = renderToStaticMarkup(<LoginFormView {...loginProps({ failure })} />);
    const email = inputOf(markup, "login-email");
    expect(email).toContain('aria-invalid="true"');
    expect(email).toContain('aria-describedby="login-email-error"');
    expect(markup).toContain('id="login-email-error"');
    expect(markup).toContain('href="#login-email"');
    expect(inputOf(markup, "login-password")).not.toContain('aria-invalid="true"');
    // The summary wrapper can take the focus.
    expect(markup).toMatch(/<div tabindex="-1"[^>]*>|<div[^>]*tabindex="-1"/i);
  });
});

describe("FormErrorSummary links", () => {
  const summaryFailure: Failure = {
    ...clientFailure("errors.network"),
    fieldErrors: [{ path: "email", code: "required", messageKey: "errors.required" }],
  };

  function renderLink(onNavigate: (path: string) => void) {
    const view = FormErrorSummary({
      failure: summaryFailure,
      t: sentinelTranslator(),
      labels: { email: "Email" },
      ids: { email: "login-email" },
      summaryRef: null,
      onNavigate,
    });
    const [link] = findElements(view, (element) => element.type === "a");
    return link as NonNullable<typeof link>;
  }

  function stubDocument(control: object | null) {
    vi.stubGlobal("document", { getElementById: () => control });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
  }

  function click(
    link: ReturnType<typeof renderLink>,
    defaultPrevented = false,
    modifiers: Record<string, unknown> = {},
  ) {
    const event = { defaultPrevented, button: 0, preventDefault: vi.fn(), ...modifiers };
    (link.props["onClick"] as (event: unknown) => void)(event);
    return event;
  }

  afterEach(() => vi.unstubAllGlobals());

  it("keeps the fragment href for a visitor without a script", () => {
    expect(renderLink(vi.fn()).props["href"]).toBe("#login-email");
  });

  it("focuses without scrolling, then scrolls the field's wrapper into view, and stops the browser's own jump", () => {
    const calls: string[] = [];
    const wrapper = {
      contains: () => true,
      scrollIntoView: (options: unknown) => calls.push(`wrapper ${JSON.stringify(options)}`),
    };
    stubDocument({
      labels: [{ parentElement: wrapper }],
      focus: (options: unknown) => calls.push(`focus ${JSON.stringify(options)}`),
      scrollIntoView: () => calls.push("control"),
    });
    const onNavigate = vi.fn();
    const event = click(renderLink(onNavigate));
    expect(onNavigate).toHaveBeenCalledWith("email");
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(calls).toEqual([
      'focus {"preventScroll":true}',
      'wrapper {"block":"nearest","behavior":"smooth"}',
    ]);
  });

  it("scrolls without animation under reduced motion", () => {
    const scrollIntoView = vi.fn();
    vi.stubGlobal("document", {
      getElementById: () => ({ focus: vi.fn(), scrollIntoView }),
    });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
    click(renderLink(vi.fn()));
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest", behavior: "instant" });
  });

  it("scrolls the control itself when its label's parent does not contain it", () => {
    const scrollIntoView = vi.fn();
    stubDocument({
      labels: [{ parentElement: { contains: () => false, scrollIntoView: vi.fn() } }],
      focus: vi.fn(),
      scrollIntoView,
    });
    click(renderLink(vi.fn()));
    expect(scrollIntoView).toHaveBeenCalledOnce();
  });

  it("leaves the default jump alone when the target does not exist", () => {
    stubDocument(null);
    const onNavigate = vi.fn();
    const event = click(renderLink(onNavigate));
    expect(onNavigate).toHaveBeenCalledWith("email");
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it("leaves modified and non-primary clicks to the browser", () => {
    stubDocument({ focus: vi.fn(), scrollIntoView: vi.fn() });
    for (const modifiers of [
      { metaKey: true },
      { ctrlKey: true },
      { shiftKey: true },
      { altKey: true },
      { button: 1 },
    ]) {
      const onNavigate = vi.fn();
      const event = click(renderLink(onNavigate), false, modifiers);
      expect(event.preventDefault).not.toHaveBeenCalled();
      expect(onNavigate).not.toHaveBeenCalled();
    }
  });

  it("does nothing when another handler already revealed the field", () => {
    stubDocument({ focus: vi.fn(), scrollIntoView: vi.fn() });
    const onNavigate = vi.fn();
    click(renderLink(onNavigate), true);
    expect(onNavigate).not.toHaveBeenCalled();
  });
});

describe("RegisterFormView", () => {
  const html = renderToStaticMarkup(<RegisterFormView {...registerProps()} />);

  it("asks only for email and password, with the password-manager autocomplete tokens", () => {
    expect(inputOf(html, "register-email")).toContain('autoComplete="email"');
    expect(inputOf(html, "register-password")).toContain('autoComplete="new-password"');
    expect(inputOf(html, "register-password")).toContain('type="password"');
    expect(html.match(/<input\b/g)).toHaveLength(2);
  });

  it("states the password rules as a hint linked to the field, and keeps the password required", () => {
    expect(html).toContain("§account.password.rules");
    expect(inputOf(html, "register-password")).toContain(
      'aria-describedby="register-password-hint"',
    );
    expect(html).toContain('id="register-password-hint"');
    expect(inputOf(html, "register-password")).toContain("required");
  });

  it("shows the API's password and email errors from errors.field.* and a taken email in plain words", () => {
    const failure = {
      ...failed(400, "validation_failed", {
        errors: [
          { path: "password", code: "too_short" },
          { path: "email", code: "conflict" },
        ],
      }),
    };
    failure.fieldErrors[1] = {
      path: "email",
      code: "conflict",
      messageKey: "account.register.emailTaken",
    };
    const markup = renderToStaticMarkup(<RegisterFormView {...registerProps({ failure })} />);
    expect(markup).toContain("§errors.field.too_short");
    expect(markup).toContain("§account.register.emailTaken");
    expect(inputOf(markup, "register-password")).toContain('aria-invalid="true"');
    expect(inputOf(markup, "register-password")).toContain(
      "register-password-hint register-password-error",
    );
    expect(markup).not.toContain("English detail");
  });
});

it.each([
  ["register", <RegisterForm next={undefined} />],
  ["login", <LoginForm next={undefined} emailDelivery={false} />],
] as const)("gives two mounted %s forms distinct input IDs with their own labels", (_, form) => {
  accountState.isGuest = true;
  try {
    const markup = renderToStaticMarkup(
      <I18nProvider locale="en" messages={pickClientMessages(en)}>
        <main>{form}</main>
        <dialog>{form}</dialog>
      </I18nProvider>,
    );
    const ids = [...markup.matchAll(/<input[^>]*\sid="([^"]+)"/g)].map((match) => match[1]);
    const labels = [...markup.matchAll(/<label[^>]*\sfor="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(4);
    expect(labels).toEqual(ids);
  } finally {
    accountState.isGuest = false;
  }
});

it.each([false, true])("replaces history only for an in-dialog switch (inModal=%s)", (inModal) => {
  for (const [view, href] of [
    [LoginFormView(loginProps({ inModal })), loginProps().registerHref],
    [RegisterFormView(registerProps({ inModal })), registerProps().loginHref],
  ] as const) {
    const [link] = findElements(view, (element) => element.props["href"] === href);
    expect(link).toBeDefined();
    expect(link?.props["replace"]).toBe(inModal);
  }
});

it("falls back to the email in the already-signed-in view when there is no first name", () => {
  const account = customer({ firstName: null, lastName: null });
  const html = renderToStaticMarkup(
    <AlreadySignedInView
      t={createTranslator(en, "en")}
      locale="en"
      session={{ status: "signedIn", customer: account }}
    />,
  );
  expect(html).toContain(`Signed in as ${account.email}`);
});

describe("ProfileFormView and PasswordFormView", () => {
  it("renders a nameless customer's profile with blank, optional name fields", () => {
    const html = renderToStaticMarkup(
      <I18nProvider locale="en" messages={pickClientMessages(en)}>
        <ProfilePage />
      </I18nProvider>,
    );
    for (const id of ["profile-first-name", "profile-last-name"]) {
      const input = inputOf(html, id);
      expect(input).toContain('value=""');
      expect(input).not.toContain("required");
    }
  });

  it("edit the profile with the names and phone autocomplete tokens", () => {
    const html = renderToStaticMarkup(
      <ProfileFormView
        locale="uk"
        {...formBase}
        values={{ firstName: "Ada", lastName: "S", phone: "" }}
        onValueChange={vi.fn()}
      />,
    );
    expect(inputOf(html, "profile-first-name")).toContain('autoComplete="given-name"');
    expect(inputOf(html, "profile-first-name")).toContain('value="Ada"');
    expect(inputOf(html, "profile-last-name")).toContain('autoComplete="family-name"');
    expect(inputOf(html, "profile-phone")).toContain('autoComplete="tel"');
    expect(html).not.toContain("§account.profile.saved");
    const saved = renderToStaticMarkup(
      <ProfileFormView
        locale="uk"
        {...formBase}
        saved
        values={{ firstName: "A", lastName: "S", phone: "" }}
        onValueChange={vi.fn()}
      />,
    );
    expect(saved).toContain("§account.profile.saved");
    expect(saved).toContain('<div role="status">');
  });

  it("change the password with current-password and new-password, empty and never echoed", () => {
    const html = renderToStaticMarkup(
      <PasswordFormView
        {...formBase}
        email="shopper@example.com"
        values={{ currentPassword: "", newPassword: "" }}
        onValueChange={vi.fn()}
      />,
    );
    const current = inputOf(html, "password-current");
    expect(current).toContain('autoComplete="current-password"');
    expect(current).toContain('type="password"');
    const next = inputOf(html, "password-new");
    expect(next).toContain('autoComplete="new-password"');
    expect(next).toContain('type="password"');
    expect(next).toContain('aria-describedby="password-new-hint"');
    expect(html).toContain("§account.password.rules");
    // The hidden username lets password managers update the saved login (UI audit 2026-12-09, Q19).
    const username = html.match(/<input[^>]*name="username"[^>]*>/)?.[0] ?? "";
    expect(username).toContain('autoComplete="username"');
    expect(username).toContain('value="shopper@example.com"');
    expect(username).toContain('tabindex="-1"');
    expect(username).toContain('class="sr-only"');
    expect(html.indexOf('name="username"')).toBeLessThan(html.indexOf('id="password-new"'));
  });

  it("map the API's wrong-current-password error to the current password field", () => {
    const failure = failed(400, "validation_failed", {
      errors: [{ path: "currentPassword", code: "incorrect" }],
    });
    const html = renderToStaticMarkup(
      <PasswordFormView
        {...formBase}
        email="shopper@example.com"
        failure={failure}
        values={{ currentPassword: "", newPassword: "" }}
        onValueChange={vi.fn()}
      />,
    );
    expect(inputOf(html, "password-current")).toContain('aria-invalid="true"');
    expect(html).toContain("§errors.field.incorrect");
  });
});

describe("AccountGateView", () => {
  const gate = (state: Parameters<typeof AccountGateView>[0]["state"]) =>
    renderToStaticMarkup(
      <AccountGateView
        state={state}
        t={t}
        title="§title"
        signInHref="/uk/account/login?next=%2Fuk%2Faccount"
        onRetry={vi.fn()}
      >
        {(who) => <p>§inside {who.id}</p>}
      </AccountGateView>,
    );

  it("shows the page only to a signed-in customer", () => {
    expect(gate({ status: "signedIn", customer: customer() })).toContain("§inside customer-1");
    for (const status of ["loading", "guest", "error"] as const) {
      expect(gate({ status })).not.toContain("§inside");
    }
  });

  it("sends a guest to the login page with the page they wanted as next", () => {
    const html = gate({ status: "guest" });
    expect(html).toContain('href="/uk/account/login?next=%2Fuk%2Faccount"');
    expect(html).toContain("§account.gate.redirecting");
    expect(html.match(/<h1/g)).toHaveLength(1);
  });

  it("offers a retry when the session cannot be read, and a busy skeleton while it loads", () => {
    expect(gate({ status: "error" })).toContain("§account.gate.retry");
    const loading = gate({ status: "loading" });
    expect(loading).toContain('aria-busy="true"');
    expect(loading).toContain("§account.loading");
    // Every state of the route has one heading, the server-rendered one too.
    for (const status of ["loading", "guest", "error"] as const) {
      expect(gate({ status }).match(/<h1[^>]*>§title<\/h1>/g), status).toHaveLength(1);
    }
    expect(gate({ status: "signedIn", customer: customer() })).not.toContain("§title");
  });
});

describe("AccountOverviewView", () => {
  it("shows the customer's details as text, never as markup", () => {
    const real = createTranslator(en, "en");
    const hostile = customer({
      firstName: "<script>alert(1)</script>",
      lastName: '"><img src=x onerror=alert(2)>',
      email: "x@example.test",
    });
    const html = renderToStaticMarkup(
      <AccountOverviewView
        customer={hostile}
        t={real}
        locale="en"
        pending={false}
        failure={null}
        onLogout={vi.fn()}
      />,
    );
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("x@example.test");
    expect(html).toContain("Not set");
    expect(html).toContain("October 1, 2026");
  });

  it("shows a translated fallback for each missing name", () => {
    const html = renderToStaticMarkup(
      <AccountOverviewView
        customer={customer({ firstName: null, lastName: null })}
        t={t}
        locale="en"
        pending={false}
        failure={null}
        onLogout={vi.fn()}
      />,
    );
    expect(html.match(/§account\.overview\.noName/g)).toHaveLength(2);
  });

  it("signs out through the logout button and links to the profile page", () => {
    const onLogout = vi.fn();
    const view = (
      <AccountOverviewView
        customer={customer()}
        t={t}
        locale="uk"
        pending={false}
        failure={null}
        onLogout={onLogout}
      />
    );
    const element = AccountOverviewView({
      customer: customer(),
      t,
      locale: "uk",
      pending: false,
      failure: null,
      onLogout,
    });
    const [logout] = findElements(
      element,
      (candidate) =>
        candidate.type === Button &&
        textOf(candidate.props.children as never) === "§account.logout",
    );
    expect(logout).toBeDefined();
    (logout?.props.onClick as () => void)();
    expect(onLogout).toHaveBeenCalledTimes(1);
    const html = renderToStaticMarkup(view);
    expect(html).toContain('href="/uk/account/profile"');
    // The orders and "Privacy and data" are in the account menu beside every account page (AccountNavView), not repeated here.
    expect(html).not.toContain('href="/uk/account/orders"');
    expect(html.match(/<h1/g)).toHaveLength(1);
  });

  it("disables sign-out while it runs and shows a failed one in an alert", () => {
    const html = renderToStaticMarkup(
      <AccountOverviewView
        customer={customer()}
        t={t}
        locale="uk"
        pending
        failure={clientFailure("errors.network")}
        onLogout={vi.fn()}
      />,
    );
    expect(html).toMatch(/<button[^>]*disabled=""/);
    expect(html).toContain("§account.logout.pending");
    expect(html).toContain('role="alert"');
    expect(html).toContain("§errors.network");
  });
});

describe("CartNoticesView", () => {
  it("renders nothing without notices", () => {
    expect(renderToStaticMarkup(<CartNoticesView notices={[]} t={t} onDismiss={vi.fn()} />)).toBe(
      "",
    );
  });

  it("lists each notice of a sign-in exactly once, with a dismiss button wired to onDismiss", () => {
    const onDismiss = vi.fn();
    const notices = [{ code: "quantity_capped" }, { code: "lines_dropped" }] as const;
    const element = CartNoticesView({ notices, t, onDismiss });
    const html = renderToStaticMarkup(
      <CartNoticesView notices={notices} t={t} onDismiss={onDismiss} />,
    );
    expect(html.match(/§account\.cartNotice\.quantity_capped/g)).toHaveLength(1);
    expect(html.match(/§account\.cartNotice\.lines_dropped/g)).toHaveLength(1);
    expect(html.match(/§account\.cartNotice\.dismiss/g)).toHaveLength(1);
    expect(html).toContain('role="status"');
    const [dismiss] = findElements(element, (candidate) => candidate.type === Button);
    (dismiss?.props.onClick as () => void)();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("words a notice code from the future generically instead of failing", () => {
    const html = renderToStaticMarkup(
      <CartNoticesView notices={[{ code: "something_new" } as never]} t={t} onDismiss={vi.fn()} />,
    );
    expect(html).toContain("§account.cartNotice.generic");
  });
});

describe("account views: language and text", () => {
  const createdAt = "2026-10-01T10:00:00.000Z";
  const signedIn = {
    status: "signedIn",
    customer: customer({ firstName: "§n", lastName: "§l", email: "§e", phone: "+380501234567" }),
  } as const;
  const views = (translator: typeof t, locale: "uk" | "en") => ({
    login: <LoginFormView {...loginProps({ t: translator })} />,
    loginFailed: (
      <LoginFormView
        {...loginProps({ t: translator, failure: clientFailure("account.login.invalid") })}
      />
    ),
    register: <RegisterFormView {...registerProps({ t: translator })} />,
    profile: (
      <ProfileFormView
        locale={locale}
        {...formBase}
        t={translator}
        saved
        values={{ firstName: "", lastName: "", phone: "" }}
        onValueChange={vi.fn()}
      />
    ),
    password: (
      <PasswordFormView
        {...formBase}
        email="shopper@example.com"
        t={translator}
        saved
        values={{ currentPassword: "", newPassword: "" }}
        onValueChange={vi.fn()}
      />
    ),
    overview: (
      <AccountOverviewView
        customer={signedIn.customer}
        t={translator}
        locale={locale}
        pending={false}
        failure={null}
        onLogout={vi.fn()}
      />
    ),
    already: <AlreadySignedInView t={translator} locale={locale} session={signedIn} />,
    notices: (
      <CartNoticesView notices={[{ code: "lines_dropped" }]} t={translator} onDismiss={vi.fn()} />
    ),
  });

  it("has no hardcoded text and no untranslated label", () => {
    for (const [name, element] of Object.entries(views(t, "uk"))) {
      // The member-since date is formatted data, like a price.
      // Dates and the stored phone (formatted as the checkout shows it) are data, not wording.
      const html = renderToStaticMarkup(element)
        .replaceAll(formatDate(createdAt, "uk"), "")
        .replaceAll("+380 (50) 123-45-67", "");
      // Calling codes are formatted phone data, like dates and prices.
      expect(
        leftoverText(
          html
            .replace(/<select[^>]*id="[^"]*phone-country"[\s\S]*?<\/select>/g, "")
            .replace(/<span aria-hidden="true">[\p{Regional_Indicator} ]+\+\d+<\/span>/gu, ""),
        ),
        name,
      ).toBe("");
      for (const value of textAttributes(html))
        expect(
          value.startsWith("§") ||
            (name === "profile" && value === phonePlaceholder(checkoutConfig.phoneDefaultCountry)),
          `${name}: ${value}`,
        ).toBe(true);
    }
  });

  it("renders with the real Ukrainian and English messages (a missing key would throw)", () => {
    for (const [messages, locale] of [
      [uk, "uk"],
      [en, "en"],
    ] as const) {
      for (const element of Object.values(
        views(createTranslator(pickClientMessages(messages), locale), locale),
      )) {
        expect(() => renderToStaticMarkup(element)).not.toThrow();
      }
    }
  });
});

describe("account menu of the account pages (side menu on desktop, tabs on a phone)", () => {
  it("scrolls the phone tab row so the current tab is centred, within the row's scroll range", () => {
    // A 375 px row with 718 px of tabs: "Мої адреси" starts at 377 px (measured, UI audit 2026-12-09 Q9).
    expect(
      centredScrollLeft({ rowWidth: 375, contentWidth: 718, itemLeft: 377, itemWidth: 121 }),
    ).toBe(250);
    // The last tab cannot scroll past the end of the row.
    expect(
      centredScrollLeft({ rowWidth: 375, contentWidth: 718, itemLeft: 600, itemWidth: 118 }),
    ).toBe(343);
    // The first tab never gives a negative offset.
    expect(
      centredScrollLeft({ rowWidth: 375, contentWidth: 718, itemLeft: 16, itemWidth: 110 }),
    ).toBe(0);
  });

  it("lists the account sections as links in a labelled nav and marks the current one", () => {
    const html = renderToStaticMarkup(
      <AccountNavView t={t} locale="uk" current={currentAccountLink("/account/orders/AB-12")} />,
    );
    expect(html).toMatch(/^<nav aria-label="§nav\.account\.sections">/);
    const links = [...html.matchAll(/<a [^>]*href="([^"]+)"[^>]*>([^<]*)<\/a>/g)].map((match) => [
      match[1],
      match[2],
    ]);
    expect(links).toEqual([
      ["/uk/account", "§nav.account.overview"],
      ["/uk/account/orders", "§nav.account.orders"],
      ["/uk/account/profile", "§nav.account.profile"],
      ["/uk/account/addresses", "§savedAddresses.title"],
      ["/uk/account/data", "§nav.account.privacy"],
    ]);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(
      /aria-current="page"[^>]*href="\/uk\/account\/orders"|href="\/uk\/account\/orders"[^>]*aria-current="page"/,
    );
    // Tabs below `lg` (a row that scrolls), a column from `lg`.
    expect(html).toContain("overflow-x-auto");
    expect(html).toContain("lg:flex-col");
    expect(leftoverText(html)).toBe("");
  });

  it("marks the overview only on /account itself and each section on its own pages", () => {
    expect(currentAccountLink("/account")).toBe("/account");
    expect(currentAccountLink("/account/profile")).toBe("/account/profile");
    expect(currentAccountLink("/account/addresses")).toBe("/account/addresses");
    expect(currentAccountLink("/account/data")).toBe("/account/data");
    expect(currentAccountLink("/account/orders")).toBe("/account/orders");
    expect(currentAccountLink("/account/ordersx")).toBeNull();
    expect(currentAccountLink("/account/login")).toBeNull();
    expect(currentAccountLink("/cart")).toBeNull();
  });

  it("has real labels in both languages and calls 'Your data' Privacy and data", () => {
    for (const [messages, locale] of [
      [uk, "uk"],
      [en, "en"],
    ] as const) {
      const real = createTranslator(messages, locale);
      const html = renderToStaticMarkup(<AccountNavView t={real} locale={locale} current={null} />);
      expect(html).not.toContain("§");
    }
    expect(en["nav.account.privacy"]).toBe("Privacy and data");
    expect(en["account.data.title"]).toBe("Privacy and data");
    expect(uk["nav.account.privacy"]).toBe("Конфіденційність і дані");
  });
});

// The suite has no DOM dependency: capture the real form's submit handler during an actual React server render.
// This exercises useForm and the account store/API boundary without replacing either implementation.
function profileHarness(phone: string | null, firstName = "Ada") {
  profileHooks.slots = [];
  profileHooks.effects = [];
  const who = customer({ phone, firstName });
  const { client, calls } = immediateClient(() => json({ customer: who }));
  const store = createAccountStore({ client, onSessionChanged: vi.fn() });
  const submit: { current: ((event: FormEvent<HTMLFormElement>) => void) | null } = {
    current: null,
  };
  let change: Parameters<typeof ProfileFormView>[0]["onValueChange"];
  function Probe() {
    profileHooks.cursor = 0;
    profileHooks.active = true;
    let view: ReturnType<typeof ProfileForm>;
    try {
      view = ProfileForm({ customer: who });
    } finally {
      profileHooks.active = false;
    }
    submit.current = view.props.onSubmit;
    change = view.props.onValueChange;
    return view;
  }
  const render = () =>
    renderToStaticMarkup(
      <I18nProvider locale="en" messages={pickClientMessages(en)}>
        <AccountStoreContext.Provider value={store}>
          <Probe />
        </AccountStoreContext.Provider>
      </I18nProvider>,
    );
  return {
    html: render(),
    render,
    change(name: "firstName" | "lastName" | "phone", value: string) {
      change(name, value);
    },
    flushEffects() {
      const effects = profileHooks.effects.splice(0);
      for (const effect of effects) effect();
    },
    calls,
    async submit() {
      if (submit.current === null) throw new Error("Profile form did not render");
      await submit.current({ preventDefault: vi.fn() } as unknown as FormEvent<HTMLFormElement>);
    },
  };
}

describe("profile phone submission with real useForm/account store", () => {
  it.each(["Ada", ""])(
    "dismisses the stale phone summary without moving focus; an empty first name is not an error (firstName=%j)",
    async (firstName) => {
      let focused = "profile-phone";
      vi.stubGlobal("document", {
        getElementById: (id: string) => ({
          focus() {
            focused = id;
          },
        }),
      });
      try {
        const profile = profileHarness("12", firstName);
        profile.flushEffects();
        await profile.submit();
        const invalid = profile.render();
        profile.flushEffects();
        // Names are optional (ADR 0068), so the phone is the only invalid field either way.
        expect(focused).toBe("profile-phone");
        expect(invalid).toContain('href="#profile-phone"');
        expect(invalid).toContain("The number is too short");
        expect(invalid).not.toContain('href="#profile-first-name"');
        focused = "profile-phone";
        profile.change("phone", "(50) 123-45-67");
        const edited = profile.render();
        profile.flushEffects();
        expect(edited).not.toContain('href="#profile-phone"');
        expect(edited).not.toContain("The number is too short");
        expect(edited).not.toContain('role="alert"');
        expect(focused).toBe("profile-phone");
        profile.change("phone", "(1");
        profile.render();
        await profile.submit();
        expect(profile.render()).toContain('href="#profile-phone"');
        profile.flushEffects();
        expect(focused).toBe("profile-phone");
        expect(profile.calls).toHaveLength(0);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("shows stored E.164 as national text and sends E.164", async () => {
    const profile = profileHarness("+380501234567");
    expect(inputOf(profile.html, "profile-phone")).toContain('value="(50) 123-45-67"');
    expect(profile.html).toContain('aria-label="Phone country"');
    expect(profile.html).not.toContain('id="profile-phone-hint"');
    await profile.submit();
    expect(profile.calls).toHaveLength(1);
    expect(profile.calls[0]).toMatchObject({
      method: "PATCH",
      url: "/store/account/me",
      body: { phone: "+380501234567" },
    });
  });

  it.each([
    ["+48512345678", "512 345 678"],
    ["+4915112345678", "15112345678"],
    ["+12025550100", "(202) 555-0100"],
  ])("submits a selected foreign country as E.164: %s", async (e164, text) => {
    const profile = profileHarness(null);
    profile.change("phone", e164);
    expect(inputOf(profile.render(), "profile-phone")).toContain(`value="${text}"`);
    await profile.submit();
    expect(profile.calls[0]?.body).toMatchObject({ phone: e164 });
  });

  it("keeps a foreign country code in the request", async () => {
    const profile = profileHarness("+12025550100");
    expect(inputOf(profile.html, "profile-phone")).toContain('value="(202) 555-0100"');
    await profile.submit();
    expect(profile.calls[0]?.body).toMatchObject({ phone: "+12025550100" });
  });

  it("refuses a short phone before any API call; its failure has a linked field message", async () => {
    const profile = profileHarness("12");
    await profile.submit();
    expect(profile.calls).toHaveLength(0);
    const html = renderToStaticMarkup(
      <ProfileFormView
        locale="uk"
        {...formBase}
        failure={phoneFailure("phone", "too_short")}
        values={{ firstName: "Ada", lastName: "S", phone: "(12)" }}
        onValueChange={vi.fn()}
      />,
    );
    expect(inputOf(html, "profile-phone")).toContain('aria-invalid="true"');
    expect(html).toContain("§checkout.field.phone.error.too_short");
    expect(html).toContain('href="#profile-phone"');
  });

  it("sends null for an empty phone", async () => {
    const profile = profileHarness(null);
    expect(inputOf(profile.html, "profile-phone")).toContain('value=""');
    await profile.submit();
    expect(profile.calls[0]?.body).toMatchObject({ phone: null });
  });
});
