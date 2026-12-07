import { useMachineId } from "@/shared/hooks/useMachineId";
import EndpointPageClient from "./endpoint/EndpointPageClient";

export default function DashboardPage() {
  const machineId = useMachineId();
  return <EndpointPageClient machineId={machineId} />;
}
