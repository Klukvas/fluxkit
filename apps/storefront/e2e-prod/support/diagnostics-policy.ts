import { stripVTControlCharacters } from "node:util";
import type { TestError } from "@playwright/test/reporter";
import { requestSummary } from "./runtime.ts";

const staticDiagnosticMessages = new Set([
  "Expected automatic provider navigation blocked before transport.",
  "Expected unsigned webhook authentication refusal.",
  "Expected unpublished draft not found.",
  "Payment requires one captured Monobank guest order and a fresh durable intent; never replay.",
  "Payment request boundary refused.",
  "Draft public visibility response differed from expected status.",
  "Account maintenance body contains unapproved fields.",
  "Account maintenance requires one registered synthetic account.",
  "Admin browser guard or passive page checks failed; details withheld.",
  "Admin context cannot adopt a different run.",
  "Admin draft action refuses an existing or published product.",
  "Admin feature read refused.",
  "Admin operation unconfirmed.",
  "Admin order association is absent or ambiguous.",
  "Admin order binding requires current ledger ownership.",
  "Admin owned order detail differs from its unique binding.",
  "Admin passive request failed; details withheld.",
  "Admin rate limited; stop this run before further traffic.",
  "Admin read refused: another order's detail.",
  "Admin read refused: customer search requires the owned QA email.",
  "Admin read refused: duplicate query parameters.",
  "Admin read refused: role permission.",
  "Admin read refused: route is outside the passive allowlist.",
  "Admin read refused: unknown query parameter.",
  "Admin redirects refused.",
  "Admin session response is invalid; details withheld.",
  "Admin write refused: CSRF or role boundary.",
  "Admin write refused: request differs from the owned operation.",
  "Admin write refused: session lacks permission.",
  "Admin write requires durable journal.",
  "An admin action is already armed.",
  "Browser write omitted the storefront CSRF header.",
  "Cannot inspect the test's guest cart for cleanup.",
  "Checkout payment method differs from the specialized project; no order sent.",
  "Checkout requires an active durable capture.",
  "Cleanup cancellation requires this run's confirmed full TEST refund and no shipment.",
  "Contact is not synthetic.",
  "Customer cancellation requires a captured run order.",
  "Customer detail documents excluded.",
  "Draft action requires this run's confirmed creation.",
  "Draft creation returned unexpected ownership facts.",
  "Erasure requires the captured synthetic account credential.",
  "Expected guest payment access.",
  "Guest order access must use a captured run order.",
  "Guest reset requests accept only the tracked QA email and locale.",
  "Guest-only aliases cannot register or log in.",
  "Invalid admin order association.",
  "Invalid admin order list.",
  "Invalid checkout observation window.",
  "Invalid default address choice.",
  "Invalid financial facts; contents withheld.",
  "Invalid owned payment list.",
  "Invalid payment list.",
  "Invalid payment reconciliation.",
  "Malformed payment answer; retain private ledger and never replay.",
  "Missing owned refund reconciliation.",
  "Missing synthetic saved address.",
  "Missing tracked account.",
  "No armed admin action.",
  "Only an unpaid owned COD order without a waybill can be cancelled.",
  "Only one checkout capture may run at a time.",
  "Only synthetic courier addresses may be saved.",
  "Only the captured Monobank choice without a client amount is authorized.",
  "Only the exact own-attempt return document is authorized.",
  "Order address must use the approved synthetic QA placeholder.",
  "Owned order changed before admin action.",
  "Paid attempt did not confirm the paid order.",
  "Password change requires a durable approved transition.",
  "Password transition is unconfirmed; retain private ledger and do not replay.",
  "Payment access requires the captured run guest order.",
  "Payment capability requires a fresh batch.",
  "Payment foreign origin blocked.",
  "Payment method refused.",
  "Payment navigation is not the captured main-frame destination.",
  "Payment navigation method or two-navigation budget refused.",
  "Payment outcome has not been captured; never replay creation.",
  "Payment provider navigation refused.",
  "Payment redirect refused before follow.",
  "Payment request boundary refused.",
  "Payment request failed; retain private ledger and never replay.",
  "Payment request is outside the placing page.",
  "Payment scenario requires guest access.",
  "Payment status requires the exact run-owned attempt and a bounded read budget.",
  "Payment writes require the exact operator-attested TEST deployment.",
  "Placement must not create an untracked saved address.",
  "Profile changes must retain synthetic QA contact.",
  "Profile method refused.",
  "Protected image source.",
  "Provider cannot invoke storefront authority.",
  "Provider entry must be the exact captured invoice navigation.",
  "Provider popup, frame or worker blocked.",
  "Provider redirect blocked; no body replay or unguarded follow.",
  "Provider request refused.",
  "Refund exceeds the current refundable amount.",
  "Refund receipt changed.",
  "Refund requires the current owned succeeded payment.",
  "Refund requires this run's confirmed human TEST payment.",
  "Refund response differs from the armed operation.",
  "Saved address method refused.",
  "Saved address must use tagged QA Smoke placeholder data.",
  "Saved address write requires a captured account-owned id.",
  "Second checkout blocked within the active capture; never replay placement.",
  "Smoke browser write outside approved scope.",
  "Smoke checkout requires synthetic contact and a known unpaid placement method.",
  "Smoke contact write refused: only QA / Smoke and the synthetic phone are allowed.",
  "Smoke credential write refused: password is not the tracked run credential.",
  "Smoke registration may be attempted only once per identity.",
  "Smoke write refused: email is not a tracked run alias.",
  "Unowned detail document.",
  "Unowned order refused before lookup.",
  "Unsettled or partial refund refuses paid-order cleanup.",
  "Unsigned webhook budget refused.",
  "Unsigned webhook did not return the documented empty 401.",
  "Use the authorized synthetic contact template.",
  "Use the dedicated e2e-prod/playwright.config.ts.",
  "Use the production config.",
]);

