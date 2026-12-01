import type { AdminCategory, AdminProductSummary } from "@fluxkit/api-client";
import { Button, DataTable, Field, Input, type DataTableColumn } from "@fluxkit/ui";
import { useState, type KeyboardEvent } from "react";
import { useI18n } from "../../i18n/i18n-context";
import { adminClient } from "../../lib/api";
import { useResource } from "../../lib/use-resource";
import { LoadingView, ResourceFallback } from "../../views/status-views";
import { treeItems, type TreeItem } from "../../areas/catalog-dictionaries/category-tree";
import {
  CategoryTreeView,
  TruncatedNotice,
} from "../../areas/catalog-dictionaries/category-tree-view";
import { useContentLocales } from "../../areas/catalog-dictionaries/config-gate";
import { resolveLocalized } from "../../areas/catalog-dictionaries/locale-text";
import { useCategoryTree } from "../../areas/catalog-dictionaries/use-category-tree";

/*
 * The catalog pickers of the coupon editor (discounts plan 11): the lazy category tree of the product editor, and the paged
 * product list (searched by the API's `q`) with each product's variants. Reads only; each pick reports the id and a
 * name to show, and the chosen ones are marked, not hidden.
 */

export interface TargetPick {
  id: string;
  label: string;
}

interface PickerProps {
  chosen: readonly string[];
  /** The coupon has the most targets it may have. */
  full: boolean;
  onAdd: (pick: TargetPick) => void;
}

function AddButton({
  name,
  chosen,
  full,
  onAdd,
}: {
  name: string;
  chosen: boolean;
  full: boolean;
  onAdd: () => void;
}) {
  const { t } = useI18n();
  if (chosen) {
    return (
      <span className="text-sm text-muted-foreground">{t("features.coupons.targets.chosen")}</span>
    );
  }
  return (
    <Button
      variant="secondary"
      disabled={full}
      aria-label={t("features.coupons.targets.addLabel", { name })}
      onClick={onAdd}
    >
      {t("features.coupons.targets.add")}
    </Button>
  );
}

export function categoryLabel(category: AdminCategory, uiLocale: string, defaultLocale: string) {
  return resolveLocalized(category.name, uiLocale, defaultLocale) || category.slug;
}

export function productLabel(
  product: Pick<AdminProductSummary, "title" | "slug">,
  uiLocale: string,
  defaultLocale: string,
) {
  return resolveLocalized(product.title, uiLocale, defaultLocale) || product.slug;
}

