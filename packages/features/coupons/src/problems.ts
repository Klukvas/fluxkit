import { ProblemException, type FieldError } from "@fluxkit/api-kit";
import type { z } from "zod";

/*
 * The 400 problems of the coupon store routes, through the kit's `ProblemException` (ADR 0049), with the field error
 * codes the API's own request validation uses (as the blog's). Never echoes the submitted code.
 */

export function validationFailed(errors: readonly FieldError[]): ProblemException {
  return new ProblemException({
    code: "validation_failed",
    detail: "The request is not valid. See errors for the fields to fix.",
    errors,
  });
}

/** Zod issues as `errors[]`: `required`, `invalid_type`, `unknown_field`, `too_small`, `too_big`, else `invalid`. */
function fieldErrors(error: z.ZodError, input: unknown): FieldError[] {
  const present = (path: readonly PropertyKey[]): boolean => {
    let current: unknown = input;
    for (const segment of path) {
      if (typeof current !== "object" || current === null) return false;
      current = (current as Record<PropertyKey, unknown>)[segment];
    }
    return current !== undefined;
  };
  const pathOf = (segments: readonly PropertyKey[]) => segments.map(String).join(".");
  return error.issues.flatMap((issue): FieldError[] => {
    switch (issue.code) {
      case "invalid_type":
        return [
          {
            path: pathOf(issue.path),
            code: present(issue.path) ? "invalid_type" : "required",
            message: issue.message,
          },
        ];
      case "unrecognized_keys":
        return issue.keys.map((key) => ({
          path: pathOf([...issue.path, key]),
          code: "unknown_field",
        }));
      case "too_small":
      case "too_big":
        return [{ path: pathOf(issue.path), code: issue.code, message: issue.message }];
      default:
        return [{ path: pathOf(issue.path), code: "invalid", message: issue.message }];
    }
  });
}

/** Parses a request part with `schema`, or throws `400 validation_failed` with one error per issue. */
export function parseRequest<TSchema extends z.ZodType>(
  schema: TSchema,
  input: unknown,
): z.output<TSchema> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw validationFailed(fieldErrors(result.error, input));
  }
  return result.data;
}
