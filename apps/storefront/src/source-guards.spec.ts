import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.spec\.tsx?$/.test(name) ? [path] : [];
  });
}

const root = import.meta.dirname;
// Test fixtures hold API-shaped sample data (they may name options); real source must not.
const sources = sourceFiles(root)
  .filter((path) => !/test-(fixtures|helpers)\.tsx?$/.test(path))
  .map((path) => ({ path: relative(root, path), text: readFileSync(path, "utf8") }));

describe("source guards (AGENTS.md sections 2.3 and 11)", () => {
  it("finds the sources it guards", () => {
    expect(sources.length).toBeGreaterThan(30);
  });

  it("sets one cookie from the storefront, the theme preference, from exactly two files and only through themeCookie (privacy UI review F3, design batch B)", () => {
    // The cookie statement (docs/privacy/README.md section 5): the API sets the cart and session cookies; the storefront sets
    // only `fluxkit_theme` (a preference, set when the shopper picks a theme). A named-file guard would miss a new file, so
    // this scans every non-spec source under src and allows the theme switch and the no-script route handler only.
    const writesCookie =
      /document\s*\.\s*cookie|\bcookieStore\b|["']set-cookie["']|\bcookies\s*\(\s*\)\s*\)?\s*\.\s*set\b|\.cookies\s*\.\s*set\b/i;
    const withoutComments = (text: string) =>
      text.replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/[^\n]*/g, "$1");
    expect(writesCookie.test("document.cookie = 'a=b'")).toBe(true);
    expect(writesCookie.test("await cookieStore.set('a', 'b')")).toBe(true);
    expect(writesCookie.test("(await cookies()).set('a', 'b')")).toBe(true);
    expect(writesCookie.test("cookies().set('a', 'b')")).toBe(true);
    expect(writesCookie.test("response.cookies.set('a', 'b')")).toBe(true);
    const allowed = [join("components", "theme-switch.tsx"), join("lib", "theme-route.ts")];
    const writers = sources.filter((file) => writesCookie.test(withoutComments(file.text)));
    expect(writers.map((file) => file.path).sort()).toEqual([...allowed].sort());
    for (const file of writers) {
      const code = withoutComments(file.text);
      // Every write takes its whole value from `themeCookie` (lib/theme-mode.ts), which writes `fluxkit_theme` and nothing else.
      const writes = [
        ...code.matchAll(/document\.cookie\s*=\s*([^;]*);|["']Set-Cookie["']\s*:\s*([^,\n]*)/gi),
      ];
      expect(writes.length, file.path).toBeGreaterThan(0);
      for (const write of writes) {
        expect((write[1] ?? write[2] ?? "").trim(), file.path).toMatch(/^themeCookie\(/);
      }
      expect(code, file.path).not.toMatch(/\bcookieStore\b|\.cookies\s*\.\s*set\b/);
    }
    const builder = readFileSync(join(root, "lib", "theme-mode.ts"), "utf8");
    expect(builder).toMatch(/`\$\{THEME_COOKIE\}=\$\{choice\}`/);
  });

  it('gives every <form> method="post", so a submit before hydration never puts a password or personal data into a URL', () => {
    // Until React hydrates, the browser submits natively; a form without a method uses GET and the values land in the address
    // bar, the history, access logs and the Referer of later requests. Allow-list: none (every form holds personal data or a quantity).
    const uiRoot = join(root, "..", "..", "..", "packages", "ui", "src");
    const uiSources = sourceFiles(uiRoot).map((path) => ({
      path: relative(join(root, "..", "..", ".."), path),
      text: readFileSync(path, "utf8"),
    }));
    const forms = [...sources, ...uiSources].flatMap((file) =>
      [...file.text.matchAll(/<form\b(?:[^>]|=>)*>/g)].map((match) => ({
        path: file.path,
        tag: match[0],
      })),
    );
    expect(forms.length).toBeGreaterThanOrEqual(6);
    // Allow-list: the two SEARCH forms, which are GET on purpose (search plan section 9): the words are the search itself,
    // the result must be an address that can be shared and bookmarked, and both work before the script has loaded. They
    // carry no personal data: the header box holds the typed words (`q`), the filter form holds facet values and prices.
    const searchForms = [
      join("components", "search-box.tsx"),
      join("components", "search-island.tsx"),
    ];
    // The theme switch (design batch B) posts its one value to the storefront's own `/theme` route without a script; it holds
    // no personal data (light, dark or system, and the current path).
    const themeForm = join("components", "theme-switch.tsx");
    for (const form of forms) {
      if (form.path === themeForm) {
        expect(form.tag).toMatch(/\bmethod="post"/);
        expect(form.tag).toMatch(/\baction="\/theme"/);
        continue;
      }
      if (searchForms.includes(form.path)) {
        expect(form.tag, `${form.path}: a search form is GET`).toMatch(/\bmethod="get"/);
        continue;
      }
      expect(form.tag, `${form.path}: a form without method="post"`).toMatch(/\bmethod="post"/);
      expect(form.tag, `${form.path}: a form must not name an action`).not.toMatch(/\baction=/);
    }
    expect(
      forms
        .filter((form) => searchForms.includes(form.path))
        .map((form) => form.path)
        .sort(),
    ).toEqual([...searchForms].sort());
  });

  it("never returns a fresh object from a useSyncExternalStore snapshot (the 'My orders' error, 2026-11-02)", () => {
    // React compares two calls of getSnapshot with Object.is. A literal such as `store?.getState() ?? { status: "loading" }`
    // is a new object on every call: React (development) reports "The result of getSnapshot should be cached" and `next
    // dev` shows it as an error on the page. A fallback must be a module constant.
    const calls = (text: string) =>
      [...text.matchAll(/useSyncExternalStore(?:<[^>]*>)?\(([\s\S]*?)\);/g)].map(
        (match) => match[1] as string,
      );
    const freshObject = /\?\?\s*\{|=>\s*\(\s*\{|=>\s*\[|\?\?\s*\[/;
    expect(freshObject.test(`() => store?.getState() ?? { status: "loading" }`)).toBe(true);
    expect(freshObject.test(`() => ({ status: "loading" })`)).toBe(true);
    expect(freshObject.test(`() => store?.getState() ?? LOADING`)).toBe(false);
    const checked = sources.flatMap((file) => calls(file.text).map((call) => ({ file, call })));
    expect(checked.length).toBeGreaterThanOrEqual(8);
    for (const { file, call } of checked) {
      expect(freshObject.test(call), `${file.path}: ${call.trim()}`).toBe(false);
    }
  });

  it("mounts RouteFocus in the shell, so the focus follows a client-side navigation (review L9)", () => {
    const shell = sources.find((file) => file.path === join("components", "site-shell.tsx"));
    expect(shell?.text).toMatch(/<RouteFocus\s*\/>/);
  });

  it("sets raw HTML only in the JSON-LD component, which escapes it", () => {
    const users = sources.filter((file) => file.text.includes("dangerouslySetInnerHTML"));
    expect(users.map((file) => file.path)).toEqual(["components/json-ld.tsx"]);
    expect(users[0]?.text).toContain("serializeJsonLd");
  });

  it("never hardcodes a niche-specific option or attribute name (they are data from the API)", () => {
    const niche = /["'`](size|sizes|color|colour|colors|material|weight|flavor|pack)["'`]/i;
    // `sizes="..."` of next/image is an attribute name, written without quotes around the word itself.
    for (const file of sources) {
      expect(niche.test(file.text), `${file.path} names a niche-specific field`).toBe(false);
    }
  });

  it("does no floating point money math (amounts are integers and strings)", () => {
    // `Math.round(` and `* 10 **` too (review F5): the price boxes' conversion once survived as
    // `Math.round(Number(text) * 10 ** exponent)`, which neither of the narrower forms matched.
    const floatMoney =
      /\/\s*100\b|\*\s*100\b|toFixed\(|parseFloat\(|Math\.round\(|\*\s*10\s*\*\*|\*\*\s*exponent/;
    for (const file of sources) {
      expect(floatMoney.test(file.text), `${file.path} looks like float money math`).toBe(false);
    }
  });

  it("loads images only through StoreImage, so the host allow-list cannot be bypassed", () => {
    // `LocalPicture` (design batch B) shows the template's own files under public/ from the config files only: it takes a
    // `LocalImage` (a site-relative path, refused otherwise) and nothing a shopper or the API supplies.
    const localPicture = sources.find(
      (file) => file.path === join("components", "local-picture.tsx"),
    );
    expect(localPicture?.text).toMatch(/image: LocalImage;/);
    expect(localPicture?.text).toContain("if (!/^\\/[A-Za-z0-9._-]/.test(image.src)) {");
    // The header logo (`config/brand.ts`, plan B1) is a plain `<img>` (no `next/image` client code in every page's shell),
    // checked at render by the brand config's one path rule (`isPublicFilePath`, also no `//` or `..`), its own files only.
    const brandLogo = sources.find((file) => file.path === join("components", "brand-logo.tsx"));
    expect(brandLogo?.text).toMatch(/picture: BrandPicture;/);
    expect(brandLogo?.text).toContain("if (!isPublicFilePath(picture.src)) {");
    expect(brandLogo?.text.match(/<img[\s>]/g)).toHaveLength(1);
    expect(brandLogo?.text).not.toMatch(/from ["']next\/image["']/);
    for (const file of sources) {
      if (file.path === join("components", "store-image.tsx")) continue;
      if (file.path === join("components", "local-picture.tsx")) continue;
      if (file.path === join("components", "brand-logo.tsx")) continue;
      expect(file.text, file.path).not.toMatch(/from ["']next\/image["']/);
      expect(file.text, file.path).not.toMatch(/<img[\s>]/);
    }
  });

  // The cart, the session and the account forms (plan: "no secrets in logs, URLs or localStorage"). The checkout attempt of
  // step 7 may use sessionStorage for its idempotency key; that file is outside this pattern.
  const personal = sources.filter((file) =>
    /(^|\/)(cart|account|session|login|register|profile|form|use-form|failure)[^/]*\.tsx?$/.test(
      file.path,
    ),
  );

  it("finds the cart and account sources it guards", () => {
    expect(personal.map((file) => file.path)).toEqual(
      expect.arrayContaining([
        join("lib", "cart-store.ts"),
        join("lib", "account-store.ts"),
        join("components", "login-form.tsx"),
        join("components", "use-form.ts"),
      ]),
    );
  });

  it("keeps the cart, the session and the account forms out of browser storage and cookies", () => {
    for (const file of personal) {
      expect(file.text, file.path).not.toMatch(
        /\b(localStorage|sessionStorage|indexedDB|document\.cookie)\b/,
      );
    }
  });

  it("never logs a password or a form value", () => {
    for (const file of personal) {
      for (const call of file.text.matchAll(/console\.\w+\([^;]*\)/gs)) {
        expect(call[0], `${file.path} logs ${call[0]}`).not.toMatch(/password|values|body/i);
      }
    }
  });

  it("navigates only to paths built by the safe builders (no raw next, no raw URL)", () => {
    const calls = sources.flatMap((file) =>
      [...file.text.matchAll(/router\.(?:push|replace)\(([^;]*)\);/gs)].map((match) => ({
        path: file.path,
        argument: match[1] as string,
      })),
    );
    expect(calls.length).toBeGreaterThan(3);
    for (const call of calls) {
      // `result.href` is the checkout outcome's link, built only by `guestOrderHref`, `accountOrderHref` or the cart path
      // (`lib/checkout-attempt.ts`, tested there).
      // `paymentReturnHref` accepts an attempt id (a UUID) and nothing else (`lib/payment-return.ts`, tested there).
      // `suggestionHref` is `localizedHref` of a product path with the slug encoded (`lib/suggest-source.ts`, tested there).
      expect(call.argument, `${call.path}: router.replace(${call.argument})`).toMatch(
        /^(safeNextPath\(|localizedHref\(|loginHref\(|paymentReturnHref\(|suggestionHref\(|signInHref$|result\.href$)/,
      );
    }
    for (const file of sources) {
      expect(file.text, file.path).not.toMatch(/window\.location\s*(=|\.(href|assign|replace))/);
    }
  });

  it("renders the cart notices of a sign-in in exactly one place, so they are shown once", () => {
    const shell = sources.filter((file) => /<SessionNotices\b/.test(file.text));
    expect(shell.map((file) => file.path)).toEqual([join("components", "site-shell.tsx")]);
    expect(shell[0]?.text.match(/<SessionNotices\b/g)).toHaveLength(1);
    const words = sources.filter(
      (file) =>
        file.path !== join("lib", "cart-model.ts") && /cartNoticeMessageKey\(/.test(file.text),
    );
    expect(words.map((file) => file.path)).toEqual([join("components", "session-notices.tsx")]);
  });

  // Step 7: the checkout attempt and the guest order token (plan, "Guest order token", "Checkout idempotency").
  const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");

  // Approved demo notice: only these literal calls in this file may use localStorage; identifiers could be shadowed.
  const demoDialogPath = join("components", "demo-notice-dialog.tsx");
  function withoutDemoStorage(path: string, text: string): string {
    if (path !== demoDialogPath) return text;
    return text
      .replace(/\bwindow\.localStorage\.getItem\("fluxkit_demo_notice_seen"\)/g, "")
      .replace(/\bwindow\.localStorage\.setItem\("fluxkit_demo_notice_seen", "true"\)/g, "");
  }

  const allowedDemoStorageCalls = [
    'window.localStorage.getItem("fluxkit_demo_notice_seen")',
    'window.localStorage.setItem("fluxkit_demo_notice_seen", "true")',
  ];
  it.each(allowedDemoStorageCalls)("allows the literal demo call in its own file: %s", (call) => {
    expect(withoutDemoStorage(demoDialogPath, call)).not.toMatch(/localStorage/);
  });

  it.each([
    'window.localStorage.getItem("another_key")',
    'window.localStorage.setItem("another_key", "true")',
    'window.localStorage.setItem("fluxkit_demo_notice_seen", "false")',
    'window.localStorage.setItem("fluxkit_demo_notice_seen", shopperData)',
    'window.localStorage.removeItem("fluxkit_demo_notice_seen")',
    "window.localStorage.clear()",
    'const SEEN_KEY = "fluxkit_demo_notice_seen"; window.localStorage.getItem(SEEN_KEY)',
    'const SEEN_KEY = "fluxkit_demo_notice_seen"; window.localStorage.setItem(SEEN_KEY, "true")',
    'const fluxkit_demo_notice_seen = "other"; window.localStorage.getItem(fluxkit_demo_notice_seen)',
  ])("rejects other demo keys, values and storage operations: %s", (text) => {
    expect(withoutDemoStorage(demoDialogPath, text)).toMatch(/localStorage/);
  });

  it.each(allowedDemoStorageCalls)("rejects the allowed demo call in another file: %s", (call) => {
    expect(withoutDemoStorage(join("components", "another-dialog.tsx"), call)).toMatch(
      /localStorage/,
    );
  });

  it.each([
    'const SEEN_KEY = "fluxkit_demo_notice_seen"; function read(SEEN_KEY: string) { return window.localStorage.getItem(SEEN_KEY); }',
    'const SEEN_KEY = "fluxkit_demo_notice_seen"; function write() { const SEEN_KEY = "other"; window.localStorage.setItem(SEEN_KEY, "true"); }',
  ])("rejects a shadowing parameter or variable at a demo storage call: %s", (text) => {
    expect(withoutDemoStorage(demoDialogPath, text)).toMatch(/localStorage/);
  });

  it("uses sessionStorage only for checkout/payment attempts, hand-off and draft; localStorage only for the demo seen key; no other cookies", () => {
    const storage = sources.filter((file) => /\bsessionStorage\b/.test(code(file.text)));
    // The islands obtain storage through the probing helper in the browser; the checkout draft
    // (review SQ-05) is reached only through `browserCheckoutDraftStorage` of `lib/checkout-draft.ts`.
    expect(storage.map((file) => file.path).sort()).toEqual(
      [
        join("components", "checkout-page.tsx"),
        join("components", "order-payment.tsx"),
        join("components", "payment-handoff-page.tsx"),
        join("components", "payment-return-page.tsx"),
        join("lib", "checkout-draft.ts"),
      ].sort(),
    );
    for (const file of storage) {
      expect(code(file.text), file.path).toMatch(
        file.path === join("lib", "checkout-draft.ts")
          ? /sessionDraftStorage\(\(\) => window\.sessionStorage\)/
          : /sessionAttemptStorage\(\(\) => window\.sessionStorage\)/,
      );
    }
    for (const file of sources) {
      const text = code(file.text);
      const checked = withoutDemoStorage(file.path, text);
      expect(checked, file.path).not.toMatch(/\b(localStorage|indexedDB)\b/);
      // The theme switch writes the theme preference cookie only (guarded by the cookie test at the top of this file).
      if (file.path === join("components", "theme-switch.tsx")) continue;
      expect(code(file.text), file.path).not.toMatch(/document\.cookie/);
    }
  });

  it("never sets the document title from the browser (the order page's title is fixed metadata)", () => {
    for (const file of sources) expect(code(file.text), file.path).not.toMatch(/document\.title/);
  });

  it("reads the fragment only in the guest order page, the locale switcher and the fragment-token hook, inside effects", () => {
    const readers = sources.filter((file) => /location\.hash/.test(code(file.text)));
    expect(readers.map((file) => file.path).sort()).toEqual(
      [
        join("components", "guest-order-page.tsx"),
        join("components", "locale-switcher.tsx"),
      ].sort(),
    );
    const page = sources.find((file) => file.path === join("components", "guest-order-page.tsx"));
    expect(code(page?.text ?? "")).toMatch(
      /useEffect\(\(\) => \{\s*const token = tokenFromFragment\(window\.location\.hash\);/,
    );
  });

  it("sends the guest token only through the lookup and cancel bodies of one module", () => {
    const callers = sources.filter((file) => /\.(lookupOrder|cancelOrder)\(/.test(code(file.text)));
    expect(callers.map((file) => file.path)).toEqual([join("lib", "order-store.ts")]);
    const routes = sources.filter((file) => file.path.includes(join("order", "[number]")));
    expect(routes.length).toBeGreaterThan(0);
    for (const route of routes) {
      // The server shell never reads anything that could carry the token.
      expect(code(route.text), route.path).not.toMatch(
        /searchParams|headers\(|cookies\(|accessToken|token/i,
      );
    }
  });

  // Shipping plan step 10: the browser talks to our API only, and never adds money.
  const shippingFiles = sources.filter((file) =>
    /(^|\/)(shipping-(?:model|store|text)|lookup-source|combobox-model|delivery-section|lookup-combobox)\.tsx?$/.test(
      file.path,
    ),
  );

  it("finds the delivery sources it guards", () => {
    expect(shippingFiles.map((file) => file.path).sort()).toEqual(
      [
        join("components", "delivery-section.tsx"),
        join("components", "lookup-combobox.tsx"),
        join("lib", "combobox-model.ts"),
        join("lib", "lookup-source.ts"),
        join("lib", "shipping-model.ts"),
        join("lib", "shipping-store.ts"),
        join("lib", "shipping-text.ts"),
      ].sort(),
    );
  });

  it("reaches carriers through our API and the typed client only: no fetch, no absolute URL, no other transport in the delivery code", () => {
    for (const file of shippingFiles) {
      const text = code(file.text);
      expect(text, file.path).not.toMatch(
        /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|https?:\/\//,
      );
    }
  });

  it("calls the options read from the shipping store and the carrier lookups from the pickers, nowhere else", () => {
    const callers = (name: string) =>
      sources
        .filter((file) => new RegExp(`\\.${name}\\(`).test(code(file.text)))
        .map((file) => file.path);
    expect(callers("getShippingOptions")).toEqual([join("lib", "shipping-store.ts")]);
    expect(callers("listShippingCities")).toEqual([join("components", "delivery-section.tsx")]);
    expect(callers("listShippingPickupPoints")).toEqual([
      join("components", "delivery-section.tsx"),
    ]);
  });

  it("never does arithmetic on an amount: the expected total is the server's or the cart's, copied", () => {
    const arithmetic = /\.amount\s*[-+*/%]|[-+*/%]\s*[\w.]+\.amount\b/;
    for (const file of sources) {
      expect(arithmetic.test(code(file.text)), `${file.path} computes with an amount`).toBe(false);
    }
  });

  it("chooses the expected total in the checkout store only (the form and the attempt hash just copy it)", () => {
    const setters = sources.filter((file) => /\bexpectedTotal\s*:/.test(code(file.text)));
    expect(setters.map((file) => file.path).sort()).toEqual(
      [
        join("lib", "checkout-attempt.ts"),
        join("lib", "checkout-form.ts"),
        join("lib", "checkout-store.ts"),
      ].sort(),
    );
    const store = sources.find((file) => file.path === join("lib", "checkout-store.ts"));
    expect(code(store?.text ?? "")).toMatch(
      /expectedTotal:\s*plan\.kind === "ship" \? plan\.total : current\.total/,
    );
  });

  it("never logs a token, a link, a body or form values in the checkout and order code", () => {
    const files = sources.filter((file) =>
      /(^|\/)(checkout|order|guest-order|account-orders|locale-switcher)[^/]*\.tsx?$/.test(
        file.path,
      ),
    );
    expect(files.length).toBeGreaterThanOrEqual(8);
    for (const file of files) {
      for (const call of code(file.text).matchAll(/console\.\w+\([^;]*\)/gs)) {
        expect(call[0], `${file.path} logs ${call[0]}`).not.toMatch(
          /token|hash|href|link|body|values|email|phone/i,
        );
      }
    }
  });

  // Email plan step 10: the emailed-link pages (forgot password, reset password, verify email).
  const emailFiles = sources.filter((file) =>
    /(^|\/)(account-(?:email-parts|forgot-password|reset-password|verify-email|verify-notice|email-flows)|use-fragment-token|fragment-token|reset-password-form)\.tsx?$/.test(
      file.path,
    ),
  );
  const tokenFiles = emailFiles.filter((file) =>
    /(reset-password|verify-email|fragment-token|email-flows)/.test(file.path),
  );

  it("finds the emailed-link sources it guards", () => {
    expect(emailFiles.map((file) => file.path).sort()).toEqual(
      [
        join("components", "account-email-parts.tsx"),
        join("components", "account-forgot-password.tsx"),
        join("components", "account-reset-password.tsx"),
        join("components", "account-verify-email.tsx"),
        join("components", "account-verify-notice.tsx"),
        join("components", "use-fragment-token.ts"),
        join("lib", "account-email-flows.ts"),
        join("lib", "fragment-token.ts"),
        join("lib", "reset-password-form.ts"),
      ].sort(),
    );
  });

  it("reads and removes the link's fragment in one place: takeFragmentToken, called by the hook only, which only the two token pages use", () => {
    const callers = sources.filter((file) => /\btakeFragmentToken\(/.test(code(file.text)));
    expect(callers.map((file) => file.path).sort()).toEqual(
      [join("components", "use-fragment-token.ts"), join("lib", "fragment-token.ts")].sort(),
    );
    const hookUsers = sources.filter((file) => /\buseFragmentToken(Read)?\(/.test(code(file.text)));
    expect(hookUsers.map((file) => file.path).sort()).toEqual(
      [
        join("components", "account-reset-password.tsx"),
        join("components", "account-verify-email.tsx"),
        join("components", "use-fragment-token.ts"),
      ].sort(),
    );
    // The scrub keeps the history entry's own state and never writes the fragment back.
    const lib = sources.find((file) => file.path === join("lib", "fragment-token.ts"));
    expect(code(lib?.text ?? "")).toMatch(
      /replaceState\(win\.history\.state, "", `\$\{pathname\}\$\{search\}`\)/,
    );
  });

  it("sends a link's token only through the confirm calls of one module, in the body (never in a URL)", () => {
    for (const name of [
      "confirmPasswordReset",
      "confirmEmailVerification",
      "requestPasswordReset",
      "requestEmailVerification",
    ]) {
      const callers = sources.filter((file) =>
        new RegExp(`\\bclient\\.${name}\\(`).test(code(file.text)),
      );
      expect(
        callers.map((file) => file.path),
        name,
      ).toEqual([join("lib", "account-email-flows.ts")]);
    }
    // The only template literal that holds a token is the in-memory map key of the settled confirmations.
    const templates = tokenFiles.flatMap((file) =>
      [...code(file.text).matchAll(/`[^`]*\$\{token\}[^`]*`/g)].map(
        (match) => `${file.path}: ${match[0]}`,
      ),
    );
    expect(templates).toEqual([
      `${join("lib", "account-email-flows.ts")}: \`confirmEmail:\${token}\``,
    ]);
    for (const file of tokenFiles) {
      // No navigation, link or history call may take the token.
      expect(code(file.text), file.path).not.toMatch(
        /(router\.\w+|history\.\w+|href=|localizedHref|authHref|loginHref)\([^;]*token/i,
      );
    }
  });

  it("shows 'Forgot password?' only through forgotPasswordHref(locale, emailDelivery), so no link exists without a mail provider", () => {
    const login = sources.find((file) => file.path === join("components", "login-form.tsx"));
    expect(code(login?.text ?? "")).toMatch(
      /forgotHref=\{forgotPasswordHref\(locale, emailDelivery\)\}/,
    );
    const hrefs = sources.filter((file) => /account\/forgot-password/.test(code(file.text)));
    expect(hrefs.map((file) => file.path).sort()).toEqual(
      [join("components", "account-reset-password.tsx"), join("lib", "email-links.ts")].sort(),
    );
  });

  it("uses no transport of its own, browser storage or console in the emailed-link code: the typed client only, nothing logged", () => {
    for (const file of emailFiles) {
      const text = code(file.text);
      expect(text, file.path).not.toMatch(
        /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|https?:\/\//,
      );
      expect(text, file.path).not.toMatch(
        /\b(localStorage|sessionStorage|indexedDB)\b|document\.cookie/,
      );
      expect(text, file.path).not.toMatch(/\bconsole\./);
      expect(text, file.path).not.toMatch(/document\.title|\.innerHTML/);
    }
  });

  it("puts no token, password or address into the title or the metadata of the three pages", () => {
    for (const name of ["forgot-password", "reset-password", "verify-email"]) {
      const route = sources.find((file) => file.path.includes(join("account", name, "page.tsx")));
      expect(route, name).toBeDefined();
      expect(code(route?.text ?? ""), name).not.toMatch(/token|password\b.*params|email.*params/i);
    }
  });

  // Payments plan step 9: the pay redirect, the return page and the payment section of the order pages.
  const paymentFiles = sources.filter((file) =>
    /(^|\/)(payment-\w[\w-]*|order-payment)\.tsx?$/.test(file.path),
  );

  it("finds the payment sources it guards", () => {
    expect(paymentFiles.map((file) => file.path).sort()).toEqual(
      [
        join("components", "order-payment.tsx"),
        join("components", "payment-method-choice.tsx"),
        join("components", "payment-handoff-page.tsx"),
        join("components", "payment-return-page.tsx"),
        join("components", "payment-section.tsx"),
        join("lib", "payment-attempt.ts"),
        join("lib", "payment-autostart.ts"),
        join("lib", "payment-handoff.ts"),
        join("lib", "payment-method-change.ts"),
        join("lib", "payment-method-name.ts"),
        join("lib", "payment-methods-store.ts"),
        join("lib", "payment-model.ts"),
        join("lib", "payment-poll.ts"),
        join("lib", "payment-redirect.ts"),
        join("lib", "payment-return-model.ts"),
        join("lib", "payment-return.ts"),
        join("lib", "payment-store.ts"),
      ].sort(),
    );
  });

  it("reaches the payment routes through the typed client only: no fetch, no absolute URL, no other transport", () => {
    for (const file of paymentFiles) {
      // Handoff allow-lists the LiqPay host (ADR 0059); it never hardcodes a full URL with a scheme.
      if (file.path === join("lib", "payment-handoff.ts")) {
        expect(code(file.text), file.path).not.toMatch(
          /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|https?:\/\//,
        );
        continue;
      }
      expect(code(file.text), file.path).not.toMatch(
        /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|https?:\/\//,
      );
    }
  });

  it("calls the payment routes from lib/payment-store.ts or the handoff bridge only (the guest token travels in their bodies there)", () => {
    for (const name of [
      "createOrderPayment",
      "getOrderPaymentStatus",
      "createAccountOrderPayment",
      "getAccountOrderPayment",
    ]) {
      const callers = sources
        .filter((file) => new RegExp(`\\.${name}\\(`).test(code(file.text)))
        .map((file) => file.path);
      expect(callers, name).toEqual([join("lib", "payment-store.ts")]);
    }
    for (const name of ["getOrderPaymentHandoff", "getAccountOrderPaymentHandoff"]) {
      const callers = sources
        .filter((file) => new RegExp(`\\.${name}\\(`).test(code(file.text)))
        .map((file) => file.path);
      expect(callers, name).toEqual([join("lib", "payment-handoff.ts")]);
    }
  });

  it("assigns the browser location in ONE place, lib/payment-redirect.ts, which checks the URL first", () => {
    const assigners = sources.filter((file) =>
      /\blocation\s*(=(?!=)|\.(href\s*=(?!=)|assign\(|replace\())/.test(code(file.text)),
    );
    expect(assigners.map((file) => file.path)).toEqual([join("lib", "payment-redirect.ts")]);
    const redirect = sources.find((file) => file.path === join("lib", "payment-redirect.ts"));
    expect(code(redirect?.text ?? "")).toMatch(
      /const url = providerRedirectUrl\(raw\);\s*if \(url === null\) return false;\s*win\.location\.assign\(url\);/,
    );
    // Provider pages are reached by navigating; the only form POST is the LiqPay handoff bridge (ADR 0059),
    // built in lib/payment-handoff.ts (not JSX <form>).
    for (const file of paymentFiles) {
      if (file.path === join("lib", "payment-handoff.ts")) continue;
      expect(code(file.text), file.path).not.toMatch(/<form\b/);
    }
    const handoff = sources.find((file) => file.path === join("lib", "payment-handoff.ts"));
    expect(code(handoff?.text ?? "")).toMatch(/createElement\("form"\)/);
    expect(code(handoff?.text ?? "")).toMatch(/www\.liqpay\.ua/);
  });

  it("feeds goToProvider from the API's answer only: never from a query string, a fragment or storage", () => {
    const callers = sources.filter((file) => /\bgoToProvider\(/.test(code(file.text)));
    expect(callers.map((file) => file.path).sort()).toEqual(
      [join("components", "order-payment.tsx"), join("lib", "payment-redirect.ts")].sort(),
    );
    // While active, the island passes the URL the store hands it unchanged (from the API's answer or the order view).
    const island = sources.find((file) => file.path === join("components", "order-payment.tsx"));
    expect(code(island?.text ?? "")).toMatch(
      /navigate: \(url\) => active && goToProvider\(window, url\)/,
    );
    expect(code(island?.text ?? "")).not.toMatch(
      /location\.(search|hash)|URLSearchParams|useSearchParams/,
    );
  });

  it("reads the query only in the return and handoff pages, only through paymentIdFromSearch (an attempt id, nothing else)", () => {
    const readers = sources.filter((file) =>
      /location\.search|useSearchParams|URLSearchParams|searchParams/.test(code(file.text)),
    );
    const names = readers.map((file) => file.path);
    expect(names).toContain(join("components", "payment-return-page.tsx"));
    expect(names).toContain(join("components", "payment-handoff-page.tsx"));
    for (const pagePath of [
      join("components", "payment-return-page.tsx"),
      join("components", "payment-handoff-page.tsx"),
    ]) {
      const page = sources.find((file) => file.path === pagePath);
      expect(code(page?.text ?? ""), pagePath).toMatch(
        /paymentIdFromSearch\(window\.location\.search\)/,
      );
      expect(code(page?.text ?? "").match(/location\.search/g), pagePath).toHaveLength(1);
      expect(code(page?.text ?? ""), pagePath).not.toMatch(
        /useSearchParams|URLSearchParams|searchParams/,
      );
    }
    // The id parser takes the `payment` member and nothing else.
    const parser = sources.find((file) => file.path === join("lib", "payment-return.ts"));
    expect(code(parser?.text ?? "").match(/getAll\(/g)).toEqual(["getAll("]);
    expect(code(parser?.text ?? "")).toMatch(/getAll\("payment"\)/);
    // No payment module other than the id parser and those two pages touches the query.
    for (const file of paymentFiles) {
      if (file.path === join("lib", "payment-return.ts")) continue;
      if (file.path === join("components", "payment-return-page.tsx")) continue;
      if (file.path === join("components", "payment-handoff-page.tsx")) continue;
      expect(code(file.text), file.path).not.toMatch(
        /location\.search|useSearchParams|URLSearchParams|searchParams/,
      );
    }
    // The server shells of the return and handoff routes read nothing of the request.
    for (const segment of ["return", "handoff"]) {
      const route = sources.find((file) =>
        file.path.includes(join("payment", segment, "page.tsx")),
      );
      expect(route, segment).toBeDefined();
      expect(code(route?.text ?? ""), segment).not.toMatch(/searchParams|headers\(|cookies\(/);
    }
  });

  // Search plan step 10a: the header box, the results page and the filter form.
  const searchFiles = sources.filter(
    (file) =>
      /(^|\/)(search[-][\w.-]+|suggest-source|forwarded-address)\.tsx?$/.test(file.path) ||
      file.path === join("app", "[locale]", "(catalog)", "search", "page.tsx"),
  );

  it("finds the search sources it guards", () => {
    expect(searchFiles.map((file) => file.path).sort()).toEqual(
      [
        join("app", "[locale]", "(catalog)", "search", "page.tsx"),
        join("components", "search-box.tsx"),
        join("components", "search-filters.tsx"),
        join("components", "search-island.tsx"),
        join("components", "search-results.tsx"),
        join("lib", "forwarded-address.ts"),
        join("lib", "search-data.server.ts"),
        join("lib", "search-data.ts"),
        join("lib", "search-facets.ts"),
        join("lib", "search-ids.ts"),
        join("lib", "search-money.ts"),
        join("lib", "search-query.ts"),
        join("lib", "suggest-source.ts"),
      ].sort(),
    );
  });

  it("reaches the search API through the typed client only: no fetch call, no other transport, no absolute URL", () => {
    for (const file of searchFiles) {
      expect(code(file.text), file.path).not.toMatch(
        /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|https?:\/\//,
      );
    }
    // The browser asks for suggestions through the page's one store client; the server read builds its own client.
    const callers = (name: string) =>
      sources
        .filter((file) => new RegExp(`\\.${name}\\(`).test(code(file.text)))
        .map((file) => file.path);
    expect(callers("suggestProducts")).toEqual([join("lib", "suggest-source.ts")]);
    expect(callers("searchProducts")).toEqual([join("lib", "search-data.ts")]);
  });

  it("renders the shopper's words as text only, and keeps browser storage and the document title out of the search code", () => {
    for (const file of searchFiles) {
      const text = code(file.text);
      expect(text, file.path).not.toMatch(
        /dangerouslySetInnerHTML|\.innerHTML|insertAdjacentHTML|document\.write/,
      );
      expect(text, file.path).not.toMatch(
        /\b(localStorage|sessionStorage|indexedDB)\b|document\.cookie|document\.title/,
      );
    }
  });

  it("never logs the words, a facet or an address from the search code", () => {
    for (const file of searchFiles) {
      for (const call of code(file.text).matchAll(/console\.\w+\([^;]*\)/gs)) {
        expect(call[0], `${file.path} logs ${call[0]}`).not.toMatch(
          /\bquery\b|\bq\b|\bfacets?\b|\bhref\b|\burl\b/i,
        );
      }
    }
  });

  it("keeps zod and the domain core out of the search code (they must not reach the browser bundle)", () => {
    for (const file of searchFiles) {
      expect(file.text, file.path).not.toMatch(/from ["'](?:zod|@fluxkit\/core)["']/);
    }
  });

  it("never has a card data field anywhere: the shop never renders a card form (PCI redirect only)", () => {
    const card =
      /cc-(?:number|exp|csc|name)|card-?number|card_number|cardholder|\bcvv\b|\bcvc\b|\bcsc\b|\bpan\b|expir(?:y|ation)Date|security-?code/i;
    for (const file of sources) {
      expect(code(file.text), `${file.path} names a card data field`).not.toMatch(card);
    }
  });

  it("hardcodes no payment provider, host or page: the provider URL is the API's answer", () => {
    const provider = /monobank|liqpay|wayforpay|fondy|stripe|paypal|portmone|pay\.fake/i;
    for (const file of sources) {
      // ADR 0059: the handoff bridge allow-lists www.liqpay.ua only (host, never a full checkout URL).
      if (file.path === join("lib", "payment-handoff.ts")) {
        expect(code(file.text)).toMatch(/www\.liqpay\.ua/);
        expect(code(file.text)).not.toMatch(
          /monobank|wayforpay|fondy|stripe|paypal|portmone|pay\.fake/i,
        );
        expect(code(file.text)).not.toMatch(/https?:\/\/www\.liqpay\.ua/i);
        continue;
      }
      // PR1: this one bounded historical name mapping has no transport, URL or provider behavior.
      if (file.path === join("lib", "payment-method-name.ts")) {
        expect(code(file.text)).toContain('["monobank", "liqpay", "wayforpay", "cod", "fake"]');
        expect(code(file.text)).toContain('"payment.method.unknown"');
        expect(code(file.text)).not.toMatch(/https?:|fetch|client\.|import|new /);
        continue;
      }
      expect(code(file.text), `${file.path} names a payment provider`).not.toMatch(provider);
    }
  });

  it("keeps zod and the domain core out of the payment code (they must not reach the browser bundle)", () => {
    for (const file of paymentFiles) {
      expect(file.text, file.path).not.toMatch(
        /from ["'](?:zod|@fluxkit\/core|@fluxkit\/config)["']/,
      );
    }
  });

  it("never logs a payment id, token, link or answer from the payment code", () => {
    for (const file of paymentFiles) {
      expect(code(file.text), file.path).not.toMatch(/\bconsole\./);
    }
  });
});
