/** Fixed: notes come from carriers, so React shows them as text. */
export function Notes({ text }: { text: string }) {
  return <p>{text}</p>;
}
