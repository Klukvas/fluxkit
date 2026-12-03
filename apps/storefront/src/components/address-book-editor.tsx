"use client";

import type { CreateSavedAddressBody, SavedAddress, SavedAddressBook } from "@fluxkit/api-client";
import { Button, Field, Select, textStyles } from "@fluxkit/ui";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { checkoutConfig } from "../config/checkout";
import { addressBookBody, addressBookFormFailure } from "../lib/address-book-form";
import {
  ADDRESS_PATH,
  COUNTRY_FIELD,
  SHIPPING_CITY_FIELD,
  SHIPPING_POINT_FIELD,
  addressPath,
  initialCheckoutValues,
} from "../lib/checkout-form";
import { initialShippingState } from "../lib/shipping-model";
import { savedAddressFields } from "../lib/saved-addresses";
import type { Failure } from "../lib/failure";
import { CheckoutAddressFields } from "./checkout-address-fields";
import { PickupPointFields } from "./delivery-section";
import { fieldMessage, FormErrorSummary } from "./form-parts";
import { useI18n } from "./i18n-provider";
import { useForm } from "./use-form";

function providerErrorProps(error: string | undefined) {
  return error === undefined ? {} : { error };
}

const COURIER = "address";
const PROVIDER_PREFIX = "pickup:";
const PROVIDER_FIELD = "providerCode";
const addressFields = checkoutConfig.addressFields.map(({ name }) => addressPath(name));
const courierOrder = [COUNTRY_FIELD, ...addressFields];
const pickupOrder = [SHIPPING_CITY_FIELD, SHIPPING_POINT_FIELD];

export function AddressBookEditor({
  entry,
  providers,
  courierCountries,
  busy,
  onClose,
  onSave,
}: {
  entry: SavedAddress | null;
  providers: SavedAddressBook["pickupProviders"];
  courierCountries: SavedAddressBook["courierCountries"];
  busy: boolean;
  onClose: () => void;
  onSave: (body: CreateSavedAddressBody) => Promise<Failure | null>;
}) {
  const { t, locale } = useI18n();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const [choice, setChoice] = useState(
    entry?.kind === "pickup_point" ? PROVIDER_PREFIX + entry.pickupPoint.providerCode : COURIER,
  );
  const canChooseCourier = entry?.kind !== "pickup_point";
  const canChoosePickup = entry?.kind !== "address";
  const pickup = choice !== COURIER;
  const providerCode = pickup ? choice.slice(PROVIDER_PREFIX.length) : null;
  const providerOffered = providers.some(({ code }) => code === providerCode);
  const fieldPrefix = useId();
  const allowedShippingCountries =
    courierCountries.length > 0 ? courierCountries : checkoutConfig.allowedShippingCountries;
  const defaultCountry = allowedShippingCountries.includes(checkoutConfig.defaultCountry)
    ? checkoutConfig.defaultCountry
    : (allowedShippingCountries[0] ?? checkoutConfig.defaultCountry);
  return (
    <section
      aria-labelledby={`${fieldPrefix}-title`}
      className="flex flex-col gap-3 rounded-card border border-border p-4"
    >
      <h2
        id={`${fieldPrefix}-title`}
        ref={heading}
        tabIndex={-1}
        className={textStyles.sectionTitle}
      >
        {t(entry === null ? "savedAddresses.add" : "savedAddresses.edit")}
      </h2>
      <EditorForm
        entry={entry}
        courierConfig={{ ...checkoutConfig, allowedShippingCountries, defaultCountry }}
        providerCode={providerCode}
        disabled={busy}
        onClose={onClose}
        onSave={onSave}
        selector={({ failure, id, reset }) => (
          <Field
            id={id}
            label={t(
              entry?.kind === "pickup_point" ? "savedAddresses.provider" : "savedAddresses.kind",
            )}
            required
            {...providerErrorProps(
              fieldMessage(failure, PROVIDER_FIELD, t) ??
                (pickup && !providerOffered
                  ? t("errors.shipping_provider_not_offered")
                  : undefined),
            )}
          >
            {(control) => (
              <Select
                {...control}
                value={choice}
                onChange={(event) => {
                  const next = event.currentTarget.value;
                  setChoice(next);
                  reset(
                    next.startsWith(PROVIDER_PREFIX) ? next.slice(PROVIDER_PREFIX.length) : null,
                  );
                }}
              >
                {canChooseCourier ? (
                  <option value={COURIER}>{t("savedAddresses.courier")}</option>
                ) : null}
                {pickup && !providerOffered ? (
                  <option value={choice} disabled>
                    {t("savedAddresses.unavailableProvider")}
                  </option>
                ) : null}
                {canChoosePickup
                  ? providers.map(({ code, title }) => (
                      <option value={PROVIDER_PREFIX + code} key={code}>
                        {t("savedAddresses.providerOption", { provider: title })}
                      </option>
                    ))
                  : null}
              </Select>
            )}
          </Field>
        )}
        providerOffered={providerOffered}
        showSelector={entry?.kind !== "address"}
        prefix={fieldPrefix}
        t={t}
        locale={locale}
      />
    </section>
  );
}

