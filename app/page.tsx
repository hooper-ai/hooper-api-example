import { publicConfig } from "@/lib/env";
import { SetupClient } from "./SetupClient";

export const dynamic = "force-dynamic";

export default function SetupPage() {
  return <SetupClient config={publicConfig()} />;
}
