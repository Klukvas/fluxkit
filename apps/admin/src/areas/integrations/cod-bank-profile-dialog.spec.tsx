import type { AdminCodBankProfile } from "@fluxkit/api-client";
import { createTranslator } from "@fluxkit/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { WriteOutcome } from "../../lib/run-write";
import { messagesForArea } from "../../test-helpers";
import {
  BLANK_PROFILE,
  profileValues,
  profileWriteResult,
  requiredProfileFields,
  type ProfileStage,
} from "./cod-bank-profile-state";
import { CodBankProfileView } from "./cod-bank-profile-view";
import { MESSAGE_FILES } from "./index";

const profile: AdminCodBankProfile = {
  id: "00000000-0000-4000-8000-000000000001",
  createdAt: "2026-12-02T00:00:00Z",
  version: 3,
  contractNumber: "Synthetic COD agreement",
  merchantTaxId: "0000000137",
  iban: "UA890000000000000000000000000",
  currency: "UAH",
};

type Reply = Extract<WriteOutcome<never>, { kind: "problem" }>;

function problem(status: number, rule?: string, retryAfter: string | null = null): Reply {
  return {
    kind: "problem",
    status,
    retryAfter,
    problem: {
      type: "about:blank",
      status,
      code: "rule_violation",
      ...(rule === undefined ? {} : { rule }),
      detail: "Synthetic unsafe server detail",
      title: "Test",
    },
  };
}

describe("COD payout profile writes", () => {
  it.each([
    [problem(409, "cod_bank_profile_version_stale"), { kind: "loading", notice: "stale" }],
    [problem(409, "cod_bank_profile_version_exhausted"), { kind: "exhausted" }],
    [problem(401), { kind: "denied" }],
    [problem(403), { kind: "denied" }],
    [
      problem(403, "current_password_incorrect"),
      { kind: "ready", version: 2, feedback: { kind: "password" } },
    ],
    [
      problem(429, undefined, "90"),
      { kind: "ready", version: 2, feedback: { kind: "rateLimited", minutes: 2 } },
    ],
    [
      problem(503, "step_up_unavailable", "60"),
      { kind: "ready", version: 2, feedback: { kind: "stepUp", minutes: 1 } },
    ],
    [problem(503), { kind: "unknownOutcome" }],
    [problem(500), { kind: "unknownOutcome" }],
  ])("maps HTTP $status without retaining raw response data", (reply, result) => {
    expect(profileWriteResult(reply, 2)).toEqual(result);
  });

  it("allows only known field paths in validation feedback", () => {
    const reply = problem(400);
    expect(
      profileWriteResult(
        {
          ...reply,
          problem: {
            ...reply.problem,
            code: "validation_failed",
            errors: [
              { path: "iban", code: "invalid", message: profile.iban },
              { path: profile.merchantTaxId, code: "invalid", message: "Synthetic" },
            ],
          },
        },
        2,
      ),
    ).toEqual({ kind: "ready", version: 2, feedback: { kind: "invalid", fields: ["iban"] } });
  });

  it("keeps a successful version, not its response values, and does not assume a lost save failed", () => {
    expect(profileWriteResult({ kind: "ok", status: 200, data: { profile } }, 2)).toEqual({
      kind: "saved",
      version: 3,
    });
    expect(profileWriteResult({ kind: "unknown", failure: { kind: "network" } }, 2)).toEqual({
      kind: "unknownOutcome",
    });
  });
});

describe("COD payout account dialog", () => {
  const noop = () => undefined;
  async function render(stage: ProfileStage, locale: "en" | "uk" = "en") {
    const t = createTranslator(await messagesForArea(locale, MESSAGE_FILES), locale);
    const values =
      stage.kind === "ready" && stage.version > 0 ? profileValues(profile) : BLANK_PROFILE;
    return {
      t,
      html: renderToStaticMarkup(
        <CodBankProfileView
          t={t}
          stage={stage}
          values={values}
          onChange={noop}
          onClose={noop}
          onReload={noop}
          onSubmit={noop}
        />,
      ),
    };
  }

  it.each(["en", "uk"] as const)(
    "shows fixed UAH, a version, and text inputs without losing leading zeros (%s)",
    async (locale) => {
      const { html, t } = await render({ kind: "ready", version: 3 }, locale);
      expect(html).toContain(t("intg.codProfile.stubOnly"));
      expect(html).toContain(t("intg.codProfile.currency", { currency: "UAH" }));
      expect(html).toContain(t("intg.codProfile.version", { version: 3 }));
      expect(html).toContain('type="text"');
      expect(html).toContain(`value="${profile.merchantTaxId}"`);
      expect(html).toContain('type="password"');
      expect(requiredProfileFields(profileValues(profile))).toEqual(["currentPassword"]);
      expect(html).not.toContain(">intg.");
    },
  );

  it("has an empty first version and disables the save while a write is in flight", async () => {
    const empty = await render({ kind: "ready", version: 0 });
    expect(empty.html).toContain(empty.t("intg.codProfile.empty"));
    const busy = await render({ kind: "saving" });
    expect(busy.html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
    expect(busy.html).not.toContain(profile.iban);
  });

  it("offers a read, not a save, when the outcome is unknown or the read failed", async () => {
    for (const kind of ["unknownOutcome", "readFailed"] as const) {
      const { html, t } = await render({ kind });
      expect(html).toContain(t("intg.codProfile.reload"));
      expect(html).not.toContain('type="submit"');
    }
  });

  it("does not allow a new submit until the stale reread completes", async () => {
    const loading = await render({ kind: "loading", notice: "stale" });
    expect(loading.html).toContain(loading.t("intg.codProfile.stale"));
    expect(loading.html).not.toContain('type="submit"');
    const read = await render({ kind: "ready", version: 3, notice: "stale" });
    expect(read.html).toContain(read.t("intg.codProfile.staleRead"));
    expect(read.html).toContain('type="submit"');
    expect(requiredProfileFields(profileValues(profile))).toContain("currentPassword");
  });

  it.each(["exhausted", "denied", "saved"] as const)(
    "does not retain an editable form after %s",
    async (kind) => {
      const { html } = await render(kind === "saved" ? { kind, version: 3 } : { kind });
      expect(html).not.toContain("<input");
      expect(html).not.toContain('type="submit"');
    },
  );
});
