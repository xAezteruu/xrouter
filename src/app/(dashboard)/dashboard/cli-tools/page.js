import { useMachineId } from "@/shared/hooks/useMachineId";
import CLIToolsPageClient from "./CLIToolsPageClient";
export default function CLIToolsPage() {
  const machineId = useMachineId();
  return <CLIToolsPageClient machineId={machineId} />;
  return <CLIToolsPageClient />;
}
