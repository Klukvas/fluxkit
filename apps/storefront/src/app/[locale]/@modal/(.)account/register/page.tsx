import { createTranslator } from "@fluxkit/ui";
import type { Metadata } from "next";
import { ensureStorefrontLocales } from "../../../../../lib/store-data.server";
import { SignInModal } from "../../../../../components/sign-in-modal";
import { RegisterForm } from "../../../../../components/register-form";
import { privateMetadata } from "../../../../../lib/page-metadata";
import { routeLocale } from "../../../../../lib/route-locale";
import { messagesByLocale } from "../../../../../messages";

interface RegisterRouteProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export async function generateMetadata({ params }: RegisterRouteProps): Promise<Metadata> {
  const locale = await routeLocale(params);
  return privateMetadata(
    createTranslator(messagesByLocale[locale], locale),
    "account.register.title",
  );
}

/**
 * Shell only. `next` (where to go afterwards) is passed on as it came; the form checks it with `safeNextPath` before it
 * navigates or links anywhere, so a value from the URL can never leave the storefront.
 */
export default async function RegisterRoute({ params, searchParams }: RegisterRouteProps) {
  await routeLocale(params);
  await ensureStorefrontLocales();
  const { next } = await searchParams;
  return (
    <SignInModal>
      <RegisterForm inModal next={typeof next === "string" ? next : undefined} />
    </SignInModal>
  );
}
