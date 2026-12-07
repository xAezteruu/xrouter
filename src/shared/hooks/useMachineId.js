// Client-side machine-id loader for the SPA. The Next server used to resolve
// getMachineId() inside async server components; in the browser those promises
// never resolve (node fs shim is empty), so pages rendered empty. The id now
// comes from GET /api/machine-id and is cached per session.
import { useEffect, useState } from "react";

let cachedMachineId = null;
let inflight = null;

function load() {
  if (cachedMachineId !== null) return Promise.resolve(cachedMachineId);
  if (!inflight) {
    inflight = fetch("/api/machine-id")
      .then((r) => (r.ok ? r.json() : {}))
      .then((d) => {
        cachedMachineId = d?.machineId || "";
        return cachedMachineId;
      })
      .catch(() => {
        cachedMachineId = "";
        return cachedMachineId;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

export function useMachineId() {
  const [machineId, setMachineId] = useState(cachedMachineId !== null ? cachedMachineId : "");
  useEffect(() => {
    let alive = true;
    load().then((id) => {
      if (alive) setMachineId(id);
    });
    return () => {
      alive = false;
    };
  }, []);
  return machineId;
}
