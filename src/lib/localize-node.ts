import { Children, cloneElement, createElement, Fragment, isValidElement, type ReactNode } from "react";

type LocalizableProps = {
  children?: ReactNode;
  "aria-label"?: string;
  placeholder?: string;
  title?: string;
  translate?: string;
};

/**
 * Localizes literal interface copy in host elements while leaving component
 * boundaries, values, identifiers, and tenant-authored content untouched.
 */
export function localizeNode(node: ReactNode, t: (message: string) => string): ReactNode {
  if (typeof node === "string") return t(node);
  if (Array.isArray(node)) return Children.map(node, child => localizeNode(child, t));
  if (!isValidElement<LocalizableProps>(node)) return node;
  if (node.props.translate === "no") return node;
  if (node.type === Fragment) {
    return createElement(Fragment, { key: node.key ?? undefined }, localizeNode(node.props.children, t));
  }
  if (typeof node.type !== "string") return node;
  if (node.type === "code" || node.type === "pre") return node;
  const props: LocalizableProps = {};
  for (const attribute of ["aria-label", "placeholder", "title"] as const) {
    const value = node.props[attribute];
    if (value) props[attribute] = t(value);
  }
  if (node.props.children === undefined) return Object.keys(props).length ? cloneElement(node, props) : node;
  return cloneElement(node, props, localizeNode(node.props.children, t));
}
