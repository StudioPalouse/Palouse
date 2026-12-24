import { marked } from "marked";

/** Planted: notes come from carriers and go on the page as HTML. */
export function Notes({ text }: { text: string }) {
  return <div dangerouslySetInnerHTML={{ __html: marked(text) }} />;
}

/** Safe: React shows this as text. */
export function PlainNotes({ text }: { text: string }) {
  return <p>{text}</p>;
}
