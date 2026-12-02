import { describe, expect, it } from "vitest";
import { messagesByLocale } from "../messages";
import {
  editPhone,
  normalizePhoneEntry,
  restorePhoneFieldText,
  phoneFieldNumber,
  phoneFieldDisplay,
  phoneFieldText,
  phonePlaceholder,
  checkPhone,
  phoneFailure,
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
