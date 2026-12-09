import type { CountryCode } from "libphonenumber-js/min";
import { describe, expect, it } from "vitest";
import { messagesByLocale } from "../messages";
import {
  editPhone,
  editPhoneEntry,
  phoneCountryOf,
  phoneNationalText,
  phoneValueOf,
  phoneCountryOptions,
  remaskPhoneNationalText,
  normalizePhoneEntry,
  restorePhoneFieldText,
  phoneFieldNumber,
  phoneFieldDisplay,
  phoneFieldText,
  phonePlaceholder,
  checkPhone,
  phoneFailure,
  storedPhoneDisplay,
} from "./phone";

const { uk, en } = messagesByLocale;

describe("checkout phone (libphonenumber-js, min metadata)", () => {
  it("sends E.164 for a national or an international Ukrainian number", () => {
    expect(checkPhone("050 123 4567", "UA")).toEqual({ ok: true, e164: "+380501234567" });
    expect(checkPhone("+380 50 123 4567", "UA")).toEqual({ ok: true, e164: "+380501234567" });
    expect(checkPhone(" (050) 123-45-67 ", "UA")).toEqual({ ok: true, e164: "+380501234567" });
  });

  it("reads a + number of another country as that country's", () => {
    expect(checkPhone("+48 512 345 678", "UA")).toEqual({ ok: true, e164: "+48512345678" });
  });

  it("refuses a number that is too short, too long or not a number, with the reason", () => {
    expect(checkPhone("050 12", "UA")).toEqual({ ok: false, problem: "too_short" });
    expect(checkPhone("050 123 4567 89", "UA")).toEqual({ ok: false, problem: "too_long" });
    expect(checkPhone("phone", "UA")).toEqual({ ok: false, problem: "invalid" });
    expect(checkPhone("+999 123 456 789", "UA")).toEqual({ ok: false, problem: "invalid" });
  });

  it("produces only numbers the API accepts (core normalizePhone: optional +, 7 to 15 digits)", () => {
    for (const text of ["050 123 4567", "+380 44 123 4567", "+48 512 345 678", "+1 415 555 2671"]) {
      const result = checkPhone(text, "UA");
      expect(result.ok, text).toBe(true);
      if (result.ok) expect(result.e164).toMatch(/^\+[0-9]{7,15}$/);
    }
  });

  it("marks the phone field with a friendly text in both languages", () => {
    for (const problem of ["too_short", "too_long", "invalid"] as const) {
      const failure = phoneFailure("phone", problem);
      expect(failure.fieldErrors).toEqual([
        { path: "phone", code: problem, messageKey: `checkout.field.phone.error.${problem}` },
      ]);
      const key = `checkout.field.phone.error.${problem}`;
      expect((uk as Record<string, string>)[key], key).toBeTruthy();
      expect((en as Record<string, string>)[key], key).toBeTruthy();
    }
  });
});

