import { fieldErrors } from "@terminus/client";

/**
 * The API's validation problem with one form field (or the first of several), in Chinese, shown under the field.
 * `name` is the input's path as the API names it, e.g. "title" or "location.url".
 */
export function FieldError({ error, name }: { error: unknown; name: string | string[] }) {
  const errors = fieldErrors(error);
  const text = (Array.isArray(name) ? name : [name]).map((n) => errors[n]).find(Boolean);
  return text ? <p className="text-meta text-destructive">{text}</p> : null;
}
