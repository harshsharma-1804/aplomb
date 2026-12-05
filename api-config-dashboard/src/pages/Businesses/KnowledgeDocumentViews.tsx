import { useMemo, useState } from "react";
import DOMPurify from "dompurify";
import { Marked } from "marked";
import { Btn } from "../../components";
import type { KnowledgeDocumentDetail } from "../../api/agents";

const markdown = new Marked({
  renderer: {
    html: () => "",
    image: () => "",
  },
});

export function isMarkdown(sourceName: string | null) {
  return !sourceName || /\.(md|markdown)$/i.test(sourceName);
}

export function FormattedDocument({ content, sourceName }: { content: string; sourceName: string | null }) {
  const formatted = useMemo(() => {
    if (!isMarkdown(sourceName)) return null;
    const body = DOMPurify.sanitize(markdown.parse(content, { async: false }), {
      RETURN_DOM: true,
      USE_PROFILES: { html: true },
    });
    if (!body) return null;
    const headings = Array.from(body.querySelectorAll("h1, h2, h3, h4, h5, h6"), (heading, index) => {
      const id = `knowledge-section-${index + 1}`;
      heading.id = id;
      return { id, title: heading.textContent ?? "", level: Number(heading.tagName.slice(1)) };
    });
    return { headings, html: body.innerHTML };
  }, [content, sourceName]);

  if (!formatted) {
    return <article className="knowledge-reader-surface knowledge-prose">
      <div className="knowledge-verbatim">{content}</div>
    </article>;
  }
  return <div className={`knowledge-reading-layout${formatted.headings.length ? " has-contents" : ""}`}>
    {formatted.headings.length > 0 && <nav className="knowledge-contents" aria-label="Document contents">
      <h2>Contents</h2>
      <ul>
        {formatted.headings.map(({ id, title, level }) => <li className={level > 2 ? "is-nested" : undefined} key={id}>
          <a href={`#${id}`}>{title || "Untitled section"}</a>
        </li>)}
      </ul>
    </nav>}
    <article className="knowledge-reader-surface knowledge-prose">
      <div dangerouslySetInnerHTML={{ __html: formatted.html }} />
    </article>
  </div>;
}

export function documentLines(content: string) {
  return content.split(/\r\n?|\n/);
}

const linesPerPage = 250;

export function DocumentSource({ lines, filter }: { lines: string[]; filter: string }) {
  const [page, setPage] = useState(0);
  const matches = useMemo(() => filter ? lines.flatMap((text, index) =>
    text.toLowerCase().includes(filter) ? [{ number: index + 1, text }] : []) : null, [lines, filter]);
  const total = matches?.length ?? lines.length;
  const pageCount = Math.ceil(total / linesPerPage);
  const start = page * linesPerPage;
  const end = start + linesPerPage;
  const visible = matches ? matches.slice(start, end) : lines.slice(start, end).map((text, index) => ({
    number: start + index + 1, text,
  }));

  return <section className="knowledge-reader-surface knowledge-source" aria-label="Document source">
    {(filter || pageCount > 1) && <div className="knowledge-source__toolbar">
      <span className="ui-muted" role="status">
        {filter ? `${total.toLocaleString()} matching ${total === 1 ? "line" : "lines"}`
          : `Lines ${start + 1}–${start + visible.length} of ${total.toLocaleString()}`}
      </span>
      {pageCount > 1 && <div className="ui-row">
        <Btn size="sm" variant="secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Btn>
        <span className="ui-muted">Page {page + 1} of {pageCount}</span>
        <Btn size="sm" variant="secondary" disabled={page + 1 === pageCount} onClick={() => setPage(page + 1)}>Next</Btn>
      </div>}
    </div>}
    {visible.length > 0 ? <div className="knowledge-source__lines">
      {visible.map(({ number, text }) => <div className="knowledge-source__line" key={number}>
        <span className="knowledge-source__number" aria-hidden="true">{number}</span>
        <code className="knowledge-verbatim">{text || " "}</code>
      </div>)}
    </div> : <p className="ui-muted">No source lines match your search.</p>}
  </section>;
}

export function RetrievalChunks({ chunks, filter }: { chunks: KnowledgeDocumentDetail["chunks"]; filter: string }) {
  const matches = chunks.flatMap(({ heading, text }, index) =>
    !filter || `${heading ?? ""} ${text}`.toLowerCase().includes(filter) ? [{ heading, text, index }] : []);
  return <section className="knowledge-reader-surface knowledge-retrieval" aria-label="Retrieval chunks">
    <div>
      <h2>Retrieval chunks</h2>
      <p className="ui-muted">{filter ? `${matches.length} of ${chunks.length} chunks match your search.`
        : "Agents can retrieve these sections when the document is approved and available to them."}</p>
    </div>
    {matches.length > 0 ? <ol className="knowledge-retrieval__list" role="list">
      {matches.map(({ heading, text, index }) => <li key={index}>
        <div className="knowledge-retrieval__heading">
          <h3>{heading || "Untitled section"}</h3>
          <span className="ui-muted">#{index + 1} · {text.length.toLocaleString()} characters</span>
        </div>
        <p className="knowledge-verbatim">{text}</p>
      </li>)}
    </ol> : <p className="ui-muted">{filter ? "No chunks match your search." : "This document has no retrieval chunks yet."}</p>}
  </section>;
}
