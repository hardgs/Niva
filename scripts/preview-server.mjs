// Dev preview runner: serves the real UI (ui/public) against the deterministic
// stub API from scripts/stub-server.mjs. Used for manual UI checks and
// screenshots — not a production server.
//
//   node scripts/preview-server.mjs [port]
import { startStubServer } from "./stub-server.mjs";

const port = Number(process.argv[2] || 4173);
const { server } = await startStubServer();
server.close();
await new Promise((resolve) => server.listen(port, "0.0.0.0", resolve));
console.log("Niva preview (stub API) on http://0.0.0.0:" + port);
