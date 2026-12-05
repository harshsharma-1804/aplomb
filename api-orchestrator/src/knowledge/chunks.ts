export const maxKnowledgeCharacters = 500_000;
const chunkSize = 1000;
const overlap = 140;

export type KnowledgeChunk = { heading: string | null; text: string };

export function chunkKnowledge(content: string): KnowledgeChunk[] {
  const sections: KnowledgeChunk[] = [];
  let heading: string | null = null;
  let lines: string[] = [];
  for (const line of content.split("\n")) {
    const nextHeading = /^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (nextHeading && lines.length) {
      sections.push({ heading, text: lines.join("\n").trim() });
      lines = [];
    }
    if (nextHeading) heading = nextHeading[1].slice(0, 200);
    lines.push(line);
  }
  if (lines.length) sections.push({ heading, text: lines.join("\n").trim() });

  return sections.flatMap(section => {
    const chunks: KnowledgeChunk[] = [];
    const text = section.text;
    let start = 0;
    while (start < text.length) {
      let end = Math.min(start + chunkSize, text.length);
      if (end < text.length) {
        const paragraph = text.lastIndexOf("\n\n", end);
        const space = text.lastIndexOf(" ", end);
        const boundary = paragraph > start + chunkSize / 2 ? paragraph : space;
        if (boundary > start + chunkSize / 2) end = boundary;
        if (/[\uDC00-\uDFFF]/.test(text[end])) end--;
      }
      const fragment = text.slice(start, end).trim();
      if (fragment) chunks.push({ heading: section.heading, text: fragment });
      if (end >= text.length) break;
      start = end - overlap;
      const nextSpace = text.indexOf(" ", start);
      if (nextSpace > start && nextSpace < end) start = nextSpace + 1;
      if (/[\uDC00-\uDFFF]/.test(text[start])) start--;
    }
    return chunks;
  });
}
