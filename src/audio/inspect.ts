import { detectFakeprint, fakeprintSection, type FakeprintResult } from "./fakeprint";
import { detectGenuinote, genuinoteSection, type GenuinoteResult } from "./genuinote";
import { listFileMarks, type FileMarks } from "./metadata";
import type { DetectSection, DiffLine } from "./report";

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

export function inspectDiff(before: InspectResult, after: InspectResult): DiffLine[] {
  const lines: DiffLine[] = [
    { kind: "file-old", text: "--- before" },
    { kind: "file-new", text: "+++ after" },
  ];
  const beforeSections = inspectSections(before);
  const afterSections = inspectSections(after);
  for (let index = 0; index < beforeSections.length; index += 1) {
    const previous = beforeSections[index];
    const next = afterSections[index];
    lines.push({ kind: "hunk", text: `@@ ${previous.title} @@` });
    lines.push(...diffLines(sectionLines(previous), sectionLines(next)));
  }
  return lines;
}

function sectionLines(section: DetectSection): string[] {
  if (section.title === "Tags" && section.lines[0] === "No metadata tags found") return [];
  if (section.title === "File markers" && section.lines[0] === "No generator name markers found") return [];
  return section.lines;
}

function diffLines(before: string[], after: string[]): DiffLine[] {
  const rows = before.length;
  const cols = after.length;
  const table = Array.from({ length: rows + 1 }, () => new Array<number>(cols + 1).fill(0));
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      table[i][j] = before[i] === after[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < rows && j < cols) {
    if (before[i] === after[j]) {
      lines.push({ kind: "context", text: ` ${before[i]}` });
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      lines.push({ kind: "del", text: `-${before[i]}` });
      i += 1;
    } else {
      lines.push({ kind: "add", text: `+${after[j]}` });
      j += 1;
    }
  }
  while (i < rows) {
    lines.push({ kind: "del", text: `-${before[i]}` });
    i += 1;
  }
  while (j < cols) {
    lines.push({ kind: "add", text: `+${after[j]}` });
    j += 1;
  }
  if (lines.length === 0) lines.push({ kind: "context", text: " none" });
  return lines;
}

function label(verdict: GenuinoteResult["verdict"]): string {
  if (verdict === "likely_ai") return "likely AI";
  if (verdict === "possible_ai") return "possibly AI";
  if (verdict === "likely_human") return "likely human";
  return "too short";
}
