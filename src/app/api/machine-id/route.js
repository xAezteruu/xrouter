"use server";

import { NextResponse } from "@/shims/nextServer.js";
import { getConsistentMachineId } from "@/shared/utils/machineId";

// SPA counterpart of the async server components' getMachineId() call:
// dashboard/endpoint/cli-tools pages fetch this instead of awaiting the
// node-only helper in the browser.
export async function GET() {
  try {
    const machineId = await getConsistentMachineId();
    return NextResponse.json({ machineId });
  } catch (error) {
    return NextResponse.json(
      { error: error?.message || "Failed to read machine id" },
      { status: 500 }
    );
  }
}
