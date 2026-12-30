import { newPayload } from "../../protocol/types";

function localDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function journalDateChoices(now = new Date()) {
  const today = localDate(now);
  if (now.getHours() >= 6) return { today, yesterday: null };
  // Use a local calendar day rather than subtracting 24 hours across DST.
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  return { today, yesterday: localDate(yesterday) };
}

const romanParts: [number, string][] = [
  [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"],
  [100, "C"], [90, "XC"], [50, "L"], [40, "XL"],
  [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"],
];

function roman(value: number): string {
  let result = "";
  for (const [amount, token] of romanParts) {
    while (value >= amount) { value -= amount; result += token; }
  }
  return result;
}

function ordinal(value: string): number {
  if (!value) return 1;
  let rest = value, number = 0;
  for (const [amount, token] of romanParts) {
    while (rest.startsWith(token)) { rest = rest.slice(token.length); number += amount; }
  }
  return !rest && number > 1 && roman(number) === value ? number : 0;
}

export function newJournalPayload(date: string, existingTitles: Iterable<string>) {
  // Match Android numbering, accounting for Double X titles and gaps.
  let highest = 0;
  for (const title of existingTitles) {
    const match = /^(\d{4}-\d{2}-\d{2})(?: ([IVXLCDM]+))?(?: Double X Day)?$/.exec(title);
    if (match?.[1] === date) highest = Math.max(highest, ordinal(match[2] ?? ""));
  }
  return {
    ...newPayload("journal", highest ? `${date} ${roman(highest + 1)}` : date),
    journal_date: date,
  };
}
