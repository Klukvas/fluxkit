import { describe, expect, it, vi } from "vitest";
import { PasswordInput } from "./password-input";
import { first, render, tags } from "./test-helpers";

const labels = { showLabel: "Show password", hideLabel: "Hide password" };

describe("PasswordInput", () => {
  it("starts masked and renders a non-submit ghost toggle linked to the native field", () => {
    const html = render(
      <form>
        <PasswordInput {...labels} id="password" />
      </form>,
    );
    expect(first(html, "input").attributes).toMatchObject({ id: "password", type: "password" });
    const toggle = first(html, "button").attributes;
    expect(toggle).toMatchObject({
      type: "button",
      "aria-controls": "password",
      "aria-label": labels.showLabel,
      "aria-pressed": "false",
    });
    expect(String(toggle.class).split(" ")).toEqual(
      expect.arrayContaining([
        "size-10",
        "after:-inset-0.5",
        "focus-visible:outline-ring",
        "enabled:hover:bg-muted",
      ]),
    );
  });

  it("reflects controlled visibility without changing field attributes or its value", () => {
    const html = render(
      <PasswordInput
        {...labels}
        id="reset-password"
        name="newPassword"
        autoComplete="new-password"
        aria-invalid
        aria-describedby="hint"
        data-autofocus=""
        className="font-medium"
        required
        maxLength={1024}
        value="fixture"
        onChange={vi.fn()}
        visible
      />,
    );
    const input = first(html, "input").attributes;
    expect(input).toMatchObject({
      type: "text",
      id: "reset-password",
      name: "newPassword",
      autoComplete: "new-password",
      "aria-invalid": "true",
      "aria-describedby": "hint",
      "data-autofocus": "",
      required: true,
      maxLength: "1024",
      value: "fixture",
    });
    expect(String(input.class).split(" ")).toEqual(
      expect.arrayContaining(["pe-12", "font-medium"]),
    );
    expect(first(html, "button").attributes).toMatchObject({
      "aria-label": labels.hideLabel,
      "aria-pressed": "true",
    });
  });

  it("pairs unique generated ids and disables the toggle when its input is disabled", () => {
    const html = render(
      <>
        <PasswordInput {...labels} disabled defaultValue="fixture" />
        <PasswordInput {...labels} />
      </>,
    );
    const ids = tags(html, "input").map(({ attributes }) => attributes.id);
    expect(ids.every(Boolean)).toBe(true);
    expect(new Set(ids).size).toBe(2);
    expect(tags(html, "button").map(({ attributes }) => attributes["aria-controls"])).toEqual(ids);
    expect(first(html, "input").attributes).toMatchObject({ disabled: true, value: "fixture" });
    expect(first(html, "button").attributes.disabled).toBe(true);
  });

  it("defaults to no autocorrection, hides the native Edge reveal and keeps the toggle hidden before hydration", () => {
    const html = render(<PasswordInput {...labels} id="password" />);
    const input = first(html, "input").attributes;
    expect(input).toMatchObject({
      autoCapitalize: "none",
      autoCorrect: "off",
      spellCheck: "false",
    });
    expect(String(input.class).split(" ")).toContain("[&::-ms-reveal]:hidden");
    expect(first(html, "button").attributes).toHaveProperty("hidden");
    const overridden = render(<PasswordInput {...labels} id="password" autoCapitalize="off" />);
    expect(first(overridden, "input").attributes.autoCapitalize).toBe("off");
  });
});
