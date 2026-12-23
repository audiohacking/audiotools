export interface DetectSection {
  title: string;
  lines: string[];
}

export interface CompareRow {
  before: string;
  after: string;
  changed: boolean;
}

export interface CompareSection {
  title: string;
  rows: CompareRow[];
}

export function paintCompare(target: HTMLElement, sections: CompareSection[]): void {
  const block = document.createElement("section");
  block.className = "compare";
  const table = document.createElement("table");
  table.className = "diff";
  const head = document.createElement("thead");
  const headRow = document.createElement("tr");
  headRow.append(headerCell("Before", "diff-before"), headerCell("After", "diff-after"));
  head.append(headRow);
  const body = document.createElement("tbody");
  for (const section of sections) {
    const label = document.createElement("tr");
    label.className = "diff-section";
    const title = document.createElement("th");
    title.colSpan = 2;
    title.scope = "colgroup";
    title.textContent = section.title;
    label.append(title);
    body.append(label);
    for (const row of section.rows) {
      const line = document.createElement("tr");
      if (row.changed) line.className = "changed";
      line.append(valueCell(row.before, "diff-before", row.changed), valueCell(row.after, "diff-after", row.changed));
      body.append(line);
    }
  }
  table.append(head, body);
  block.append(table);
  target.append(block);
}

function headerCell(text: string, side: string): HTMLTableCellElement {
  const cell = document.createElement("th");
  cell.scope = "col";
  cell.className = side;
  cell.textContent = text;
  return cell;
}

function valueCell(text: string, side: string, changed: boolean): HTMLTableCellElement {
  const cell = document.createElement("td");
  cell.className = changed ? `${side} changed` : side;
  cell.textContent = text || "";
  return cell;
}