export const approvedReasons = new Set([
  "No offered manual COD shipping method satisfies the suite preconditions; no order was placed.",
  "Selected manual shipping method does not offer COD; no order was placed.",
  "Admin role lacks shipping.manage required to observe manual COD configuration.",
  "Optional admin area is not enabled for this role.",
  "Admin paid-order observation unavailable; paid order retained in the private ledger.",
  "Provider page offered no return to the shop; the suite opened the return page itself.",
  "Admin state absent: run the manual headed admin login helper.",
  "Admin session expired (401): repeat manual headed sign-in.",
  "Admin role lacks this area permission.",
  "Admin home automatically fetches an unscoped customer row; passive scope forbids this.",
  "No existing manual shipping method offers COD; configure an eligible fixture separately.",
  "Refund requires explicit current-run ledger, order and minor-unit amount.",
  "Refund requires the manager role.",
  "An existing product type is required for an owned draft.",
  "Bounded discovery found no physical low_stock variant whose own six-unit guest cart exposes a positive maxQuantity below six; no inventory/order is changed.",
  "No unavailable sellable SKU found in the live public catalog's bounded discovery; no inventory is changed for this check.",
  "No option facet available in the live catalog; no product type is changed.",
  "Nova Post pickup is not offered for this nonempty cart; real directory lookup is unavailable.",
  "The shop has email delivery disabled; reset requests are unavailable.",
  "No operator-attested unpublished product slug supplied; public discovery cannot distinguish unpublished from missing.",
  "No split-listing group in the bounded first public result page; no fixture is created.",
  "Saved-address checkout prefill needs an offered available UA courier; address-book lifecycle remains covered.",
  "The successful Nova Post city directory has no unique unambiguous Kyiv city; no carrier data is changed.",
  "The successful Nova Post pickup-point directory is empty for the selected Kyiv city; no carrier data or waybill is created.",
]);

