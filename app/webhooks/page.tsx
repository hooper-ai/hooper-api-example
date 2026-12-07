import { publicConfig } from "@/lib/env";
import { WebhooksClient } from "./WebhooksClient";

export const dynamic = "force-dynamic";

export default function WebhooksPage() {
  return <WebhooksClient config={publicConfig()} />;
}
