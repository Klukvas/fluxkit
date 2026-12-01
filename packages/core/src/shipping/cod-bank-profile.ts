export const COD_BANK_PROFILE_LIMITS = {
  contractNumberMinLength: 1,
  contractNumberMaxLength: 64,
  contractNumberPattern: /^[!-~](?:[ -~]*[!-~])?(?![\s\S])/,
  merchantTaxIdPattern: /^(?:[0-9]{8}|[0-9]{10})(?![\s\S])/,
  ibanLength: 29,
  ibanPattern: /^UA[0-9]{8}[A-Z0-9]{19}(?![\s\S])/,
  currency: "UAH",
  maxVersion: 2_147_483_647,
} as const;

export function isCodContractNumber(value: string): boolean {
  return (
    value.length >= COD_BANK_PROFILE_LIMITS.contractNumberMinLength &&
    value.length <= COD_BANK_PROFILE_LIMITS.contractNumberMaxLength &&
    COD_BANK_PROFILE_LIMITS.contractNumberPattern.test(value)
  );
}

export function isCodMerchantTaxId(value: string): boolean {
  return COD_BANK_PROFILE_LIMITS.merchantTaxIdPattern.test(value);
}

export function isUkrainianIban(value: string): boolean {
  if (!COD_BANK_PROFILE_LIMITS.ibanPattern.test(value)) return false;
  const checkDigits = Number(value.slice(2, 4));
  if (checkDigits < 2 || checkDigits > 98) return false;

  let remainder = 0;
  for (const character of value.slice(4) + value.slice(0, 4)) {
    const code = character.charCodeAt(0);
    remainder = code <= 57 ? (remainder * 10 + code - 48) % 97 : (remainder * 100 + code - 55) % 97;
  }
  return remainder === 1;
}
