import { useMachineId } from "@/shared/hooks/useMachineId";
import EndpointPageClient from "./EndpointPageClient";

export default function EndpointPage() {
  const machineId = useMachineId();
  return <EndpointPageClient machineId={machineId} />;
}