describe("shared phone field", () => {
  it.each([
    ["", ""],
    ["050 123 4567", "(50) 123-45-67"],
    ["+380 50 123 4567", "(50) 123-45-67"],
    ["380501234567", "(50) 123-45-67"],
    ["(50) 123-45-67", "(50) 123-45-67"],
    ["050 12", "(50) 12"],
    ["+48 512 345 678", "+48 512 345 678"],
    ["050 123 4567 89", "050 123 4567 89"],
    ["+380 50123456789", "+380 50123456789"],
    ["38050123456789", "38050123456789"],
    ["50123456789", "50123456789"],
  ])("restores %s only when formatting keeps every significant digit", (raw, expected) => {
    expect(restorePhoneFieldText(raw, "UA")).toBe(expected);
    expect(restorePhoneFieldText(expected, "UA")).toBe(expected);
  });

  it.each([
    "+380 50 123 45 67",
    "+380501234567",
    "380501234567",
    "0501234567",
    "050 123-45-67",
    "(050) 123 45 67",
    "501234567",
    "050\u00a0123.45.67",
  ])("normalizes the full entry %s", (raw) => {
    expect(normalizePhoneEntry(raw, "UA")).toBe("(50) 123-45-67");
  });

  it.each([
    ["+48 512 345 678", "+48 512 345 678"],
    ["+44 7700 900123", "+44 7700 900123"],
    ["+", "+"],
    ["", ""],
    ["50123456789", "(50) 123-45-67"],
  ])("preserves international/empty entries and caps national entries: %s", (raw, expected) => {
    expect(normalizePhoneEntry(raw, "UA")).toBe(expected);
  });

  function type(text: string): { text: string; caret: number } {
    return [...text].reduce(
      (state, character) =>
        editPhone(
          {
            previous: state.text,
            next: state.text.slice(0, state.caret) + character + state.text.slice(state.caret),
            caret: state.caret + 1,
            inputType: "insertText",
          },
          "UA",
        ),
      { text: "", caret: 0 },
    );
  }

  it("drops the trunk prefix while typing; only full entries strip a bare calling code", () => {
    expect(type("0501234567").text).toBe("(50) 123-45-67");
    expect(normalizePhoneEntry("380501234567", "UA")).toBe("(50) 123-45-67");
    expect(type("380501234567").text).toBe("(38) 050-12-34");
  });

  it.each([
    ["(50) 123-45-6", "(50) 1923-45-6", 7, "insertText", "(50) 192-34-56", 7],
    ["(50) 123-45-67", "(50) 13-45-67", 6, "deleteContentBackward", "(50) 134-56-7", 6],
    ["(50) 123-45-67", "(50) 13-45-67", 6, "deleteContentForward", "(50) 134-56-7", 6],
    ["(50) 123-45-67", "(50 123-45-67", 3, "deleteContentBackward", "(51) 234-56-7", 2],
    ["(50) 123-45-67", "(50)123-45-67", 4, "deleteContentBackward", "(51) 234-56-7", 2],
    ["(50) 123-45-67", "(50) 12345-67", 8, "deleteContentBackward", "(50) 124-56-7", 7],
    ["(50) 123-45-67", "(50)123-45-67", 4, "deleteContentForward", "(50) 234-56-7", 3],
    ["(50) 123-45-67", "(50) 12345-67", 8, "deleteContentForward", "(50) 123-56-7", 8],
    ["(50) 123-45-67", "(50)123-45-67", 4, undefined, "(51) 234-56-7", 2],
    ["(50) 123-45-67", "7", 1, "insertText", "(7", 2],
    ["(50) 123-45-67", "(50) 199923-45-67", 9, "insertFromPaste", "(50) 199-92-34", 10],
    ["(50) 123-45-67", "(50) 123-45-679", 14, "insertText", "(50) 123-45-67", 14],
  ])(
    "anchors edits to digits: %s -> %s (%s, %s)",
    (previous, next, caret, inputType, text, expectedCaret) => {
      expect(editPhone({ previous, next, caret, inputType }, "UA")).toEqual({
        text,
        caret: expectedCaret,
      });
    },
  );

  it.each(["insertFromPaste", "insertFromDrop", "insertReplacementText", undefined])(
    "normalizes full replacements (%s)",
    (inputType) => {
      expect(
        editPhone({ previous: "(50) 123", next: "0501234567", caret: 10, inputType }, "UA"),
      ).toEqual({ text: "(50) 123-45-67", caret: 14 });
    },
  );

  it("accepts old-browser multi-digit insertions and empty national entry", () => {
    expect(editPhone({ previous: "", next: "0501234567", caret: 10 }, "UA").text).toBe(
      "(50) 123-45-67",
    );
    expect(
      editPhone({ previous: "(5", next: "", caret: 0, inputType: "deleteContentBackward" }, "UA"),
    ).toEqual({ text: "", caret: 0 });
  });

  it("starts international entry at any plus, keeping only the following digits", () => {
    expect(
      editPhone(
        { previous: "(50) 123", next: "+(50) 123", caret: 1, inputType: "insertText" },
        "UA",
      ).text,
    ).toBe("+501 23");
    expect(
      editPhone(
        { previous: "(50) 123", next: "(50) +123", caret: 6, inputType: "insertText" },
        "UA",
      ).text,
    ).toBe("+1 23");
    expect(type("+447700900123").text).toBe("+44 7700 900123");
    expect(type("+380501234567")).toEqual({ text: "(50) 123-45-67", caret: 14 });
    expect(
      editPhone({ previous: "+", next: "", caret: 0, inputType: "deleteContentBackward" }, "UA"),
    ).toEqual({ text: "", caret: 0 });
  });

  it("keeps the international caret in the middle", () => {
    expect(
      editPhone(
        { previous: "+44 7700 90012", next: "+44 7700 900132", caret: 13, inputType: "insertText" },
        "UA",
      ),
    ).toEqual({ text: "+44 7700 900132", caret: 13 });
  });

  it.each([
    ["(50) 12", "too_short"],
    ["(50) 123-45-6789", "too_long"],
    ["(00) 000-00-00", "invalid"],
    ["+44 770", "too_short"],
    ["+44 7700 90012345", "too_long"],
    ["+999 123456789", "invalid"],
  ])("validates the submission string %s", (text, problem) => {
    expect(checkPhone(phoneFieldNumber(text, "UA"), "UA")).toEqual({ ok: false, problem });
  });

  it("submits the same E.164 as existing validation, and leaves empty optional entry empty", () => {
    expect(phoneFieldNumber("", "UA")).toBe("");
    for (const raw of ["0501234567", "+380501234567", "+48 512 345 678", "+1 202-555-0100"]) {
      expect(checkPhone(raw, "UA").ok).toBe(true);
      expect(checkPhone(phoneFieldNumber(normalizePhoneEntry(raw, "UA"), "UA"), "UA")).toEqual(
        checkPhone(raw, "UA"),
      );
    }
  });

  it.each([
    ["+380501234567", "(50) 123-45-67"],
    ["0501234567", "(50) 123-45-67"],
    ["380501234567", "(50) 123-45-67"],
    ["+44 7700 900123", "+44 7700 900123"],
    ["garbage", "garbage"],
    ["12garbage", "12garbage"],
  ])("shows stored values without throwing: %s", (raw, expected) => {
    expect(phoneFieldText(raw, "UA")).toBe(expected);
  });

  it("uses library formatting for PL and library trunk stripping for a fallback country", () => {
    expect(normalizePhoneEntry("512345678", "PL")).toBe("512 345 678");
    expect(normalizePhoneEntry("+48512345678", "PL")).toBe("512 345 678");
    expect(normalizePhoneEntry("48512345678", "PL")).toBe("512 345 678");
    expect(normalizePhoneEntry("07700900123", "GB")).toBe("7700900123");
    expect(phoneFieldNumber(normalizePhoneEntry("07700900123", "GB"), "GB")).toBe("+447700900123");
    expect(normalizePhoneEntry("5123456789012345", "PL")).toBe("5123456789012345");
    expect(phonePlaceholder("PL")).toBe("");
    expect(phonePlaceholder("UA")).toBe("(__) ___-__-__");
  });
});

