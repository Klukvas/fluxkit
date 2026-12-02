import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n/i18n-context";
import { adminClient } from "../../lib/api";
import { runWrite } from "../../lib/run-write";
import { createSingleFlight } from "../../lib/single-flight";
import { CodBankProfileView } from "./cod-bank-profile-view";
import {
  BLANK_PROFILE,
  profileValues,
  profileWriteResult,
  requiredProfileFields,
  type ProfileReadNotice,
  type ProfileStage,
} from "./cod-bank-profile-state";
import { useSecretValues } from "./use-secret-values";

/** Only this mounted dialog holds the read data. Every submit consumes that draft, even if refused. */
export function CodBankProfileDialog({
  id,
  holder,
  onClose,
}: {
  id: string;
  holder: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const active = useRef<AbortController | null>(null);
  const close = useCallback(() => {
    active.current?.abort();
    onClose();
  }, [onClose]);
  const { values, set, wipe, take } = useSecretValues(BLANK_PROFILE, holder, close);
  const [stage, setStage] = useState<ProfileStage>({ kind: "loading" });
  const [read, setRead] = useState<{ notice?: ProfileReadNotice }>({});
  const [flight] = useState(createSingleFlight);

  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    void runWrite(() => adminClient.getCodBankProfile(id, { signal })).then((result) => {
      if (signal.aborted || result.kind === "aborted") return;
      if (result.kind === "ok") {
        set(profileValues(result.data.profile));
        setStage({ kind: "ready", version: result.data.profile?.version ?? 0, ...read });
      } else if (result.kind === "problem" && (result.status === 401 || result.status === 403)) {
        setStage({ kind: "denied" });
      } else {
        setStage({ kind: "readFailed", ...read });
      }
    });
    return () => controller.abort();
  }, [id, read, set]);

  function reload(notice?: ProfileReadNotice) {
    wipe();
    setStage({ kind: "loading", notice });
    setRead({ notice });
  }

  async function submit() {
    const signal = active.current?.signal;
    if (stage.kind !== "ready" || flight.pending() || signal === undefined || signal.aborted)
      return;
    const fields = requiredProfileFields(values);
    if (fields.length !== 0) {
      setStage({ ...stage, feedback: { kind: "invalid", fields } });
      return;
    }
    const { version } = stage;
    const draft = take();
    const running = flight.run(() =>
      runWrite(() =>
        adminClient.putCodBankProfile(
          id,
          { ...draft, currency: "UAH", expectedVersion: version },
          {
            signal,
          },
        ),
      ),
    );
    if (running === null) return;
    setStage({ kind: "saving" });
    const result = await running;
    if (signal.aborted || result.kind === "aborted") return;
    const next = profileWriteResult(result, version);
    if (next.kind === "loading") reload(next.notice);
    else setStage(next);
  }

  return (
    <CodBankProfileView
      t={t}
      stage={stage}
      values={values}
      onChange={(field, value) => set({ ...values, [field]: value })}
      onClose={() => {
        if (flight.pending()) return;
        wipe();
        close();
      }}
      onReload={() => {
        if (stage.kind === "unknownOutcome") reload("unknownOutcome");
        if (stage.kind === "readFailed") reload(stage.notice);
      }}
      onSubmit={() => void submit()}
    />
  );
}
