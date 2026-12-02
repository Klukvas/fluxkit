import { coffeeCatalogSeed } from "../coffee/index.js";
import { coffeeProduct, t, v } from "../coffee/product-builder.js";
import type {
  CatalogSeed,
  SeedAttribute,
  SeedOption,
  SeedProduct,
  SeedProductType,
  SeedValue,
} from "../types.js";

// Heisenberg Ice: the coffee-shop supplies of the coffee demo (cups, milk, syrups, cleaning, equipment) with the demo's ice
// replaced by the client's own ice line. Titles, descriptions and prices of the ice come from the client's current landing
// page (prices in kopiykas); the neutral, label-free illustrations are placeholders until the client's photographs arrive.
// Seed heisenberg into a freshly migrated database. A database that already holds the coffee dataset is not upgraded:
// the runner never changes existing product types or options. Use a new database for heisenberg.

const DEMO_ICE_SLUGS: ReadonlySet<string> = new Set(["ice-cubes", "ice-crushed", "ice-nugget"]);

export const HEISENBERG_BRAND = "heisenberg-ice";

function value(code: string, uk: string, en: string): SeedValue {
  return { code, label: { uk, en } };
}

/** How the ice is cut: filterable, so a bar can list only cubes or only crushed ice. */
const iceShapeAttribute: SeedAttribute = {
  code: "ice_shape",
  name: { uk: "Форма льоду", en: "Ice shape" },
  inputType: "select",
  isFilterable: true,
  options: [
    value("cube", "Кубик", "Cube"),
    value("large_cube", "Великий кубик", "Large cube"),
    value("crushed", "Дроблений", "Crushed"),
    value("block", "Блок", "Block"),
  ],
};

/** Ice is sold by the bag and the block: the demo's weights plus 10, 20 and 25 kg. */
const ICE_WEIGHTS: readonly SeedValue[] = [
  value("10kg", "10 кг", "10 kg"),
  value("20kg", "20 кг", "20 kg"),
  value("25kg", "25 кг", "25 kg"),
];

function withIceWeights(option: SeedOption): SeedOption {
  return option.code === "net_weight"
    ? { ...option, values: [...option.values, ...ICE_WEIGHTS] }
    : option;
}

// Bars order ice by bag or block size, so each weight is its own catalog card (owner, 2026-12-01); other types keep the demo's setting.
function withHeisenbergIceType(type: SeedProductType): SeedProductType {
  return type.code === "ice"
    ? {
        ...type,
        splitListingOptionCode: "net_weight",
        attributes: [
          ...type.attributes,
          { attributeCode: "ice_shape", level: "product", isRequired: true },
        ],
      }
    : type;
}

const FROZEN = t(
  "Зберігати при −18 °C і нижче. У термосумці лід тримається 4–6 годин.",
  "Keep at −18 °C or below. In a cool bag the ice lasts 4–6 hours.",
);

