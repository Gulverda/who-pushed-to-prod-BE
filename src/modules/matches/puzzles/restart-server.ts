import { scrambled, shuffled } from "../../../utils/random.js";
import { number, type PuzzleKind } from "./puzzle.js";

const PARTS: Record<string, string> = {
  power: "Power supply",
  cooling: "Cooling fans",
  storage: "Disk array",
  network: "Network card",
  os: "Operating system",
  app: "App service",
};

/** Switch parts on in dependency order. One wrong switch trips the breaker. settings: parts (3 to 6). */
export const restartServer: PuzzleKind<{ order: string[]; shown: string[]; active: number }> = {
  create(settings, random) {
    const middle = shuffled(["cooling", "storage", "network", "os"], random);
    const order = ["power", ...middle.slice(0, Math.min(Math.max(number(settings["parts"], 5), 3), 6) - 2), "app"];
    return { order, shown: scrambled(order, random), active: 0 };
  },
  view: ({ order, shown, active }) => ({
    step: active,
    steps: order.length,
    parts: shown.map((key) => {
      const at = order.indexOf(key);
      return { key, name: PARTS[key], on: at < active, needs: at === 0 ? "Starts first" : `Needs: ${PARTS[order[at - 1] ?? ""]}` };
    }),
  }),
  submit(state, answer) {
    if (answer !== state.order[state.active]) {
      state.active = 0;
      return { status: "wrong", message: "Breaker tripped. Everything is off, so start again." };
    }
    state.active += 1;
    if (state.active === state.order.length) return { status: "done", message: "All parts are up. The server answers again." };
    return { status: "step", message: `${PARTS[String(answer)]} is running.` };
  },
  solution: ({ order, active }) => order[active] ?? "",
};
