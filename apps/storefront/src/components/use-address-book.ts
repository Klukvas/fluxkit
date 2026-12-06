"use client";

import type { SavedAddressBook, StoreResult } from "@fluxkit/api-client";
import { useCallback, useEffect, useRef, useState } from "react";
import { failureFromResult, failureFromThrown, type Failure } from "../lib/failure";
import { useI18n } from "./i18n-provider";
import { useAccount, useStoreClient } from "./session-provider";

export function useAddressBook() {
  const client = useStoreClient();
  const { store } = useAccount();
  const { locale } = useI18n();
  const [book, setBook] = useState<SavedAddressBook | null>(null);
  const [loadError, setLoadError] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);
  const operation = useRef<AbortController | null>(null);
  const read = useCallback(
    async (signal: AbortSignal) => {
      setLoadError(null);
      try {
        const result = await client.listSavedAddresses({
          locale,
          signal,
          fetchOptions: { cache: "no-store" },
        });
        if (signal.aborted) return;
        if (result.ok) {
          setBook(result.data);
        } else {
          if (result.status === 401) store.sessionEnded();
          setBook(null);
          setLoadError(failureFromResult(result));
        }
      } catch (error) {
        if (signal.aborted) return;
        setBook(null);
        setLoadError(failureFromThrown(error));
      }
    },
    [client, locale, store],
  );

  useEffect(() => {
    const controller = new AbortController();
    operation.current = controller;
    void read(controller.signal).finally(() => {
      if (operation.current === controller) operation.current = null;
    });
    return () => {
      operation.current?.abort();
      operation.current = null;
    };
  }, [read]);

  async function run<T>(
    send: (signal: AbortSignal) => Promise<StoreResult<T>>,
  ): Promise<Failure | null | undefined> {
    if (operation.current !== null) return undefined;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    try {
      const result = await send(controller.signal);
      if (controller.signal.aborted) return undefined;
      if (!result.ok && result.status === 401) store.sessionEnded();
      if (result.ok || result.status === 404) await read(controller.signal);
      return result.ok ? null : failureFromResult(result);
    } catch (error) {
      return controller.signal.aborted ? undefined : failureFromThrown(error);
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setBusy(false);
      }
    }
  }

  return {
    book,
    loadError,
    busy,
    retry() {
      if (operation.current !== null) return;
      const controller = new AbortController();
      operation.current = controller;
      void read(controller.signal).finally(() => {
        if (operation.current === controller) operation.current = null;
      });
    },
    add: (body: Parameters<typeof client.createSavedAddress>[0]) =>
      run((signal) => client.createSavedAddress(body, { signal })),
    edit: (id: string, body: Parameters<typeof client.patchSavedAddress>[1]) =>
      run((signal) => client.patchSavedAddress(id, body, { signal })),
    remove: (id: string) => run((signal) => client.deleteSavedAddress(id, { signal })),
  };
}
