import type { ComponentProps } from "react";
import type { MDXComponents } from "mdx/types";

import { Accordion, Accordions } from "fumadocs-ui/components/accordion";
import { CodeBlock, Pre } from "fumadocs-ui/components/codeblock";
import { Step, Steps } from "fumadocs-ui/components/steps";
import { Tab, Tabs } from "fumadocs-ui/components/tabs";
import { TypeTable } from "fumadocs-ui/components/type-table";
import defaultMdxComponents from "fumadocs-ui/mdx";

import { DeployToCloudflare } from "@/components/deploy-to-cloudflare";

type PreProps = ComponentProps<"pre"> & { "data-code-label"?: string };

/**
 * Fumadocs' code block, with its scrollable `role="region"` viewport named after the block
 * (`data-code-label`, set by `lib/rehype-a11y.ts`) so a page's code regions are distinct.
 */
function LabelledPre({ "data-code-label": label, ref: _ref, ...props }: PreProps) {
  return (
    <CodeBlock {...props} viewportProps={label ? { "aria-label": label } : undefined}>
      <Pre>{props.children}</Pre>
    </CodeBlock>
  );
}

/**
 * What every MDX page can use without an import: Fumadocs' defaults (Cards, Callout, …), the
 * layout components the docs style guide calls for (Steps, Tabs, Accordions, TypeTable), and the
 * site's own labelled code block and `<DeployToCloudflare />`. A page that imports one of these
 * itself still works; its import wins.
 */
export function getMDXComponents(components?: MDXComponents): MDXComponents {
  return {
    ...defaultMdxComponents,
    pre: LabelledPre,
    Accordion,
    Accordions,
    Step,
    Steps,
    Tab,
    Tabs,
    TypeTable,
    DeployToCloudflare,
    ...components,
  };
}
