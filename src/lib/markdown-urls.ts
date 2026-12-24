import { defaultUrlTransform } from "react-markdown";

import { elementIdFromHref } from "@/lib/types";

/**
 * The `urlTransform` for Markdown whose links between pages should work.
 * react-markdown's default blanks every scheme it does not know, `cf://`
 * included, so valid page links pass and the default judges the rest.
 */
export function pageUrlTransform(url: string): string {
  return elementIdFromHref(url) ? url : defaultUrlTransform(url);
}