const iceProducts: readonly SeedProduct[] = [
  coffeeProduct({
    slug: "hz-ice-cube-classic",
    sku: "HZ-CUBE",
    title: t("Лід кубиковий Classic", "Ice cubes Classic"),
    description: t(
      "Кристально чисті кубики льоду. Ідеальні для коктейлів і напоїв.",
      "Crystal clear ice cubes, made for cocktails and drinks.",
    ),
    type: "ice",
    brand: HEISENBERG_BRAND,
    categories: ["ice"],
    attributes: { storage_notes: FROZEN, ice_shape: "cube" },
    options: [["net_weight", ["5kg"]]],
    variants: { "5kg": v(12000, 60) },
    image: "ice-cubes",
    alt: t("Прозорий пакет із кубиками льоду", "Plain transparent bag of ice cubes"),
  }),
  coffeeProduct({
    slug: "hz-ice-cube-premium",
    sku: "HZ-CUBE-XL",
    title: t("Лід кубиковий Premium", "Ice cubes Premium"),
    description: t(
      "Великі прозорі кубики для віскі. Повільно тануть і не розбавляють напій.",
      "Large clear cubes for whisky. They melt slowly and do not water the drink down.",
    ),
    type: "ice",
    brand: HEISENBERG_BRAND,
    categories: ["ice"],
    attributes: { storage_notes: FROZEN, ice_shape: "large_cube" },
    options: [["net_weight", ["5kg"]]],
    variants: { "5kg": v(18000, 30) },
    image: "ice-large-cubes",
    alt: t("Прозорий пакет із великими кубиками льоду", "Plain transparent bag of large ice cubes"),
  }),
  coffeeProduct({
    slug: "hz-ice-crushed",
    sku: "HZ-CRUSH",
    title: t("Лід дроблений", "Crushed ice"),
    description: t(
      "Дроблений лід для мохіто, смузі та крафтових коктейлів. 20 кг — упаковка для заходів.",
      "Crushed ice for mojitos, smoothies and craft cocktails. The 20 kg bag is the party pack.",
    ),
    type: "ice",
    brand: HEISENBERG_BRAND,
    categories: ["ice"],
    attributes: { storage_notes: FROZEN, ice_shape: "crushed" },
    options: [["net_weight", ["5kg", "20kg"]]],
    variants: { "5kg": v(10000, 50), "20kg": v(35000, 12) },
    image: "ice-crushed",
    alt: t("Прозорий пакет із дробленим льодом", "Plain transparent bag of crushed ice"),
  }),
  coffeeProduct({
    slug: "hz-ice-block",
    sku: "HZ-BLOCK",
    title: t("Лід блоковий", "Block ice"),
    description: t(
      "Суцільний блок льоду для охолодження великих обʼємів, кейтерингу та ресторанів.",
      "A solid block of ice for chilling large volumes, catering and restaurants.",
    ),
    type: "ice",
    brand: HEISENBERG_BRAND,
    categories: ["ice"],
    attributes: { storage_notes: FROZEN, ice_shape: "block" },
    options: [["net_weight", ["10kg", "25kg"]]],
    variants: { "10kg": v(20000, 20), "25kg": v(45000, 4) },
    image: "ice-block",
    alt: t("Прозорий блок льоду", "Clear block of ice"),
  }),
];

// Keep the upstream coffee builder unchanged; only this fork's ice uses the neutral placeholders.
function withForkImages(product: SeedProduct): SeedProduct {
  return {
    ...product,
    media: product.media.map((image) => ({
      ...image,
      file: image.file.replace(/^coffee\//, "heisenberg/"),
    })),
  };
}

/** The fork's catalog: `pnpm seed -- --dataset heisenberg` (`seed.js --dataset heisenberg`). */
export const heisenbergCatalogSeed: CatalogSeed = {
  ...coffeeCatalogSeed,
  attributes: [...coffeeCatalogSeed.attributes, iceShapeAttribute],
  options: coffeeCatalogSeed.options.map(withIceWeights),
  productTypes: coffeeCatalogSeed.productTypes.map(withHeisenbergIceType),
  brands: [
    ...coffeeCatalogSeed.brands.filter((brand) => brand.slug !== "icetta"),
    { slug: HEISENBERG_BRAND, name: { uk: "Heisenberg Ice", en: "Heisenberg Ice" } },
  ],
  products: [
    ...coffeeCatalogSeed.products.filter((product) => !DEMO_ICE_SLUGS.has(product.slug)),
    ...iceProducts.map(withForkImages),
  ],
  banners: [
    {
      id: "5eedba22-0000-4000-8000-0000000ce001",
      layout: "card",
      title: t("Свіжий лід для барів", "Fresh ice for bars"),
      text: t(
        "Кубиковий, дроблений і блоковий лід для коктейлів і напоїв.",
        "Cubes, crushed and block ice for cocktails and drinks.",
      ),
      // Decorative placeholder until the client's photographs arrive; the title names the link.
      image: "heisenberg/banner-ice.webp",
      link: "/c/ice",
      tone: "accent",
    },
    ...coffeeCatalogSeed.banners.filter((banner) => banner.link !== "/c/coffee"),
  ],
};
