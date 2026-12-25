import { shuffled } from "../../../utils/random.js";
import { number, strings, type PuzzleKind, type Verdict } from "./puzzle.js";

export interface Snippet {
  tag: string;
  file: string;
  report: string;
  lines: string[];
  bug: number;
  fix: string;
  why: string;
}

interface State {
  snippets: Snippet[];
  round: number;
}

/** Find the one wrong line. settings: rounds, tags (optional list of snippet tags). */
export function fixBug(pool: readonly Snippet[]): PuzzleKind<State> {
  const view = ({ snippets, round }: State): Record<string, unknown> => {
    const snippet = snippets[Math.min(round, snippets.length - 1)];
    return { step: round, steps: snippets.length, file: snippet?.file, report: snippet?.report, lines: snippet?.lines };
  };
  return {
    create(settings, random) {
      const tags = strings(settings["tags"]);
      const fitting = pool.filter((s) => tags.length === 0 || tags.includes(s.tag));
      return { snippets: shuffled(fitting, random).slice(0, number(settings["rounds"], 2)), round: 0 };
    },
    view,
    submit(state, answer) {
      const snippet = state.snippets[state.round];
      if (!snippet || answer !== snippet.bug) return { status: "wrong", message: "That line is fine. The test still fails." };
      state.round += 1;
      const verdict: Verdict = { status: "done", message: snippet.why, line: snippet.bug, fix: snippet.fix };
      return state.round === state.snippets.length ? verdict : { ...verdict, status: "step", view: view(state) };
    },
    solution: (state) => state.snippets[state.round]?.bug ?? -1,
  };
}
