import { publicConfig } from "@/lib/env";
import { SubmitClient } from "./SubmitClient";

export const dynamic = "force-dynamic";

export default function SubmitPage() {
  return <SubmitClient config={publicConfig()} />;
}
