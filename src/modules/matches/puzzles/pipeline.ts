import { scrambled } from "../../../utils/random.js";
import { sameItems, type PuzzleKind } from "./puzzle.js";

const STAGES: Record<string, string> = {
  source: "Check out the latest commit",
  build: "Turn code into a package",
  test: "Prove the package works",
  deploy: "Send it to production",
  monitor: "Watch for new errors",
};
const ORDER = Object.keys(STAGES);
const title = (key: string): string => key.charAt(0).toUpperCase() + key.slice(1);

/** Arrange delivery stages, then run them. The run stops at the first stage in the wrong place. */
export const pipeline: PuzzleKind<{ shown: string[] }> = {
  create: (_settings, random) => ({ shown: scrambled(ORDER, random) }),
  view: ({ shown }) => ({ step: 0, steps: ORDER.length, stages: shown.map((key) => ({ key, name: title(key), about: STAGES[key] })) }),
  submit(_state, answer) {
    if (!sameItems(answer, ORDER)) return { status: "wrong", message: "Some stages are missing.", passed: 0 };
    const wrong = ORDER.findIndex((key, i) => answer[i] !== key);
    if (wrong >= 0) {
      return { status: "wrong", message: `The run stopped at stage ${wrong + 1}. ${title(answer[wrong] ?? "")} cannot happen there.`, passed: wrong };
    }
    return { status: "done", message: "Pipeline green. Shipped without waking anyone up.", passed: ORDER.length };
  },
  solution: () => [...ORDER],
};