function EditorForm({
  entry,
  courierConfig,
  providerCode,
  disabled,
  providerOffered,
  showSelector,
  selector,
  prefix,
  t,
  locale,
  onClose,
  onSave,
}: {
  entry: SavedAddress | null;
  courierConfig: typeof checkoutConfig;
  providerCode: string | null;
  disabled: boolean;
  providerOffered: boolean;
  showSelector: boolean;
  selector: (props: {
    failure: Failure | null;
    id: string;
    reset: (code: string | null) => void;
  }) => React.ReactNode;
  prefix: string;
  t: ReturnType<typeof useI18n>["t"];
  locale: ReturnType<typeof useI18n>["locale"];
  onClose: () => void;
  onSave: (body: CreateSavedAddressBody) => Promise<Failure | null>;
}) {
  const courier = providerCode === null;
  const paths = courier ? courierOrder : pickupOrder;
  const ids = useMemo<Record<string, string>>(
    () => ({
      ...Object.fromEntries(
        [...courierOrder, ...pickupOrder, PROVIDER_FIELD].map((path) => [
          path,
          `${prefix}-${path.replace(".", "-")}`,
        ]),
      ),
      [ADDRESS_PATH]: `${prefix}-shippingAddress-countryCode`,
    }),
    [prefix],
  );
  const fieldOrder = useMemo(
    () => [PROVIDER_FIELD, ...(courier ? [ADDRESS_PATH] : []), ...paths],
    [courier, paths],
  );
  const initial = (code: string | null) => {
    const matches =
      entry?.kind === "address"
        ? code === null
        : entry?.kind === "pickup_point" && code === entry.pickupPoint.providerCode;
    return {
      ...initialCheckoutValues(courierConfig),
      ...(entry !== null && matches ? savedAddressFields(entry, checkoutConfig, t) : {}),
    };
  };
  const form = useForm({ initial: initial(providerCode), fieldOrder, fieldIds: ids });
  const reset = (code: string | null) => {
    form.setValues(initial(code));
    form.setFailure(null);
  };
  const country = form.values[COUNTRY_FIELD] ?? courierConfig.defaultCountry;
  const config = courierConfig.allowedShippingCountries.includes(country)
    ? courierConfig
    : {
        ...courierConfig,
        allowedShippingCountries: [...courierConfig.allowedShippingCountries, country],
      };
  const labels = {
    [COUNTRY_FIELD]: t("checkout.field.countryCode"),
    [ADDRESS_PATH]: t("checkout.address.title"),
    [SHIPPING_CITY_FIELD]: t("checkout.shipping.city.label"),
    [SHIPPING_POINT_FIELD]: t("checkout.shipping.point.label"),
    [PROVIDER_FIELD]: t("savedAddresses.provider"),
    ...Object.fromEntries(
      checkoutConfig.addressFields.map(({ name, required }) => {
        const label = t(`checkout.field.${name}`);
        return [addressPath(name), required ? label : t("checkout.field.optional", { label })];
      }),
    ),
  };
  const change = (path: string, value: string) => {
    form.setValue(path, value);
    form.dismissFieldError(path);
  };
  const canSave = courier || providerOffered;
  return (
    <form
      method="post"
      noValidate
      onSubmit={(event) => {
        if (!canSave || disabled) {
          event.preventDefault();
          return;
        }
        void form.submit(event, {
          required: courier
            ? [
                COUNTRY_FIELD,
                ...checkoutConfig.addressFields
                  .filter((field) => field.required)
                  .map((field) => addressPath(field.name)),
              ]
            : pickupOrder,
          leaves: true,
          run: async (values) => {
            const failure = await onSave(
              addressBookBody(values, providerCode, entry?.address ?? undefined),
            );
            return failure === null ? null : addressBookFormFailure(failure);
          },
        });
      }}
    >
      <fieldset disabled={disabled || form.pending} className="flex flex-col gap-4">
        <FormErrorSummary
          failure={form.failure}
          t={t}
          labels={labels}
          ids={ids}
          summaryRef={form.summaryRef}
        />
        {showSelector
          ? selector({ failure: form.failure, id: ids[PROVIDER_FIELD] as string, reset })
          : null}
        {courier ? (
          <CheckoutAddressFields
            {...{ t, locale, config, ids, labels }}
            values={form.values}
            failure={form.failure}
            onValueChange={change}
            shipping={initialShippingState}
            deliveryActive={false}
          />
        ) : providerOffered ? (
          <PickupPointFields
            key={providerCode}
            {...{ t, locale, providerCode, ids }}
            values={form.values}
            failure={form.failure}
            onValueChange={change}
          />
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={!canSave}>
            {t(form.pending ? "savedAddresses.saving" : "savedAddresses.save")}
          </Button>
          <Button variant="secondary" onClick={onClose}>
            {t("savedAddresses.cancel")}
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
