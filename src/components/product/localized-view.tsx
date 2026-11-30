import { Fragment, type ReactNode } from "react";
import { useLocale } from "@/providers/locale";
import { localizeNode } from "@/lib/localize-node";

export function LocalizedView({ children }: { children: ReactNode }) {
  const { t } = useLocale();
  return <Fragment>{localizeNode(children, t)}</Fragment>;
}
