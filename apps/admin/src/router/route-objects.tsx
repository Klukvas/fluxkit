import { Outlet, type RouteObject } from "react-router";
import { withAreaMessages } from "../i18n/area-messages";
import { useI18n } from "../i18n/i18n-context";
import { ProtectedLayout } from "../layout/protected-layout";
import type { RouteHandle } from "../layout/shell";
import { FEATURE_ROUTES, ROUTES, type AppRoute, type FeatureAppRoute } from "../routes";
import { SessionProvider } from "../session/session-context";
import { RootErrorBoundary, RouteErrorBoundary } from "../views/error-boundaries";
import { LoadingView, NotFoundView } from "../views/status-views";
import { RouteFocus } from "./route-focus";

export const NOT_FOUND_ROUTE_ID = "notFound";

/** Root route element: the session (it navigates, so it needs the router) and the focus after navigations. */
function AppRoot() {
  return (
    <SessionProvider>
      <RouteFocus>
        <Outlet />
      </RouteFocus>
    </SessionProvider>
  );
}

function NotFoundPage() {
  const { t } = useI18n();
  return <NotFoundView t={t} />;
}

function InitialLoadingView() {
  const { t } = useI18n();
  return <LoadingView t={t} />;
}

function toRouteObject(route: AppRoute | FeatureAppRoute): RouteObject {
  const handle: RouteHandle = {
    routeId: route.id,
    titleKey: route.titleKey,
    permission: route.permission,
    ...("feature" in route ? { feature: route.feature } : {}),
  };
  const page = route.page;
  if (page.kind === "eager") return { path: route.path, handle, Component: page.Component };
  return {
    path: route.path,
    handle,
    // The FUNCTION form of `lazy` on purpose. With the object form (`lazy: { Component }`), react-router 8.4 awaits the
    // component loader only as a side promise and swallows its rejection: the navigation ends without an error, the
    // route keeps its unresolved `lazy` and renders nothing, so a chunk that cannot be loaded (offline, or replaced by a
    // deployment) blanked the whole SPA (step 13 review, M1). A rejected lazy FUNCTION is the route's error, which the
    // nearest error boundary (`RouteErrorBoundary`, inside the shell) shows. The area renders after its message files
    // are loaded for the UI language (no missing key on screen).
    lazy: async () => {
      const loaded = await page.load();
      return { Component: withAreaMessages(loaded.Component, loaded.messageFiles) };
    },
  };
}

/**
 * The route table as react-router route objects (data router, `createBrowserRouter`; no framework mode, no server
 * features). `/login` sits beside the protected layout; every other route, and the not-found route for unknown paths,
 * renders inside the shell, under an error boundary that keeps the shell usable. The screens of feature slices
 * (`featureRoutes`) are inside the shell too; their handle names the feature, which the shell's gate checks against
 * `GET /admin/config`. `routes` and `featureRoutes` are the app's tables; a test passes its own rows.
 */
export function buildRouteObjects(
  routes: readonly AppRoute[] = ROUTES,
  featureRoutes: readonly FeatureAppRoute[] = FEATURE_ROUTES,
): RouteObject[] {
  const login = routes.filter((route) => route.permission === "public").map(toRouteObject);
  const pages = [...routes.filter((route) => route.permission !== "public"), ...featureRoutes].map(
    toRouteObject,
  );
  const notFoundHandle: RouteHandle = {
    routeId: NOT_FOUND_ROUTE_ID,
    titleKey: "notFound.title",
    permission: "authenticated",
  };
  return [
    {
      Component: AppRoot,
      HydrateFallback: InitialLoadingView,
      ErrorBoundary: RootErrorBoundary,
      children: [
        ...login,
        {
          Component: ProtectedLayout,
          children: [
            {
              ErrorBoundary: RouteErrorBoundary,
              children: [...pages, { path: "*", handle: notFoundHandle, Component: NotFoundPage }],
            },
          ],
        },
      ],
    },
  ];
}