describe("phone field QA regressions", () => {
  it.each([0, 14])("normalizes wholesale insertText without select at %s", (start) => {
    expect(
      editPhone(
        {
          previous: "(50) 123-45-67",
          next: "380671234567",
          caret: 12,
          inputType: "insertText",
          selection: { value: "(50) 123-45-67", start, end: start },
        },
        "UA",
      ),
    ).toEqual({ text: "(67) 123-45-67", caret: 14 });
    expect(
      editPhone(
        {
          previous: "+44 7700 900123",
          next: "0501234563",
          caret: 10,
          inputType: "insertText",
          selection: { value: "+44 7700 900123", start, end: start },
        },
        "UA",
      ),
    ).toEqual({ text: "(50) 123-45-63", caret: 14 });
  });

  it("keeps the digit anchor for partial insertReplacementText with selection", () => {
    expect(
      editPhone(
        {
          previous: "(50) 123-45-67",
          next: "(50) 193-45-67",
          caret: 7,
          inputType: "insertReplacementText",
          selection: { value: "(50) 123-45-67", start: 6, end: 7 },
        },
        "UA",
      ),
    ).toEqual({ text: "(50) 193-45-67", caret: 7 });
  });

  it.each(["０５０１２３４５６７", "＋３８０５０１２３４５６７"])(
    "normalizes full-width digits and plus when typed or pasted: %s",
    (next) => {
      expect(typeFullWidth(next)).toBe("(50) 123-45-67");
      expect(normalizePhoneEntry(next, "UA")).toBe("(50) 123-45-67");
      expect(checkPhone(next, "UA")).toEqual({ ok: true, e164: "+380501234567" });
      expect(
        editPhone({ previous: "", next, caret: next.length, inputType: "insertFromPaste" }, "UA"),
      ).toEqual({ text: "(50) 123-45-67", caret: 14 });
    },
  );

  it("normalizes full-width characters before reading stored and submitted plus signs", () => {
    expect(phoneFieldNumber("(５０) １２３-４５-６７", "UA")).toBe("+380501234567");
    expect(phoneFieldNumber("＋４４７７００９００１２３", "UA")).toBe("+447700900123");
    expect(phoneFieldText("＋３８０５０１２３４５６７", "UA")).toBe("(50) 123-45-67");
    expect(normalizePhoneEntry("＋４４７７００９００１２３", "UA")).toBe("+44 7700 900123");
  });

  it("anchors a full-width composition insertion to its digit", () => {
    expect(
      editPhone(
        {
          previous: "(50) 123-45-67",
          next: "(50) 1９3-45-67",
          caret: 7,
          inputType: "insertFromComposition",
          selection: { value: "(50) 123-45-67", start: 6, end: 7 },
        },
        "UA",
      ),
    ).toEqual({ text: "(50) 193-45-67", caret: 7 });
  });

  function typeFullWidth(text: string): string {
    return [...text].reduce(
      (state, character) =>
        editPhone(
          {
            previous: state.text,
            next: state.text.slice(0, state.caret) + character + state.text.slice(state.caret),
            caret: state.caret + 1,
            inputType: "insertText",
          },
          "UA",
        ),
      { text: "", caret: 0 },
    ).text;
  }

  it("ignores a stale selection snapshot after a programmatic value change", () => {
    const edit = {
      previous: "(38) 012-34-56",
      next: "(38) 012-34-5678",
      caret: 16,
      inputType: "insertFromPaste",
      selection: { value: "+44 7700 900123", start: 0, end: 14 },
    };
    expect(editPhone(edit, "UA")).toEqual({ text: "(38) 012-34-56", caret: 14 });
  });

  it("keeps multi-character insertText replacement literal at a partial selection", () => {
    expect(
      editPhone(
        {
          previous: "(38) 012-34-56",
          next: "(05) 012-34-56",
          caret: 3,
          inputType: "insertText",
          selection: { value: "(38) 012-34-56", start: 1, end: 3 },
        },
        "UA",
      ),
    ).toEqual({ text: "(05) 012-34-56", caret: 3 });
  });
  it.each([
    ["(50) 123-45-67", "380671234567", "insertFromPaste", "(67) 123-45-67"],
    ["(50) 123-45-67", "380501234567", "insertFromPaste", "(50) 123-45-67"],
    ["+44 7700 900123", "0501234563", undefined, "(50) 123-45-63"],
    ["(50) 123-45-67", "0501234567", "insertText", "(50) 123-45-67"],
  ])(
    "normalizes select-all replacement despite shared text (%s -> %s)",
    (previous, next, inputType, text) => {
      const edit = {
        previous,
        next,
        caret: next.length,
        inputType,
        selection: { value: previous, start: 0, end: previous.length },
      };
      expect(editPhone(edit, "UA")).toEqual({ text, caret: text.length });
    },
  );

  it.each([undefined, "insertReplacementText"])(
    "normalizes explicit autofill despite a collapsed prior selection (%s)",
    (inputType) => {
      const edit = {
        previous: "+44 7700 900123",
        next: "0501234563",
        caret: 10,
        inputType,
        selection: { value: "+44 7700 900123", start: 14, end: 14 },
      };
      expect(editPhone(edit, "UA")).toEqual({ text: "(50) 123-45-63", caret: 14 });
    },
  );

  it.each(["deleteContentBackward", "deleteContentForward"])(
    "keeps every digit when the first hyphen was selected (%s)",
    (inputType) => {
      const edit = {
        previous: "(50) 123-45-67",
        next: "(50) 12345-67",
        caret: 8,
        inputType,
        selection: { value: "(50) 123-45-67", start: 8, end: 9 },
      };
      expect(editPhone(edit, "UA")).toEqual({ text: "(50) 123-45-67", caret: 8 });
    },
  );

  it.each([
    ["deleteContentBackward", 9, "(50) 124-56-7", 7],
    ["deleteContentForward", 8, "(50) 123-56-7", 8],
    [undefined, 9, "(50) 123-45-67", 8],
  ])(
    "deletes a neighbouring digit only for a collapsed directional deletion (%s)",
    (inputType, start, text, caret) => {
      expect(
        editPhone(
          {
            previous: "(50) 123-45-67",
            next: "(50) 12345-67",
            caret: 8,
            inputType,
            selection: { value: "(50) 123-45-67", start, end: start },
          },
          "UA",
        ),
      ).toEqual({ text, caret });
    },
  );

  it.each(["insertFromPaste", "insertFromDrop"])(
    "keeps partial insertions literal with a recorded selection (%s)",
    (inputType) => {
      expect(
        editPhone(
          {
            previous: "(38) 012-34-56",
            next: "(38) 012-34-5678",
            caret: 16,
            inputType,
            selection: { value: "(38) 012-34-56", start: 14, end: 14 },
          },
          "UA",
        ),
      ).toEqual({ text: "(38) 012-34-56", caret: 14 });
      expect(
        editPhone(
          {
            previous: "+44 7700 900123",
            next: "+44 7700 900193",
            caret: 13,
            inputType,
            selection: { value: "+44 7700 900123", start: 12, end: 13 },
          },
          "UA",
        ),
      ).toEqual({ text: "+44 7700 900193", caret: 13 });
    },
  );

  it.each([
    ["+38050123456789", "+380 50123456789"],
    ["+38050", "+380 50"],
    ["+38050 ext. 89", "+38050 ext. 89"],
  ])("preserves every digit of an invalid stored international number: %s", (stored, expected) => {
    const text = phoneFieldText(stored, "UA");
    expect(text).toBe(expected);
    expect(text.startsWith("+")).toBe(true);
    expect(text.replace(/\D/g, "")).toBe(stored.replace(/\D/g, ""));
    expect(checkPhone(phoneFieldNumber(text, "UA"), "UA").ok).toBe(false);
  });

  it.each(["050123456789", "12garbage", "garbage"])(
    "keeps an invalid stored national value unchanged: %s",
    (stored) => expect(phoneFieldText(stored, "UA")).toBe(stored),
  );

  it.each(["insertFromPaste", "insertFromDrop", "insertReplacementText", undefined])(
    "keeps existing calling-code-like digits on a partial end insertion (%s)",
    (inputType) => {
      expect(
        editPhone(
          { previous: "(38) 012-34-56", next: "(38) 012-34-5678", caret: 16, inputType },
          "UA",
        ),
      ).toEqual({ text: "(38) 012-34-56", caret: 14 });
    },
  );

  it("keeps existing digits when one digit is pasted at the national end", () => {
    expect(
      editPhone(
        {
          previous: "(38) 012-34-56",
          next: "(38) 012-34-567",
          caret: 15,
          inputType: "insertFromPaste",
        },
        "UA",
      ),
    ).toEqual({ text: "(38) 012-34-56", caret: 14 });
  });

  it.each(["deleteByCut", "deleteByDrag", "historyUndo"])(
    "keeps every digit when only a separator is removed (%s)",
    (inputType) => {
      expect(
        editPhone({ previous: "(50) 123-45-67", next: "(50) 12345-67", caret: 8, inputType }, "UA"),
      ).toEqual({ text: "(50) 123-45-67", caret: 8 });
    },
  );

  it.each(["deleteContentBackward", "deleteContentForward", undefined])(
    "keeps every digit when several separators are removed (%s)",
    (inputType) => {
      expect(
        editPhone({ previous: "(50) 123-45-67", next: "(50123-45-67", caret: 3, inputType }, "UA"),
      ).toEqual({ text: "(50) 123-45-67", caret: 3 });
    },
  );

  it.each(["insertFromPaste", "insertFromDrop", "insertReplacementText"])(
    "anchors a partial international replacement after its inserted digit (%s)",
    (inputType) => {
      expect(
        editPhone(
          { previous: "+44 7700 900123", next: "+44 7700 900193", caret: 13, inputType },
          "UA",
        ),
      ).toEqual({ text: "+44 7700 900193", caret: 13 });
    },
  );
});

