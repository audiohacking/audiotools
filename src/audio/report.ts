export interface DetectSection {
  title: string;
  lines: string[];
}

export type DiffKind = "file-old" | "file-new" | "hunk" | "context" | "del" | "add";

export interface DiffLine {
  kind: DiffKind;
  text: string;
}

export function paintDiff(target: HTMLElement, lines: DiffLine[]): void {
  const block = document.createElement("section");
  block.className = "diff";
  const heading = document.createElement("h3");
  heading.textContent = "Before / after";
  const body = document.createElement("pre");
  body.className = "diff-body";
  body.setAttribute("aria-label", "Before and after diff");
  for (const line of lines) {
    const row = document.createElement("span");
    row.className = `diff-line diff-${line.kind}`;
    row.textContent = line.text;
    body.append(row);
  }
  block.append(heading, body);
  target.append(block);
}
