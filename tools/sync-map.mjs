// Copies the map files from the Godot project, so the server can be deployed without the client.
import { copyFileSync, existsSync } from "node:fs";
const maps = new URL("../../resources/maps/", import.meta.url);
if (!existsSync(maps)) {
  console.error("The Godot project is not next to this folder. Nothing was copied.");
  process.exit(1);
}
for (const file of ["hq_office.json", "prop_catalog.json"]) {
  copyFileSync(new URL(file, maps), new URL(`../data/${file}`, import.meta.url));
  console.log(`copied ${file}`);
}