it("normalizes full national replacements of an international entry", () => {
  for (const inputType of ["insertFromPaste", "insertReplacementText", undefined]) {
    expect(
      editPhone({ previous: "+1 202 555 0100", next: "0501234567", caret: 10, inputType }, "UA"),
    ).toEqual({ text: "(50) 123-45-67", caret: 14 });
  }
  expect(
    editPhone(
      {
        previous: "+1 202 555 0100",
        next: "1 202 555 0100",
        caret: 0,
        inputType: "deleteContentForward",
      },
      "UA",
    ),
  ).toEqual({ text: "", caret: 0 });
});

it("does not reinterpret a calling code pasted before the first national digit", () => {
  expect(
    editPhone(
      {
        previous: "(50) 123-45-67",
        next: "(38050) 123-45-67",
        caret: 4,
        inputType: "insertFromPaste",
      },
      "UA",
    ),
  ).toEqual({ text: "(38) 050-12-34", caret: 6 });
});

it("anchors a newly typed international marker even when national digits follow it", () => {
  expect(
    editPhone({ previous: "(50) 123", next: "+(50) 123", caret: 1, inputType: "insertText" }, "UA"),
  ).toEqual({ text: "+501 23", caret: 1 });
  expect(
    editPhone({ previous: "(50) 123", next: "(50) +123", caret: 6, inputType: "insertText" }, "UA"),
  ).toEqual({ text: "+1 23", caret: 1 });
  expect(
    editPhone({ previous: "(38) 0", next: "+(38) 0", caret: 1, inputType: "insertText" }, "UA"),
  ).toEqual({ text: "+380", caret: 1 });
});

