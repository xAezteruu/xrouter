import { notFound, useParams } from "next/navigation";
import { CLI_TOOLS } from "@/shared/constants/cliTools";
import { useMachineId } from "@/shared/hooks/useMachineId";
import ToolDetailClient from "./ToolDetailClient";

export default function ToolDetailPage() {
  // The SPA router renders pages without props; dynamic segments come from
  // the react-router-backed useParams shim.
  const { toolId } = useParams() || {};
  const machineId = useMachineId();
  if (!CLI_TOOLS[toolId]) notFound();
  return <ToolDetailClient toolId={toolId} machineId={machineId} />;
}
