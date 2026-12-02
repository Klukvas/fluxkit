import { readFile } from "node:fs/promises";
import { z } from "zod";

const OPENAPI_FILE = new URL("../../../../docs/api/openapi.json", import.meta.url);
const COMPONENT_REF = /"#\/components\/schemas\//g;

interface OpenApiDocument {
  readonly components: { readonly schemas: Record<string, { description?: string }> };
}

/** TEST ONLY. The exported OpenAPI document (`pnpm openapi:export`; its freshness has its own test). */
export async function readOpenApiDocument(): Promise<OpenApiDocument> {
  return JSON.parse(await readFile(OPENAPI_FILE, "utf8")) as OpenApiDocument;
}

/**
 * TEST ONLY. A validator of one component schema of the exported OpenAPI 3.0 document, so a spec can check a real response
 * body against the published contract (`nullable`, `required` and each `additionalProperties` included). Built with
 * zod's `fromJSONSchema` (zod is already a dependency): the component refs become `definitions` refs it resolves.
 */
export async function openApiComponentValidator(name: string): Promise<z.ZodType> {
  const document = await readOpenApiDocument();
  const definitions = JSON.parse(
    JSON.stringify(document.components.schemas).replace(COMPONENT_REF, '"#/definitions/'),
  ) as Record<string, object>;
  const root = definitions[name];
  if (root === undefined) {
    throw new Error(`The OpenAPI document has no component schema ${name}`);
  }
  return z.fromJSONSchema({ ...root, definitions }, { defaultTarget: "openapi-3.0" });
}