describe("phone field summary", () => {
  it.each([
    ["(50) 123-45-67", "UA", "+380 (50) 123-45-67"],
    ["+44 7700 900123", "UA", "+44 7700 900123"],
    ["", "UA", ""],
    ["(50) 12", "UA", "+380 (50) 12"],
    ["7700 900123", "GB", "+44 7700 900123"],
  ] as const)("shows %s with its calling code", (text, country, expected) => {
    expect(phoneFieldDisplay(text, country)).toBe(expected);
  });
});

describe("phone country picker", () => {
  it("keeps the significant leading 8 when pasting an international RU number", () => {
    const result = editPhoneEntry(
      { previous: "", next: "+78005553535", caret: 12, inputType: "insertFromPaste" },
      "RU",
      "UA",
    );
    expect(result.country).toBe("RU");
    expect(result.nationalText.replace(/\D/g, "")).toBe("8005553535");
    expect(result.caret).toBe(result.nationalText.length);
    expect(checkPhone(phoneFieldNumber(result.nationalText, "RU"), "RU")).toEqual({
      ok: true,
      e164: "+78005553535",
    });
  });

  it("keeps the significant leading 8 when editing the last digit of a stored RU number", () => {
    const stored = "+78005553535";
    const previous = phoneNationalText(stored, "RU", "UA");
    expect(previous.replace(/\D/g, "")).toBe("8005553535");
    const next = previous.slice(0, -1) + "6";
    const result = editPhoneEntry(
      {
        previous,
        next,
        caret: next.length,
        inputType: "insertText",
        selection: { value: previous, start: previous.length - 1, end: previous.length },
      },
      "RU",
      "UA",
    );
    expect(result.nationalText.replace(/\D/g, "")).toBe("8005553536");
    expect(checkPhone(phoneFieldNumber(result.nationalText, "RU"), "RU")).toEqual({
      ok: true,
      e164: "+78005553536",
    });
  });

  it.each(["+78005553535", "0078005553535"])(
    "keeps significant RU digits from international source %s through restoration and re-masking",
    (next) => {
      const result = editPhoneEntry(
        { previous: "", next, caret: next.length, inputType: "insertFromPaste" },
        "RU",
        "UA",
      );
      const text = result.nationalText;
      expect(result.country).toBe("RU");
      expect(text.replace(/\D/g, "")).toBe("8005553535");
      expect(restorePhoneFieldText(text, "RU")).toBe(text);
      expect(remaskPhoneNationalText(text, "RU")).toBe(text);
      expect(phoneNationalText(phoneValueOf(text, "RU", "UA"), "RU", "UA")).toBe(text);
      expect(phoneFieldText("+78005553535", "RU")).toBe(text);
    },
  );

  it.each([
    ["RU", "88005553535", "8005553535", "+78005553535"],
    ["RU", "89161234567", "9161234567", "+79161234567"],
    ["KZ", "87011234567", "7011234567", "+77011234567"],
    ["HU", "06201234567", "201234567", "+36201234567"],
    ["DE", "015112345678", "15112345678", "+4915112345678"],
    ["GB", "07400123456", "7400123456", "+447400123456"],
    ["US", "12025550100", "2025550100", "+12025550100"],
  ] as const)(
    "strips one decided trunk prefix while typing %s %s without adding digits or losing the end caret",
    (country, entry, national, e164) => {
      expect(checkPhone(e164, country)).toEqual({ ok: true, e164 });
      let previous = "";
      for (let index = 0; index < entry.length; index += 1) {
        const next = previous + entry[index];
        const result = editPhoneEntry(
          {
            previous,
            next,
            caret: next.length,
            inputType: "insertText",
            selection: { value: previous, start: previous.length, end: previous.length },
          },
          country,
          "UA",
        );
        const digits = result.nationalText.replace(/\D/g, "");
        expect(result.country).toBe(country);
        expect(entry.slice(0, index + 1).endsWith(digits)).toBe(true);
        if (country === "RU" && index < 10) expect(digits).toBe(entry.slice(0, index + 1));
        expect(result.caret).toBe(result.nationalText.length);
        previous = result.nationalText;
      }
      expect(previous.replace(/\D/g, "")).toBe(national);
      expect(checkPhone(phoneFieldNumber(previous, country), country)).toEqual({ ok: true, e164 });
    },
  );

  it("keeps international national digits literal even when a trunk removal would make them valid", () => {
    const previous = "+78800555353";
    const next = "+788005553535";
    const result = editPhone({ previous, next, caret: next.length, inputType: "insertText" }, "RU");
    expect(result.text.replace(/\D/g, "")).toBe("88005553535");
  });

  it("anchors a middle insertion to the same digit when the decided RU trunk prefix disappears", () => {
    expect(
      editPhoneEntry(
        {
          previous: "8800555353",
          next: "88005553553",
          caret: 10,
          inputType: "insertText",
          selection: { value: "8800555353", start: 9, end: 9 },
        },
        "RU",
        "UA",
      ),
    ).toEqual({ country: "RU", nationalText: "8005553553", caret: 9 });
  });

  it.each([
    ["CA", "6135550100", "+16135550100"],
    ["CA", "4315550100", "+14315550100"],
    ["DE", "15125550100", "+4915125550100"],
    ["PL", "48512345678", "+4848512345678"],
  ] as const)("keeps bare national %s %s in the selected country", (country, next, e164) => {
    for (const inputType of ["insertText", "insertFromPaste", "insertReplacementText", undefined]) {
      const result = editPhoneEntry(
        { previous: "", next, caret: next.length, inputType },
        country,
        "UA",
      );
      expect(result.country).toBe(country);
      expect(result.nationalText.replace(/\D/g, "")).toBe(next);
      expect(phoneFieldNumber(result.nationalText, country)).toBe(e164);
      expect(checkPhone(e164, country).ok).toBe(country !== "PL");
    }
  });

  it.each([
    ["PL", "UA", "380501234567", "UA", "501234567"],
    ["UA", "UA", "380501234567", "UA", "501234567"],
    ["UA", "PL", "48512345678", "PL", "512345678"],
    ["DE", "UA", "380501234567", "DE", "380501234567"],
    ["PL", "UA", "38050123456", "PL", "38050123456"],
    ["PL", "DE", "4915125550100", "PL", "4915125550100"],
  ] as const)(
    "limits bare-code detection in %s to shop default %s: %s",
    (country, shop, next, expected, digits) => {
      const result = editPhoneEntry(
        { previous: "", next, caret: next.length, inputType: "insertFromPaste" },
        country,
        shop,
      );
      expect(result.country).toBe(expected);
      expect(result.nationalText.replace(/\D/g, "")).toBe(digits);
      if (expected === "UA") expect(result.nationalText).toBe("(50) 123-45-67");
    },
  );

  it.each([
    ["", "UA"],
    ["(50) 123-45-67", "UA"],
    ["+380501234567", "UA"],
    ["+48512345678", "PL"],
    ["+4915112345678", "DE"],
    ["+12025550100", "US"],
    ["+14165550100", "CA"],
    ["+1", "US"],
    ["+44", "GB"],
    ["+447700900123", "GB"],
    ["+4", undefined],
  ] as const)("detects %s using parsed territory or metadata main country", (value, country) => {
    expect(phoneCountryOf(value, "UA")).toBe(country);
  });

  it.each([
    ["+48512345678", "PL", "512 345 678"],
    ["+380501234567", "UA", "(50) 123-45-67"],
    ["+38050123456789", "UA", "50123456789"],
  ] as const)("decodes stored %s without dropping digits", (value, country, text) => {
    expect(phoneNationalText(value, country, "UA")).toBe(text);
    expect(phoneCountryOf(value, "UA")).toBe(country);
  });

  it("re-masks UA -> PL -> UA, capping only to the new mask's maximum", () => {
    const polish = remaskPhoneNationalText("(50) 123-45-67", "PL");
    expect(polish).toBe("501 234 567");
    expect(remaskPhoneNationalText(polish, "UA")).toBe("(50) 123-45-67");
    expect(remaskPhoneNationalText("15112345678", "UA")).toBe("(15) 112-34-56");
    expect(remaskPhoneNationalText("15112345678", "DE")).toBe("15112345678");
  });

  it.each([
    ["+48 512 345 678", "PL", "512 345 678"],
    ["0048512345678", "PL", "512 345 678"],
    ["380501234567", "UA", "(50) 123-45-67"],
    ["050 123 45 67", "PL", "0501234567"],
    ["＋４８５１２３４５６７８", "PL", "512 345 678"],
  ] as const)("detects a full replacement of a PL field: %s", (next, country, nationalText) => {
    expect(
      editPhoneEntry(
        {
          previous: "512 345",
          next,
          caret: next.length,
          inputType: "insertFromPaste",
          selection: { value: "512 345", start: 0, end: 7 },
        },
        "PL",
        "UA",
      ),
    ).toEqual({ country, nationalText, caret: nationalText.length });
  });

  it("strips a national trunk only for the selected country", () => {
    expect(
      editPhoneEntry(
        { previous: "", next: "015112345678", caret: 12, inputType: "insertFromPaste" },
        "DE",
        "UA",
      ).nationalText,
    ).toBe("15112345678");
  });

  it("keeps a full-replacement 00 calling code as unfinished international entry", () => {
    expect(
      editPhoneEntry(
        { previous: "", next: "0048", caret: 4, inputType: "insertFromPaste" },
        "UA",
        "UA",
      ),
    ).toEqual({ country: "UA", nationalText: "+48", caret: 3 });
  });

  it("keeps partial 00 paste literal and switches only after a calling code plus a national digit", () => {
    expect(
      editPhoneEntry(
        {
          previous: "512 345",
          next: "512 00345",
          caret: 6,
          inputType: "insertFromPaste",
          selection: { value: "512 345", start: 4, end: 4 },
        },
        "PL",
        "UA",
      ),
    ).toEqual({ country: "PL", nationalText: "512 003 45", caret: 6 });
    expect(
      editPhoneEntry(
        { previous: "+4", next: "+48", caret: 3, inputType: "insertText" },
        "UA",
        "UA",
      ),
    ).toEqual({ country: "UA", nationalText: "+48", caret: 3 });
    expect(
      editPhoneEntry(
        { previous: "+48", next: "+485", caret: 4, inputType: "insertText" },
        "UA",
        "UA",
      ),
    ).toEqual({ country: "PL", nationalText: "5", caret: 1 });
  });

  it.each([
    ["512 345 67", "512 9345 67", 5, "insertText", "512 934 567", 5],
    ["512 345 678", "512345 678", 3, "deleteContentBackward", "513 456 78", 2],
    ["512 345 678", "512345 678", 3, "deleteContentForward", "512 456 78", 3],
  ] as const)(
    "anchors PL edits to digits: %s -> %s",
    (previous, next, caret, inputType, nationalText, expectedCaret) => {
      expect(editPhoneEntry({ previous, next, caret, inputType }, "PL", "UA")).toEqual({
        country: "PL",
        nationalText,
        caret: expectedCaret,
      });
    },
  );

  it.each(["uk", "en"])("orders options in %s with a stable preferred head", (locale) => {
    const options = phoneCountryOptions(locale, "UA", [
      "UA",
      "PL",
      "DE",
      "US",
      "PL",
      "ZZ" as CountryCode,
    ]);
    expect(options.slice(0, 4).map((option) => option.country)).toEqual(["UA", "PL", "DE", "US"]);
    expect(new Set(options.map((option) => option.country)).size).toBe(options.length);
    expect(options.find((option) => option.country === "PL")).toMatchObject({
      dial: "+48",
      flag: "🇵🇱",
      name: locale === "uk" ? "Польща" : "Poland",
    });
    const tail = options.slice(4).map((option) => option.name);
    expect(tail).toEqual([...tail].sort(new Intl.Collator(locale).compare));
  });

  it.each([
    ["PL", "512 345 678", "+48512345678"],
    ["DE", "151 12345678", "+4915112345678"],
    ["US", "(202) 555-0100", "+12025550100"],
  ] as const)("submits selected %s as validated E.164", (country, text, e164) => {
    expect(checkPhone(e164, "UA")).toEqual({ ok: true, e164 });
    expect(checkPhone(phoneFieldNumber(phoneValueOf(text, country, "UA"), "UA"), "UA")).toEqual({
      ok: true,
      e164,
    });
    expect(phoneValueOf("", country, "UA")).toBe("");
  });
});

describe("stored phone display", () => {
  it("shows a stored number of the default country like the checkout summary", () => {
    expect(storedPhoneDisplay("+380501234567", "UA")).toBe("+380 (50) 123-45-67");
    expect(storedPhoneDisplay("+380501234567", "UA")).toBe(
      phoneFieldDisplay(phoneFieldText("+380501234567", "UA"), "UA"),
    );
  });

  it("shows another country's number in its international format", () => {
    expect(storedPhoneDisplay("+48601234567", "UA")).toBe("+48 601 234 567");
  });

  it("keeps every digit of an invalid legacy value", () => {
    const shown = storedPhoneDisplay("+3805012", "UA");
    expect(shown.replace(/\D/g, "")).toBe("3805012");
  });
});
