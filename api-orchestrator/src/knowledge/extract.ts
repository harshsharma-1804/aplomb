import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import { maxKnowledgeCharacters } from "./chunks.js";

export const maxKnowledgeFileBytes = 5 * 1024 * 1024;
const require = createRequire(import.meta.url);

export class KnowledgeFileError extends Error {
  constructor(message: string, readonly status = 422) { super(message); }
}

export async function extractKnowledgeFile(input: unknown) {
  const { name, data } = (input ?? {}) as { name?: unknown; data?: unknown };
  if (typeof name !== "string" || typeof data !== "string") throw new KnowledgeFileError("Choose a knowledge file.", 400);
  const sourceName = name.split(/[\\/]/).at(-1)?.trim() ?? "";
  const extension = sourceName.split(".").at(-1)?.toLowerCase();
  if (!sourceName.includes(".") || sourceName.length > 255 || /[\x00-\x1f\x7f]/.test(sourceName)
    || !extension || !["md", "markdown", "txt", "pdf", "doc", "docx"].includes(extension)) {
    throw new KnowledgeFileError("Upload a Markdown, PDF, Word, or plain-text file.", 415);
  }
  if (data.length > Math.ceil(maxKnowledgeFileBytes / 3) * 4) throw new KnowledgeFileError("Files must be 5 MB or smaller.", 413);
  const bytes = Buffer.from(data, "base64");
  if (!bytes.length || bytes.length > maxKnowledgeFileBytes || bytes.toString("base64") !== data) {
    throw new KnowledgeFileError("The upload is empty or invalid.", 400);
  }

  let content: string;
  try {
    if (extension === "pdf") content = await extractPdf(bytes);
    else if (extension === "doc" || extension === "docx") content = await extractWord(bytes, extension);
    else {
      const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le"
        : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
      content = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    }
  } catch (error) {
    if (error instanceof KnowledgeFileError) throw error;
    throw new KnowledgeFileError("Could not extract text. Check that the file is readable and has no password.");
  }
  content = content.replace(/\r\n?/g, "\n").trim();
  if (!content || content.includes("\0")) {
    throw new KnowledgeFileError(extension === "pdf" ? "The PDF has no selectable text. Run OCR and upload it again." : "The file has no readable text.");
  }
  if (content.length > maxKnowledgeCharacters) throw new KnowledgeFileError("Extracted text exceeds 500,000 characters.", 413);
  return { content, source_name: sourceName };
}

async function extractPdf(bytes: Buffer) {
  if (!bytes.subarray(0, 1024).includes("%PDF-")) throw new KnowledgeFileError("This file is not a PDF.");
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const fonts = join(dirname(require.resolve("pdfjs-dist/package.json")), "standard_fonts") + sep;
  const task = getDocument({
    data: Uint8Array.from(bytes), stopAtErrors: true, enableXfa: false,
    useSystemFonts: true, standardFontDataUrl: fonts,
  });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > 300) throw new KnowledgeFileError("PDF files must have 300 pages or fewer.", 413);
    const pages: string[] = [];
    let length = 0;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const data = await page.getTextContent();
      const content = data.items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join("").trim();
      page.cleanup();
      length += content.length + 2;
      if (length > maxKnowledgeCharacters) throw new KnowledgeFileError("Extracted text exceeds 500,000 characters.", 413);
      if (content) pages.push(content);
    }
    return pages.join("\n\n");
  } finally { await task.destroy(); }
}

async function extractWord(bytes: Buffer, extension: "doc" | "docx") {
  const magic = extension === "doc" ? "d0cf11e0a1b11ae1" : "504b0304";
  if (!bytes.subarray(0, magic.length / 2).equals(Buffer.from(magic, "hex"))) {
    throw new KnowledgeFileError("The file does not match its Word format.");
  }
  const WordExtractor = require("word-extractor") as new () => {
    extract(source: Buffer): Promise<{ getBody(): string }>;
  };
  return (await new WordExtractor().extract(bytes)).getBody();
}