/** Categories: the lazy tree with an "Add" button per category (a category covers its descendants). */
export function CategoryTargetPicker({ chosen, full, onAdd }: PickerProps) {
  const { t, locale } = useI18n();
  const content = useContentLocales();
  const data = useCategoryTree();
  if (data.tree.roots.status === "loading") return <LoadingView t={t} />;
  if (data.tree.roots.status === "error") {
    return (
      <ResourceFallback
        t={t}
        state={data.rootsFailure ?? { status: "loading" }}
        onRetry={data.retryRoots}
      />
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {data.tree.roots.truncated ? <TruncatedNotice t={t} scanned={data.scanned} /> : null}
      {data.tree.roots.ids.length === 0 ? (
        <p className="text-muted-foreground">{t("dict.category.emptyBody")}</p>
      ) : (
        <CategoryTreeView
          t={t}
          uiLocale={locale}
          content={content}
          items={treeItems(data.tree)}
          canWrite={false}
          mode="pick"
          label={t("features.coupons.targets.treeLabel")}
          idPrefix="coupon-category-tree"
          onToggle={data.toggle}
          onLoadMore={data.loadMore}
          onRetryChildren={data.retryChildren}
          renderActions={(item: TreeItem, name: string) => (
            <AddButton
              name={name}
              chosen={chosen.includes(item.category.id)}
              full={full}
              onAdd={() => onAdd({ id: item.category.id, label: name })}
            />
          )}
        />
      )}
    </div>
  );
}

const PRODUCT_PAGE = 20;
/** What `q` of `GET /admin/products` accepts (`docs/api/catalog.md`): letters, digits, `.`, `_`, `-`, at most 160. */
export const PRODUCT_SEARCH = /^[\p{L}\p{N}._-]{1,160}$/u;

function VariantRows({
  product,
  name,
  chosen,
  full,
  onAdd,
}: PickerProps & { product: AdminProductSummary; name: string }) {
  const { t } = useI18n();
  const variants = useResource(
    (signal) => adminClient.listVariants(product.id, { limit: 100, signal }),
    [product.id],
  );
  if (variants.status !== "ready") {
    return <ResourceFallback t={t} state={variants} onRetry={variants.reload} />;
  }
  return (
    <ul
      className="flex flex-col gap-2 ps-4"
      aria-label={t("features.coupons.targets.variantsOf", { name })}
    >
      {variants.data.items.map((variant) => {
        const label = t("features.coupons.targets.variantLabel", {
          sku: variant.sku,
          product: name,
        });
        return (
          <li key={variant.id} className="flex flex-wrap items-center gap-3">
            <span className="font-mono text-sm">{variant.sku}</span>
            <AddButton
              name={label}
              chosen={chosen.includes(variant.id)}
              full={full}
              onAdd={() => onAdd({ id: variant.id, label })}
            />
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Products (and, for the variant scope, their variants): the API's product list, searched by its `q` (the start of
 * a slug or an exact SKU), 20 a page. Search runs on the button or Enter in the field, which never submits the coupon form around it.
 */
export function ProductTargetPicker({
  mode,
  chosen,
  full,
  onAdd,
}: PickerProps & { mode: "product" | "variant" }) {
  const { t, locale } = useI18n();
  const content = useContentLocales();
  const [text, setText] = useState("");
  const [search, setSearch] = useState({ q: "", offset: 0 });
  const [open, setOpen] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const products = useResource(
    (signal) =>
      adminClient.listProducts({
        ...(search.q === "" ? {} : { q: search.q }),
        limit: PRODUCT_PAGE,
        offset: search.offset,
        signal,
      }),
    [search.q, search.offset],
  );
  const run = () => {
    const q = text.trim();
    // A text the API would refuse is explained here and never sent.
    const refused = q !== "" && !PRODUCT_SEARCH.test(q);
    setInvalid(refused);
    if (!refused) setSearch({ q, offset: 0 });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    run();
  };
  const columns: DataTableColumn<AdminProductSummary>[] = [
    {
      id: "product",
      header: t("features.coupons.targets.product"),
      cell: (row) => {
        const name = productLabel(row, locale, content.defaultLocale);
        return (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <span>{name}</span>
              {mode === "product" ? (
                <AddButton
                  name={name}
                  chosen={chosen.includes(row.id)}
                  full={full}
                  onAdd={() => onAdd({ id: row.id, label: name })}
                />
              ) : (
                <Button
                  variant="secondary"
                  aria-expanded={open === row.id}
                  onClick={() => setOpen(open === row.id ? null : row.id)}
                >
                  {t(
                    open === row.id
                      ? "features.coupons.targets.hideVariants"
                      : "features.coupons.targets.showVariants",
                  )}
                </Button>
              )}
            </div>
            {mode === "variant" && open === row.id ? (
              <VariantRows product={row} name={name} chosen={chosen} full={full} onAdd={onAdd} />
            ) : null}
          </div>
        );
      },
    },
  ];
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <Field
          id="coupon-target-search"
          label={t("features.coupons.targets.search")}
          hint={t("features.coupons.targets.searchHint")}
          error={invalid ? t("features.coupons.targets.searchInvalid") : undefined}
        >
          {(control) => (
            <Input
              {...control}
              type="search"
              autoComplete="off"
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={onKeyDown}
            />
          )}
        </Field>
        <Button variant="secondary" onClick={run}>
          {t("features.coupons.targets.searchButton")}
        </Button>
      </div>
      {products.status !== "ready" ? (
        <ResourceFallback t={t} state={products} onRetry={products.reload} />
      ) : products.data.items.length === 0 ? (
        <p className="text-muted-foreground">{t("features.coupons.targets.noProducts")}</p>
      ) : (
        <>
          <DataTable
            caption={t("features.coupons.targets.productsCaption")}
            captionHidden
            columns={columns}
            rows={products.data.items}
            rowKey={(row) => row.id}
            emptyMessage={null}
          />
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-muted-foreground">
              {t("features.coupons.targets.shown", {
                from: search.offset + 1,
                to: search.offset + products.data.items.length,
                total: products.data.total,
              })}
            </p>
            {search.offset > 0 ? (
              <Button
                variant="secondary"
                onClick={() =>
                  setSearch({ ...search, offset: Math.max(0, search.offset - PRODUCT_PAGE) })
                }
              >
                {t("features.coupons.targets.previous")}
              </Button>
            ) : null}
            {search.offset + products.data.items.length < products.data.total ? (
              <Button
                variant="secondary"
                onClick={() => setSearch({ ...search, offset: search.offset + PRODUCT_PAGE })}
              >
                {t("features.coupons.targets.next")}
              </Button>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
