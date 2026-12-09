import { Button, Container, Skeleton, Spinner, textStyles, type Translator } from "@fluxkit/ui";
import Link from "next/link";
import { linkButton, secondaryLinkButton } from "./styles";

/** Error state of a route. Shows the digest (a reference to the server log), never the error's own text. */
export function ErrorView({
  t,
  digest,
  homeHref,
  onRetry,
  reloadHome = false,
}: {
  t: Translator;
  digest: string | undefined;
  homeHref: string;
  onRetry: () => void;
  reloadHome?: boolean;
}) {
  const HomeLink = reloadHome ? "a" : Link;
  return (
    <Container className="flex flex-col items-start gap-3 py-12">
      <h1 className={textStyles.pageTitleCompact}>{t("error.title")}</h1>
      <p className="text-muted-foreground">{t("error.description")}</p>
      {digest === undefined ? null : (
        <p className="text-sm text-muted-foreground">{t("error.reference", { digest })}</p>
      )}
      <div className="mt-2 flex flex-wrap gap-3">
        <Button onClick={onRetry}>{t("error.retry")}</Button>
        <HomeLink href={homeHref} className={secondaryLinkButton}>
          {t("error.home")}
        </HomeLink>
      </div>
    </Container>
  );
}

export function NotFoundView({
  t,
  homeHref,
  catalogHref,
}: {
  t: Translator;
  homeHref: string;
  catalogHref: string;
}) {
  return (
    <Container className="flex flex-col items-start gap-3 py-12">
      {/* A client-rendered not-found cannot export metadata, so it names itself: React hoists <title> into the head. */}
      <title>{t("seo.pageTitle", { title: t("notFound.title"), site: t("site.name") })}</title>
      <h1 className={textStyles.pageTitleCompact}>{t("notFound.title")}</h1>
      <p className="text-muted-foreground">{t("notFound.description")}</p>
      <div className="mt-2 flex flex-wrap gap-3">
        <Link href={homeHref} className={linkButton}>
          {t("notFound.home")}
        </Link>
        <Link href={catalogHref} className={secondaryLinkButton}>
          {t("notFound.catalog")}
        </Link>
      </div>
    </Container>
  );
}

export function LoadingView({ t }: { t: Translator }) {
  // At least a screen tall: the footer starts below the fold, so the page that replaces this view does not push a visible
  // footer down (a layout shift of 0.26 on the home page, design batch B).
  return (
    <Container className="flex min-h-screen flex-col gap-4 py-12" aria-busy="true">
      <Spinner label={t("loading.page")} />
      <Skeleton className="h-8 w-1/2" />
      <Skeleton className="h-24 w-full" />
    </Container>
  );
}
