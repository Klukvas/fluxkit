import { createTranslator } from "@fluxkit/ui";
import type { Metadata } from "next";
import { AccountAddressesPage } from "../../../../../components/account-addresses";
import { privateMetadata } from "../../../../../lib/page-metadata";
import { routeLocale } from "../../../../../lib/route-locale";
import { messagesByLocale } from "../../../../../messages";

interface AddressesRouteProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({ params }: AddressesRouteProps): Promise<Metadata> {
  const locale = await routeLocale(params);
  return privateMetadata(
    createTranslator(messagesByLocale[locale], locale),
    "savedAddresses.title",
  );
}

export default async function AddressesRoute({ params }: AddressesRouteProps) {
  await routeLocale(params);
  return <AccountAddressesPage />;
}
