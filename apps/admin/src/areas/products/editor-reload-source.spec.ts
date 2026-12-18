import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Guards over the stale-edit wiring that a static-markup test cannot see (the admin has no DOM environment; the request
 * bodies and the 409 message are tested in `editor-screen.spec.tsx`). They read the files as text, like
 * `payments/payment-source.spec.ts`, so each rule is pinned to the shape of the code that keeps it.
 */
const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/[^\n]*/g, "$1");
const read = (name: string) => strip(readFileSync(join(import.meta.dirname, name), "utf8"));

describe("stale edit wiring", () => {
  const attributesTab = read("tabs/attributes-tab.tsx");
  const editor = read("product-editor-page.tsx");

  it("sends the timestamp of the last saved copy, replaced by every answer", () => {
    expect(attributesTab).toContain("const [stored, setStored] = useState(product);");
    expect(attributesTab).toMatch(/saveProductAttributes\(\s*form\.submit,\s*stored,/);
    expect(attributesTab).toContain("setStored(saved);");
  });

  it("hands the editor's reload to every tab", () => {
    expect(editor).toContain("onReload={reloadDiscardingInput}");
    expect(editor).not.toContain("onReload={reload}");
  });

  it("moves the focus to the status line, outside the remounting tab, when Reload is chosen", () => {
    const start = editor.indexOf("const reloadDiscardingInput = useCallback(");
    expect(start).toBeGreaterThan(-1);
    const end = editor.indexOf("}, [reload, focusAfterCommit]", start);
    expect(end).toBeGreaterThan(start);
    const callback = editor.slice(start, end);
    expect(callback).toContain('kind: "reloaded"');
    expect(callback).toContain("reload();");
    expect(callback).toContain("focusAfterCommit(noticeRef);");
    expect(callback.indexOf("reload();")).toBeLessThan(callback.indexOf("focusAfterCommit"));
    expect(editor).toContain("<EditorNoticeBar t={t} notice={notice} innerRef={noticeRef} />");
  });
});
