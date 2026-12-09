"use client";

import type { CreateSavedAddressBody, SavedAddress } from "@fluxkit/api-client";
import { Alert, Badge, Button, Card, ConfirmDialog, Skeleton, textStyles } from "@fluxkit/ui";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { failureText, type Failure } from "../lib/failure";
import { localizedHref } from "../lib/locale-path";
import { isAddressBookFull, savedAddressLabel } from "../lib/saved-addresses";
import { AccountGate } from "./account-gate";
import { AddressBookEditor } from "./address-book-editor";
import { useI18n } from "./i18n-provider";
import { useAddressBook } from "./use-address-book";

type Editor = { kind: "add" } | { kind: "edit"; entry: SavedAddress };

export function AccountAddressesPage() {
  return (
    <AccountGate titleKey="savedAddresses.title">
      {(customer) => <AddressBook key={customer.id} />}
    </AccountGate>
  );
}

function AddressBookSkeleton() {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timeout = setTimeout(() => setVisible(true), 200);
    return () => clearTimeout(timeout);
  }, []);
  return (
    <div aria-busy="true">
      <p className="sr-only" role="status">
        {t("savedAddresses.loading")}
      </p>
      <div
        className={visible ? "flex flex-col gap-3" : "invisible flex flex-col gap-3"}
        aria-hidden="true"
      >
        {[0, 1].map((row) => (
          <Card className="flex flex-col gap-3 p-4" key={row}>
            <Skeleton className="h-6 w-2/3" />
            <Skeleton className="h-10 w-1/2" />
          </Card>
        ))}
      </div>
    </div>
  );
}

function AddressBook() {
  const { t, locale } = useI18n();
  const addressBook = useAddressBook();
  const { book, loadError, busy } = addressBook;
  const full = book !== null && isAddressBookFull(book);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [deleteEntry, setDeleteEntry] = useState<SavedAddress | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const focusAfterDelete = useRef(false);

  useEffect(() => {
    if (deleteEntry !== null || !focusAfterDelete.current) return;
    focusAfterDelete.current = false;
    heading.current?.focus();
  }, [deleteEntry]);

  useEffect(() => {
    if (editor !== null || busy || opener.current === null) return;
    const target = opener.current;
    opener.current = null;
    if (target.isConnected && !target.disabled) target.focus();
    else heading.current?.focus();
  }, [editor, busy]);

  function closeEditor() {
    setEditor(null);
  }

  async function save(body: CreateSavedAddressBody): Promise<Failure | null> {
    const result =
      editor?.kind !== "edit"
        ? await addressBook.add(body)
        : await addressBook.edit(
            editor.entry.id,
            body.kind === "address"
              ? { address: body.address }
              : { providerCode: body.providerCode, pickupPointRef: body.pickupPointRef },
          );
    if (result === undefined) return null;
    if (result === null || result.status === 404) {
      closeEditor();
      setFailure(result);
      if (result === null) setNotice("savedAddresses.saved");
    }
    return result;
  }

  async function makeDefault(entry: SavedAddress) {
    setFailure(null);
    setNotice(null);
    const result = await addressBook.edit(entry.id, { isDefault: true });
    if (result === undefined) return;
    setFailure(result);
    if (result === null) {
      setNotice("savedAddresses.defaultChanged");
      heading.current?.focus();
    }
  }

  async function confirmDelete(entry: SavedAddress) {
    setFailure(null);
    setNotice(null);
    const result = await addressBook.remove(entry.id);
    if (result === undefined) return;
    if (result === null || result.status === 404) {
      focusAfterDelete.current = true;
      setDeleteEntry(null);
      if (result === null) setNotice("savedAddresses.deleted");
    }
    setFailure(result);
  }

  return (
    <section className="flex min-w-0 flex-col gap-4" aria-labelledby="address-book-title">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 id="address-book-title" ref={heading} tabIndex={-1} className={textStyles.pageTitle}>
          {t("savedAddresses.title")}
        </h1>
        {book === null ? null : (
          <Button
            disabled={busy || editor !== null || full}
            onClick={(event) => {
              opener.current = event.currentTarget;
              setFailure(null);
              setNotice(null);
              setEditor({ kind: "add" });
            }}
          >
            {t("savedAddresses.add")}
          </Button>
        )}
      </header>
      <Link
        href={localizedHref(locale, "/account")}
        className="self-start underline underline-offset-4"
      >
        {t("account.profile.back")}
      </Link>
      {notice === null ? null : (
        <p role="status" className="text-muted-foreground">
          {t(notice)}
        </p>
      )}
      {failure === null || deleteEntry !== null ? null : (
        <Alert variant="danger">{failureText(t, failure)}</Alert>
      )}
      {loadError === null ? null : (
        <Alert variant="danger" title={t("savedAddresses.loadError")}>
          <p>{failureText(t, loadError)}</p>
          <Button className="mt-3" onClick={addressBook.retry}>
            {t("account.gate.retry")}
          </Button>
        </Alert>
      )}
      {book === null ? (
        loadError === null ? (
          <AddressBookSkeleton />
        ) : null
      ) : (
        <>
          {full ? <p className="text-muted-foreground">{t("errors.saved_address_limit")}</p> : null}
          {editor === null ? null : (
            <AddressBookEditor
              entry={editor.kind === "add" ? null : editor.entry}
              providers={book.pickupProviders}
              courierCountries={book.courierCountries}
              busy={busy}
              onClose={closeEditor}
              onSave={save}
            />
          )}
          {book.items.length === 0 ? (
            <p className="text-muted-foreground">{t("savedAddresses.empty")}</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {book.items.map((entry) => (
                <li key={entry.id}>
                  <Card className="flex min-w-0 flex-col items-start gap-3 p-4">
                    <div className="flex min-w-0 flex-wrap items-baseline gap-2">
                      <h2 className={`${textStyles.itemTitle} min-w-0 wrap-anywhere`}>
                        {savedAddressLabel(entry, t, locale)}
                      </h2>
                      {entry.isDefault ? <Badge>{t("savedAddresses.default")}</Badge> : null}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="secondary"
                        disabled={busy || editor !== null}
                        onClick={(event) => {
                          opener.current = event.currentTarget;
                          setFailure(null);
                          setNotice(null);
                          setEditor({ kind: "edit", entry });
                        }}
                      >
                        {t("savedAddresses.edit")}
                      </Button>
                      {entry.isDefault ? null : (
                        <Button
                          variant="secondary"
                          disabled={busy || editor !== null}
                          onClick={() => void makeDefault(entry)}
                        >
                          {t("savedAddresses.makeDefault")}
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        disabled={busy || editor !== null}
                        onClick={() => {
                          setFailure(null);
                          setNotice(null);
                          setDeleteEntry(entry);
                        }}
                      >
                        {t("savedAddresses.delete")}
                      </Button>
                    </div>
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {deleteEntry === null ? null : (
        <ConfirmDialog
          open
          title={t("savedAddresses.deleteTitle")}
          description={t("savedAddresses.deleteDescription", {
            address: savedAddressLabel(deleteEntry, t, locale),
          })}
          busy={busy}
          tone="danger"
          confirmLabel={t("savedAddresses.delete")}
          cancelLabel={t("savedAddresses.cancel")}
          onConfirm={() => void confirmDelete(deleteEntry)}
          onClose={() => {
            setDeleteEntry(null);
            setFailure(null);
          }}
        >
          {failure === null ? null : <Alert variant="danger">{failureText(t, failure)}</Alert>}
        </ConfirmDialog>
      )}
    </section>
  );
}
