import { useLingui } from "@lingui/react/macro";
import { TabStack } from "@/components/tab-stack";

export default function Layout() {
  const { t } = useLingui();
  return <TabStack screen="messages" title={t`Messages`} />;
}
