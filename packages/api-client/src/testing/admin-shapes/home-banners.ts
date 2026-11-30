// Admin API shapes of home banners (ADR 0046). Test-only; the admin contract specs compare them with `docs/api/openapi.json`.

import type * as Admin from "../../admin-types.js";
import type { Shape } from "../shape.js";
import { localized } from "./common.js";

export const bannerPicture = {
  uploadId: "string",
  url: "string",
  width: "integer",
  height: "integer",
} as const;
export const homeBanner: Shape<Admin.AdminHomeBanner> = {
  object: {
    id: "string",
    layout: { enum: ["card", "image"] },
    title: { nullable: localized },
    text: { nullable: localized },
    imageAlt: { nullable: localized },
    image: { object: bannerPicture },
    images: { array: { object: { ...bannerPicture, locale: "string" } } },
    link: "string",
    tone: { enum: ["surface", "accent"] },
    position: "integer",
    isActive: "boolean",
    startsAt: { nullable: "string" },
    endsAt: { nullable: "string" },
    state: { enum: ["live", "scheduled", "expired", "inactive"] },
    shownOnStorefront: "boolean",
    createdAt: "string",
    updatedAt: "string",
  },
};
export const homeBannerList: Shape<Admin.AdminHomeBannerList> = {
  object: { items: { array: homeBanner } },
};
