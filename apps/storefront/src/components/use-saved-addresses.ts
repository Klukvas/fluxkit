"use client";

import type { SavedAddress, SavedAddressBook, StoreClient } from "@fluxkit/api-client";
import type { Locale, Translator } from "@fluxkit/ui";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { checkoutConfig } from "../config/checkout";
import type { AccountStore } from "../lib/account-store";
import { COUNTRY_FIELD, type CheckoutValues } from "../lib/checkout-form";
import { initialSaveAddressValue, SAVE_ADDRESS_FIELD } from "../lib/checkout-save-address";
import { failureFromThrown } from "../lib/failure";
import { countryToChoose, isOrderable, type ShippingState } from "../lib/shipping-model";
import {
  applySavedAddress,
  deliveryUntouched,
  entryFitsMethod,
  isCurrentAddressRead,
  isAddressBookFull,
  isDeliveryField,
  PICKUP_FIELDS,
  preferredAddress,
  type AddressReadStamp,
  type SavedAddressMethod,
} from "../lib/saved-addresses";

type AddressRead = { stamp: AddressReadStamp; book: SavedAddressBook };

function accountIdOf(store: AccountStore): string | null {
  const { session } = store.getState();
  return session.status === "signedIn" ? session.customer.id : null;
}

function blankDelivery(values: CheckoutValues, kind?: SavedAddress["kind"]): CheckoutValues {
  return Object.fromEntries(
    Object.entries(values).map(([path, value]) => {
      const delivery =
        kind === "pickup_point"
          ? PICKUP_FIELDS.some((field) => field === path)
          : kind === "address"
            ? path.startsWith("shippingAddress.")
            : isDeliveryField(path);
      return [
        path,
        delivery ? (path === COUNTRY_FIELD ? checkoutConfig.defaultCountry : "") : value,
      ];
    }),
  );
}

export function useSavedAddresses({
  client,
  account,
  accountId,
  locale,
  t,
  values,
  setValues,
  draftRestored,
  restoredValues,
  wantsDelivery,
  shipping,
  methodCode,
}: {
  client: StoreClient;
  account: AccountStore;
  accountId: string | null;
  locale: Locale;
  t: Translator;
  values: CheckoutValues;
  setValues: Dispatch<SetStateAction<CheckoutValues>>;
  draftRestored: boolean;
  restoredValues: Readonly<CheckoutValues> | null;
  wantsDelivery: boolean;
  shipping: ShippingState;
  methodCode: string;
}) {
  const options = shipping.answer?.options;
  const chosen = options?.find((option) => option.methodCode === methodCode);
  const addressOnly = options?.length === 0;
  const method: SavedAddressMethod | null =
    !wantsDelivery || shipping.failure !== null
      ? null
      : isOrderable(chosen)
        ? chosen
        : addressOnly
          ? { kind: "address", countryCodes: checkoutConfig.allowedShippingCountries }
          : null;
  const methodKey = !wantsDelivery
    ? null
    : chosen === undefined
      ? addressOnly
        ? "address-only"
        : null
      : JSON.stringify([chosen.methodCode, chosen.kind, chosen.providerCode]);
  const presetCountry =
    countryToChoose(options ?? [], checkoutConfig.defaultCountry, checkoutConfig.defaultCountry) ??
    checkoutConfig.defaultCountry;
  const [read, setRead] = useState<AddressRead | null>(null);
  const [selection, setSelection] = useState<SavedAddress | null>(null);
  const [pickerReset, setPickerReset] = useState(0);
  const revision = useRef(0);
  const prefillTried = useRef(false);
  const previousMethod = useRef<string | null>(null);
  const draftWritesAllowed = useRef(true);
  const canWriteDraft = useCallback(() => draftWritesAllowed.current, []);

  // The initial automatic choice is not a switch. Later changes, including a different carrier for the
  // same method code, invalidate a pending read even if the shopper did not click a method radio.
  useEffect(() => {
    if (methodKey === null) return;
    if (previousMethod.current !== null && previousMethod.current !== methodKey) {
      revision.current++;
      setSelection(null);
      if (accountId !== null) setValues((current) => blankDelivery(current, "pickup_point"));
    }
    previousMethod.current = methodKey;
  }, [accountId, methodKey, setValues]);

  useEffect(() => {
    if (accountId === null) return;
    const controller = new AbortController();
    const stamp = { accountId, revision: revision.current };
    const stop = account.subscribe(() => {
      if (accountIdOf(account) === accountId || controller.signal.aborted) return;
      controller.abort();
      revision.current++;
      draftWritesAllowed.current = false;
      setRead(null);
      setSelection(null);
      setPickerReset((current) => current + 1);
      setValues((current) => ({
        ...blankDelivery(current),
        [SAVE_ADDRESS_FIELD]: initialSaveAddressValue(),
      }));
    });
    void client
      .listSavedAddresses({
        locale,
        fetchOptions: { cache: "no-store" },
        signal: controller.signal,
      })
      .then(
        (result) => {
          if (controller.signal.aborted || accountIdOf(account) !== accountId) return;
          if (!result.ok && result.status === 401) account.sessionEnded();
          if (result.ok && isCurrentAddressRead(stamp, { accountId, revision: revision.current })) {
            setRead({ stamp, book: result.data });
          }
        },
        (error: unknown) => {
          // A book outage is optional at checkout. Keep unexpected programming failures loud.
          if (!controller.signal.aborted) failureFromThrown(error);
        },
      );
    return () => {
      stop();
      controller.abort();
    };
  }, [account, accountId, client, locale, setValues]);

  const book = accountId !== null && read?.stamp.accountId === accountId ? read.book : null;
  const entries =
    book === null || method === null
      ? []
      : book.items.filter((entry) => entryFitsMethod(entry, method));
  useEffect(() => {
    if (!draftRestored || read === null || book === null || method === null || prefillTried.current)
      return;
    prefillTried.current = true;
    if (
      revision.current !== 0 ||
      !isCurrentAddressRead(read.stamp, {
        accountId: accountIdOf(account),
        revision: revision.current,
      }) ||
      !deliveryUntouched(values, restoredValues, checkoutConfig.defaultCountry, presetCountry)
    )
      return;
    const entry = preferredAddress(book.items.filter((item) => entryFitsMethod(item, method)));
    if (entry === undefined) return;
    setSelection(entry);
    setValues((current) => applySavedAddress(current, entry, checkoutConfig, t));
  }, [
    account,
    book,
    draftRestored,
    method,
    presetCountry,
    read,
    restoredValues,
    setValues,
    t,
    values,
  ]);

  function noteChange(path: string): void {
    draftWritesAllowed.current = true;
    if (!isDeliveryField(path)) return;
    noteMethodChange();
  }

  function noteMethodChange(): void {
    draftWritesAllowed.current = true;
    revision.current++;
    setSelection(null);
  }

  return {
    entries,
    pickerReset,
    selectedId: entries.some((entry) => entry.id === selection?.id)
      ? (selection?.id ?? null)
      : null,
    addressBookFull: book !== null && isAddressBookFull(book),
    canWriteDraft,
    stopDraftWrites() {
      draftWritesAllowed.current = false;
    },
    noteChange,
    noteMethodChange,
    select(entry: SavedAddress | null) {
      noteMethodChange();
      if (entry !== null) {
        setValues((current) => applySavedAddress(current, entry, checkoutConfig, t));
        setSelection(entry);
      } else if (selection !== null) {
        if (selection.kind === "pickup_point") setPickerReset((current) => current + 1);
        setValues((current) => blankDelivery(current, selection.kind));
      }
    },
  };
}
