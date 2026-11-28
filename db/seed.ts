import { ensureDemoWorkspace } from "../api/seed";

async function seed() {
  const workspace = await ensureDemoWorkspace();
  console.log(`Demo workspace ready: ${workspace.slug}`);
  process.exit(0);
}

seed().catch((error) => {
  console.error(error);
  process.exit(1);
});
