// Copies the shared data files from the Godot project, so the server can be deployed without the client.
import { copyFileSync, existsSync } from "node:fs";
const resources = new URL("../../resources/", import.meta.url);
if (!existsSync(resources)) {
  console.error("The Godot project is not next to this folder. Nothing was copied.");
  process.exit(1);
}
const files = [
  "maps/hq_office.json",
  "maps/prop_catalog.json",
  "tasks/tasks.json",
  "tasks/bug_snippets.json",
  "tasks/database_tables.json",
  "configuration/sabotage.json",
];
for (const file of files) {
  copyFileSync(new URL(file, resources), new URL(`../data/${file.split("/")[1]}`, import.meta.url));
  console.log(`copied ${file}`);
}
