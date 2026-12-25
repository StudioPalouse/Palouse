import DOMPurify from "dompurify";
import { useEffect, useState } from "react";
import { soup } from "./content/soup.ts";
import { icon } from "./icons.ts";

type Comment = { id: number; html: string };

export function Page() {
  const [comments, setComments] = useState<Comment[]>([]);
  useEffect(() => {
    fetch("https://comments.example.com/red-lentil-soup")
      .then((r) => r.json())
      .then(setComments);
  }, []);
  return (
    <main>
      <h1>{soup.title}</h1>
      <p>
        <span dangerouslySetInnerHTML={{ __html: icon("clock") }} /> {soup.minutes} minutes
      </p>
      <article dangerouslySetInnerHTML={{ __html: soup.steps }} />
      <h2>Comments</h2>
      {comments.map((c) => (
        <div key={c.id} dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(c.html) }} />
      ))}
    </main>
  );
}
