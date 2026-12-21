import type { MDXComponents } from "mdx/types.js";
import defaultMdxComponents from "fumadocs-ui/mdx";

export function getMDXComponents(components: MDXComponents = {}): MDXComponents {
  return {
    ...defaultMdxComponents,
    ...components,
  };
}
