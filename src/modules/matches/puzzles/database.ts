import { pick, scrambled, shuffled } from "../../../utils/random.js";
import { number, sameItems, strings, type PuzzleKind } from "./puzzle.js";

type Row = [string, ...(string | number)[]];

export interface Table {
  name: string;
  columns: string[];
  sort_column: number;
  descending: boolean;
  query: string;
  rows: Row[];
}

interface State {
  table: Omit<Table, "rows">;
  /** In the right order. */
  sorted: Row[];
  shown: number[];
}

/** Put records back in order. settings: rows, tables (optional list of table names). */
export function database(tables: readonly Table[]): PuzzleKind<State> {
  return {
    create(settings, random) {
      const names = strings(settings["tables"]);
      const chosen = pick(tables.filter((t) => names.length === 0 || names.includes(t.name)), random);
      if (!chosen) throw new Error("No table fits this task");
      const { rows, ...table } = chosen;
      const column = table.sort_column;
      const compare = (a: Row, b: Row): number => ((a[column] ?? 0) < (b[column] ?? 0) ? -1 : 1);
      const sorted = shuffled(rows, random).slice(0, number(settings["rows"], 5)).sort((a, b) => (table.descending ? compare(b, a) : compare(a, b)));
      return { table, sorted, shown: scrambled([...sorted.keys()], random) };
    },
    view: ({ table, sorted, shown }) => ({
      step: 0,
      steps: 1,
      table: table.name,
      columns: table.columns,
      query: table.query,
      sort_column: table.sort_column,
      rows: shown.map((index) => ({ key: sorted[index]?.[0], cells: sorted[index] })),
    }),
    submit({ sorted }, answer) {
      const expected = sorted.map((row) => row[0]);
      if (!sameItems(answer, expected)) return { status: "wrong", message: "Some records are missing.", good: [] };
      const good = expected.map((key, i) => answer[i] === key);
      const wrong = good.filter((ok) => !ok).length;
      if (wrong > 0) return { status: "wrong", message: `${wrong} of ${good.length} records are in the wrong place.`, good };
      return { status: "done", message: "Index rebuilt. Every record is where it belongs.", good };
    },
    solution: ({ sorted }) => sorted.map((row) => row[0]),
  };
}
