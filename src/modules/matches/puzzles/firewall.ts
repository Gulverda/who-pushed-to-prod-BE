import { shuffled } from "../../../utils/random.js";
import { number, type PuzzleKind } from "./puzzle.js";

const SOURCES = ["Web app", "Mobile app", "Build server", "Office Wi-Fi", "Payroll", "Smart fridge"];
const TARGETS = ["Load balancer", "API gateway", "Code registry", "Mail relay", "Database", "Quarantine", "Unknown host"];
const PORTS = [22, 25, 80, 443, 5432, 6379, 8080];

interface State {
  sources: { name: string; port: number }[];
  targets: string[];
  /** Source index -> target index. */
  links: number[];
}

/** Cable each source to the place its port may go. settings: links (3 to 5), decoys. */
export const firewall: PuzzleKind<State> = {
  create(settings, random) {
    const count = Math.min(Math.max(number(settings["links"], 4), 3), 5);
    const ports = shuffled(PORTS, random);
    const targets = shuffled(TARGETS, random).slice(0, count + number(settings["decoys"], 1));
    return {
      sources: shuffled(SOURCES, random).slice(0, count).map((name, i) => ({ name, port: ports[i] ?? 0 })),
      targets,
      links: shuffled([...targets.keys()], random).slice(0, count),
    };
  },
  view: ({ sources, targets, links }) => ({
    step: 0,
    steps: sources.length,
    sources,
    targets,
    rules: sources.map(({ port }, i) => ({ port, target: targets[links[i] ?? 0] })).sort((a, b) => a.port - b.port),
  }),
  submit({ links }, answer) {
    if (!Array.isArray(answer) || answer.length !== links.length) return { status: "wrong", message: "Every node on the left needs a cable.", good: [] };
    const good = links.map((target, i) => answer[i] === target);
    const wrong = good.filter((ok) => !ok).length;
    if (wrong > 0) return { status: "wrong", message: `${wrong} of ${good.length} connections blocked. Check the rule table.`, good };
    return { status: "done", message: "All traffic follows the rules.", good };
  },
  solution: ({ links }) => [...links],
};
