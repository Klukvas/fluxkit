import { Field, Select, textStyles, type Locale, type Translator } from "@fluxkit/ui";
import {
  countryNames,
  countryOptions,
  addressPath,
  COUNTRY_FIELD,
  type CheckoutValues,
} from "../lib/checkout-form";
import type { AddressFieldName, CheckoutConfig } from "../config/checkout";
import { servedCountries, type ShippingState } from "../lib/shipping-model";
import { fieldMessage, TextField } from "./form-parts";
import type { Failure } from "../lib/failure";

/** HTML autofill tokens for the existing address fields. */
const ADDRESS_AUTOCOMPLETE: Record<AddressFieldName, string> = {
  region: "address-level1",
  city: "address-level2",
  postalCode: "postal-code",
  line1: "address-line1",
  line2: "address-line2",
};

interface CheckoutAddressFieldsProps {
  t: Translator;
  locale: Locale;
  config: CheckoutConfig;
  values: CheckoutValues;
  failure: Failure | null;
  onValueChange: (path: string, value: string) => void;
  shipping: ShippingState;
  ids: Record<string, string>;
  labels: Record<string, string>;
  deliveryActive: boolean;
}

export function CheckoutAddressFields(props: CheckoutAddressFieldsProps) {
  const { t, locale, config, values, failure, ids, labels, deliveryActive, shipping } = props;
  const deliveryOptions = shipping.answer?.options ?? [];
  const countryError =
    fieldMessage(failure, COUNTRY_FIELD, t) ?? fieldMessage(failure, "shippingAddress", t);
  const field = (path: string) => ({
    id: ids[path] as string,
    name: path,
    label: labels[path] as string,
    failure,
    t,
    value: values[path] ?? "",
    onValueChange: (value: string) => props.onValueChange(path, value),
  });
  return (
    <fieldset className="flex flex-col gap-4">
      <legend className={`${textStyles.sectionTitle} mb-2`}>
        <h2>{t("checkout.address.title")}</h2>
      </legend>
      <Field
        id={ids[COUNTRY_FIELD] as string}
        label={labels[COUNTRY_FIELD]}
        required
        {...(countryError === undefined ? {} : { error: countryError })}
      >
        {(control) => (
          <Select
            {...control}
            name={COUNTRY_FIELD}
            autoComplete="country"
            value={values[COUNTRY_FIELD] ?? ""}
            onChange={(event) => props.onValueChange(COUNTRY_FIELD, event.currentTarget.value)}
          >
            {(deliveryActive
              ? countryNames(servedCountries(deliveryOptions), locale)
              : countryOptions(config, locale)
            ).map((country) => (
              <option key={country.code} value={country.code}>
                {country.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {config.addressFields.map((address) => (
        <TextField
          key={address.name}
          {...field(addressPath(address.name))}
          autoComplete={ADDRESS_AUTOCOMPLETE[address.name]}
          required={address.required}
          maxLength={200}
        />
      ))}
    </fieldset>
  );
}
