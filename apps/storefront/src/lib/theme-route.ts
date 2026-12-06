import { parseThemeChoice, safeThemeReturnPath, themeCookie } from "./theme-mode";

/**
 * The answer of `POST /theme` (`app/theme/route.ts`): the theme toggle without a script
 * (`components/theme-switch.tsx`; with a script it applies the choice in the browser and never posts). Stores the choice in
 * the `fluxkit_theme` cookie and sends the shopper back to the page they were on (`303`, a checked path of this storefront
 * only). A form posted from another site or origin is refused with `403` (`isCrossOrigin`); anything but the toggle's own
 * values with `400`; with the toggle hidden in `config/theme.ts` the route does not exist (`404`). Refusals carry no body:
 * the shop's own form never gets one, and a body would be untranslated text.
 */
export async function themeFormResponse(
  request: Request,
  options: {
    /** `showToggle` of `config/theme.ts`. */
    enabled: boolean;
    /** Whether the shop is served over https (the cookie then gets `Secure`). */
    secure: () => Promise<boolean>;
    /** The storefront's public origin (`STOREFRONT_PUBLIC_URL`), the only `Origin` a form may be posted from. */
    publicOrigin: () => Promise<string>;
  },
): Promise<Response> {
  if (!options.enabled) {
    return new Response(null, { status: 404 });
  }
  if (isCrossOrigin(request, await options.publicOrigin())) {
    return new Response(null, { status: 403 });
  }
  const type = request.headers.get("content-type") ?? "";
  if (
    !type.startsWith("application/x-www-form-urlencoded") &&
    !type.startsWith("multipart/form-data")
  ) {
    return new Response(null, { status: 400 });
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch (error) {
    // Only the client's malformed body is a 400; anything else is a bug and must stay loud.
    if (error instanceof TypeError) {
      return new Response(null, { status: 400 });
    }
    throw error;
  }
  const value = form.get("mode");
  const choice = parseThemeChoice(typeof value === "string" ? value : null);
  if (choice === null) {
    return new Response(null, { status: 400 });
  }
  return new Response(null, {
    status: 303,
    headers: {
      Location: safeThemeReturnPath(form.get("return")),
      "Set-Cookie": themeCookie(choice, { secure: await options.secure() }),
      "Cache-Control": "no-store",
    },
  });
}

/**
 * A form another site makes the browser post (review m1 of design batch B): `Sec-Fetch-Site` says so, or `Origin` names
 * another origin (`null` included). A sibling host (`same-site`) is another origin too. A request with neither header (an
 * old browser, curl) passes: it cannot be told apart, and the worst it does is set a theme.
 */
function isCrossOrigin(request: Request, publicOrigin: string): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site === "cross-site" || site === "same-site") {
    return true;
  }
  const origin = request.headers.get("origin");
  return origin !== null && origin !== publicOrigin;
}
