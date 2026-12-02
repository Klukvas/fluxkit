import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { CloseButton } from "./close-button";
import { first, render, text } from "./test-helpers";

describe("CloseButton", () => {
  it("is a named 44px icon button with a focus ring and no border", () => {
    const ref = createRef<HTMLButtonElement>();
    const onClick = vi.fn();
    const props = { label: "Close", ref, onClick, "data-autofocus": "", className: "absolute" };
    const html = render(<CloseButton {...props} />);
    const button = first(html, "button").attributes;
    expect(button).toMatchObject({
      "aria-label": "Close",
      "data-autofocus": "",
      type: "button",
    });
    const classes = String(button.class).split(" ");
    expect(classes).toEqual(
      expect.arrayContaining(["size-11", "focus-visible:outline-ring", "absolute"]),
    );
    expect(classes.some((name) => /^border(?:-|$)/.test(name))).toBe(false);
    expect(first(html, "path").attributes.d).toBe("m6 6 12 12M18 6 6 18");
    expect(text(html)).toBe("");
    expect(CloseButton(props).props).toMatchObject({ ref, onClick });
  });
});