/** Classify an error using fixed vocabulary only. Arbitrary messages, values and stacks stay private. */
export function safeFailureSummary(error: TestError): string {
  const diagnostic =
    stripVTControlCharacters(error.message ?? error.value ?? "").split(
      /(?:Call log:|# Page snapshot|# Test source|\n\s*at )/,
    )[0] ?? "";
  const firstLine = diagnostic.split("\n").find((line) => line.trim() !== "") ?? "";
  const matcher = /^(?:Error: )?expect\([^\n]*\)\.(?:not\.)?(to[A-Za-z]+)\(/m.exec(diagnostic)?.[1];
  const knownMatchers = new Set([
    "toBe",
    "toEqual",
    "toMatchObject",
    "toHaveLength",
    "toBeLessThan",
    "toBeLessThanOrEqual",
    "toBeGreaterThan",
    "toBeGreaterThanOrEqual",
    "toContain",
    "toMatch",
    "toHaveURL",
    "toHaveTitle",
    "toBeVisible",
    "toBeHidden",
    "toBeFocused",
    "toBeEnabled",
    "toBeDisabled",
    "toBeChecked",
    "toHaveCount",
    "toHaveText",
    "toContainText",
    "toHaveValue",
    "toHaveAttribute",
    "toHaveAccessibleName",
    "toBeInViewport",
    "toBeNull",
    "toBeDefined",
  ]);
  if (matcher && knownMatchers.has(matcher)) {
    const missing = diagnostic.includes("Error: element(s) not found") ? "; element not found" : "";
    const counts =
      matcher === "toHaveCount" || matcher === "toBe"
        ? /\nExpected: (\d{1,2})\nReceived:\s+(\d{1,2})(?:\n|$)/.exec(diagnostic)
        : null;
    const comparison =
      matcher === "toBeLessThan"
        ? /\nExpected: < (0(?:\.\d+)?|1)\nReceived:\s+(0(?:\.\d+)?|1)(?:\n|$)/.exec(diagnostic)
        : null;
    const attribution =
      comparison && /^Error: 0(?:\.\d+)? (?:FOOTER fk-site-footer|MAIN|HEADER)/m.test(diagnostic)
        ? "; layout-shift attribution=" +
          (diagnostic.includes("FOOTER fk-site-footer")
            ? "FOOTER"
            : diagnostic.includes("MAIN")
              ? "MAIN"
              : "HEADER")
        : "";
    return `assertion ${matcher} failed${missing}${counts ? `; expected=${counts[1]} received=${counts[2]}` : ""}${comparison ? `; limit<${comparison[1]} received=${comparison[2]}` : ""}${attribution}`;
  }
  const timedOut =
    /^(?:TimeoutError: |Error: )?(?:page|locator)\.(\w+): Timeout \d+ms exceeded/.exec(firstLine);
  const knownActions = new Set([
    "click",
    "dblclick",
    "tap",
    "fill",
    "focus",
    "evaluate",
    "press",
    "waitForResponse",
    "waitForEvent",
    "goto",
  ]);
  if (timedOut?.[1] && knownActions.has(timedOut[1])) return `timeout ${timedOut[1]}`;
  const guard =
    /Smoke network guard failed: (\d+) forbidden requests blocked; (\d+) guarded requests failed\./.exec(
      firstLine,
    );
  if (guard) {
    const routes = [
      ...diagnostic.matchAll(
        /^(?:Redirect blocked before browser follow|Browser request blocked|Browser request failed): (GET|HEAD|OPTIONS|POST|PATCH|DELETE|PUT) \S+ (\/\S*)$/gm,
      ),
    ].map((match) => {
      // Re-sanitize the path independently, omit the origin and every query/hash/body.
      const sanitized = requestSummary(
        match[1] ?? "OTHER",
        "https://smoke.invalid",
        match[2] ?? "/",
      );
      const [method, , path] = sanitized.split(" ");
      return `${method ?? "OTHER"} ${path ?? "/[redacted]"}`;
    });
    const imageTimeout = diagnostic
      .split("\n")
      .includes("Image transport timed out; no retry was attempted.");
    const transportClasses = [
      ...new Set(
        [
          ...diagnostic.matchAll(
            /^Transport failure class: (ECONNRESET|EPIPE|SOCKET_HANG_UP|ECONNREFUSED|TIMEOUT|RESPONSE_BODY|OTHER)\.$/gm,
          ),
        ].map((match) => match[1]),
      ),
    ];
    return `network guard: ${guard[1]} blocked, ${guard[2]} failed${routes.length ? `; ${routes.join("; ")}` : ""}${transportClasses.length ? `; transport=${transportClasses.join(",")}` : ""}${imageTimeout ? "; image transport timed out; no retry was attempted" : ""}`;
  }
  if (
    /response\.(?:text|body): Protocol error \(Network\.getResponseBody\): No resource with given identifier found/.test(
      diagnostic,
    )
  )
    return "browser response body unavailable after navigation";
  const staticHarnessErrors = new Set([
    "No armed admin action.",
    "Unowned detail document.",
    "Customer detail documents excluded.",
    "Admin redirects refused.",
    "Admin operation unconfirmed.",
    "Admin rate limited; stop this run before further traffic.",
    "Admin passive request failed; details withheld.",
    "Admin browser guard or passive page checks failed; details withheld.",
    "Touch input was not configured for this context.",
    "Browser transport failed; details withheld.",
    "Sensitive production scenario failed; details withheld.",
    "Password transition is unconfirmed; retain private ledger and do not replay.",
    "Checkout response was not captured. Keep private ledger; never replay uncertain placement.",
    "Set PROD_SMOKE_BASE_URL and PROD_SMOKE_EMAIL_TEMPLATE (containing {tag}).",
    "PROD_SMOKE_BASE_URL must be an HTTPS origin.",
    "PROD_SMOKE_EMAIL_TEMPLATE must be an email alias containing {tag}.",
    "Directory combobox has no controlled listbox.",
    "Directory result is not highlighted.",
    "Highlighted directory option has no text.",
    "Keyboard could not reach control within 100 Tab stops.",
    "Keyboard could not select available radio choice.",
    "No payment discovery response.",
    "Missing offered payment methods.",
    "Checkout requires an active durable capture.",
    "Browser write omitted the storefront CSRF header.",
    "Smoke browser write outside approved scope.",
  ]);
  if (/^Testing stopped early after \d{1,4} maximum allowed failures\.$/.test(firstLine))
    return "runner stopped after maximum allowed failures";
  const harnessMessage = firstLine.replace(/^Error: /, "");
  if (staticHarnessErrors.has(harnessMessage) || staticDiagnosticMessages.has(harnessMessage))
    return harnessMessage;
  return "unclassified failure; inspect private artifacts";
}
