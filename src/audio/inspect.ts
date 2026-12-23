import { detectFakeprint, fakeprintSection, type FakeprintResult } from "./fakeprint";
import { detectGenuinote, genuinoteSection, type GenuinoteResult } from "./genuinote";
import { listFileMarks, type FileMarks } from "./metadata";
import type { CompareRow, CompareSection, DetectSection } from "./report";

export interface InspectResult {
  fakeprint: FakeprintResult;
  genuinote: GenuinoteResult;
  marks: FileMarks;
}

export async function inspectAudio(fileBytes: ArrayBuffer, fileName: string): Promise<InspectResult> {
  const fakeprint = await detectFakeprint(fileBytes.slice(0), fileName);
  const genuinote = await detectGenuinote(fileBytes.slice(0), fileName);
  const marks = listFileMarks(fileBytes, fileName);
  return { fakeprint, genuinote, marks };
}

export function inspectSections(result: InspectResult, prefix = ""): DetectSection[] {
  const label = (title: string) => (prefix ? `${prefix} · ${title}` : title);
  return [
    fakeprintSection(result.fakeprint, label("AI music")),
    genuinoteSection(result.genuinote, label("Genuinote")),
    {
      title: label("Tags"),
      lines: result.marks.tags.length ? result.marks.tags : ["No metadata tags found"],
    },
    {
      title: label("File markers"),
      lines: result.marks.markers.length ? result.marks.markers : ["No generator name markers found"],
    },
  ];
}

export function inspectStatus(result: InspectResult): string {
  const fake = Math.round(result.fakeprint.probability * 100);
  const fakeText = result.fakeprint.flagged ? `Vocoder fakeprint ${fake}% flagged` : `Vocoder fakeprint ${fake}% not flagged`;
  const tagText = result.marks.tags.length
    ? ` ${result.marks.tags.length} readable tag${result.marks.tags.length === 1 ? "" : "s"}.`
    : " No readable tags.";
  if (result.genuinote.verdict === "too_short") return `${fakeText}. Genuinote needs 10 seconds.${tagText}`;
  return `${fakeText}. Genuinote ${result.genuinote.score} · ${label(result.genuinote.verdict)}.${tagText}`;
}

export function inspectCompare(before: InspectResult, after: InspectResult): CompareSection[] {
  const beforeSections = inspectSections(before);
  const afterSections = inspectSections(after);
  return beforeSections.map((section, index) => ({
    title: section.title,
    rows: alignRows(section.lines, afterSections[index]?.lines ?? []),
  }));
}

function alignRows(before: string[], after: string[]): CompareRow[] {
  const rows = before.length;
  const cols = after.length;
  const table = Array.from({ length: rows + 1 }, () => new Array<number>(cols + 1).fill(0));
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      table[i][j] = before[i] === after[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const aligned: CompareRow[] = [];
  let i = 0;
  let j = 0;
  while (i < rows && j < cols) {
    if (before[i] === after[j]) {
      aligned.push({ before: before[i], after: after[j], changed: false });
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      aligned.push({ before: before[i], after: "", changed: true });
      i += 1;
    } else {
      aligned.push({ before: "", after: after[j], changed: true });
      j += 1;
    }
  }
  while (i < rows) {
    aligned.push({ before: before[i], after: "", changed: true });
    i += 1;
  }
  while (j < cols) {
    aligned.push({ before: "", after: after[j], changed: true });
    j += 1;
  }
  return pairChanges(aligned);
}

function pairChanges(rows: CompareRow[]): CompareRow[] {
  const paired: CompareRow[] = [];
  let index = 0;
  while (index < rows.length) {
    const row = rows[index];
    if (!(row.changed && row.before && !row.after)) {
      paired.push(row);
      index += 1;
      continue;
    }
    const removed: string[] = [];
    while (index < rows.length && rows[index].changed && rows[index].before && !rows[index].after) {
      removed.push(rows[index].before);
      index += 1;
    }
    const added: string[] = [];
    while (index < rows.length && rows[index].changed && !rows[index].before && rows[index].after) {
      added.push(rows[index].after);
      index += 1;
    }
    const count = Math.max(removed.length, added.length);
    for (let offset = 0; offset < count; offset += 1) {
      paired.push({ before: removed[offset] ?? "", after: added[offset] ?? "", changed: true });
    }
  }
  return paired;
}

function label(verdict: GenuinoteResult["verdict"]): string {
  if (verdict === "likely_ai") return "likely AI";
  if (verdict === "possible_ai") return "possibly AI";
  if (verdict === "likely_human") return "likely human";
  return "too short";
}
