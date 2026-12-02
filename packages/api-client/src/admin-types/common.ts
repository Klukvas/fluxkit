/** Any JSON value. The API validates attribute values and attribute validation rules against the attribute's input type. */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type JsonObject = Record<string, JsonValue>;

/** Translated text: locale code to text. The default locale is required where the API says so. */
export type LocalizedText = Record<string, string>;

/** A page of a list: `total` counts all matches, `limit` and `offset` echo the applied paging. */
export interface Paginated<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}
