/**
 * Splits SQL into statements and words. It goes over the text once and never backs up, so odd or very long
 * SQL can't hang it. It knows nothing about what the statements mean.
 */
export type Word = {
  /** A plain word is in lower case. A name in double quotes and a string are as written, without the quotes. */
  kind: "word" | "name" | "string" | "sign";
  text: string;
  /** Where it starts. For a string, where its contents start. */
  at: number;
};
export type Statement = Word[];
export type Sql = {
  statements: Statement[] /** Whether something never ended, so the rest wasn't read. */;
  broken: boolean;
};

const SPACE = /[\s\uFEFF]+/y;
const PLAIN = /[A-Za-z_\u0080-\uFFFF][\w$\u0080-\uFFFF]*/y;
const NUMBER = /\d[\w.]*/y;
const DOLLAR = /\$(?:[A-Za-z_\u0080-\uFFFF][\w\u0080-\uFFFF]*)?\$/y;

/** `from` is added to every position, for SQL inside a string. */
export function readSql(text: string, from = 0): Sql {
  const statements: Statement[] = [];
  let now: Statement = [];
  let depth = 0;
  /** Inside "begin atomic … end", where a semicolon doesn't end the statement. */
  let atomic = 0;
  let i = 0;
  const match = (pattern: RegExp) => {
    pattern.lastIndex = i;
    return pattern.exec(text)?.[0];
  };
  const add = (kind: Word["kind"], value: string, at = i) => now.push({ kind, text: value, at: at + from });
  const finish = () => {
    if (now.length) statements.push(now);
    now = [];
    depth = 0;
    atomic = 0;
  };
  /** The end of a quoted part, where a doubled quote is part of it. */
  const quoted = (quote: string, backslash: boolean) => {
    for (let j = i + 1; j < text.length; j++) {
      if (backslash && text[j] === "\\") j++;
      else if (text[j] === quote) {
        if (text[j + 1] !== quote) return j;
        j++;
      }
    }
    return -1;
  };
  const broken = () => {
    if (now.length) statements.push(now);
    return { statements, broken: true };
  };

  while (i < text.length) {
    const c = text[i] ?? "";
    const space = match(SPACE);
    if (space) {
      i += space.length;
      continue;
    }
    if (text.startsWith("--", i)) {
      const end = text.indexOf("\n", i);
      i = end < 0 ? text.length : end;
      continue;
    }
    if (text.startsWith("/*", i)) {
      // Comments go inside each other in Postgres.
      let open = 1;
      let j = i + 2;
      for (; j < text.length && open; j++) {
        if (text.startsWith("/*", j)) {
          open++;
          j++;
        } else if (text.startsWith("*/", j)) {
          open--;
          j++;
        }
      }
      if (open) return broken();
      i = j;
      continue;
    }
    // A command for psql, such as \restrict in a dump.
    if (c === "\\" && !now.length) {
      const end = text.indexOf("\n", i);
      i = end < 0 ? text.length : end;
      continue;
    }
    if (c === "'" || c === '"') {
      const before = now.at(-1);
      const escapes = c === "'" && before?.kind === "word" && before.text === "e" && before.at - from === i - 1;
      const end = quoted(c, escapes);
      if (end < 0) return broken();
      if (escapes) now.pop();
      add(c === "'" ? "string" : "name", text.slice(i + 1, end).replaceAll(c + c, c), i + 1);
      i = end + 1;
      continue;
    }
    const dollar = c === "$" && match(DOLLAR);
    if (dollar) {
      const start = i + dollar.length;
      const end = text.indexOf(dollar, start);
      if (end < 0) return broken();
      add("string", text.slice(start, end), start);
      i = end + dollar.length;
      continue;
    }
    const plain = match(PLAIN);
    if (plain) {
      const word = plain.toLowerCase();
      if (word === "atomic" && now.at(-1)?.text === "begin") atomic = 1;
      else if (atomic && word === "case") atomic++;
      else if (atomic && word === "end") atomic--;
      add("word", word);
      i += plain.length;
      continue;
    }
    if (c === ";" && depth <= 0 && !atomic) {
      const copies = now[0]?.text === "copy" && now.at(-1)?.text === "stdin";
      finish();
      i++;
      if (copies) {
        const end = text.indexOf("\n\\.", i);
        if (end < 0) return broken();
        i = end + 3;
      }
      continue;
    }
    if (c === "(") depth++;
    if (c === ")") depth--;
    const sign = match(NUMBER) ?? c;
    add("sign", sign);
    i += sign.length;
  }
  if (depth > 0 || atomic) return broken();
  finish();
  return { statements, broken: false };
}

/** Walks through one statement. */
export class Reader {
  readonly words: Statement;
  at: number;
  constructor(words: Statement, at = 0) {
    this.words = words;
    this.at = at;
  }
  get done() {
    return this.at >= this.words.length;
  }
  /** Moves past these words if they're next. A name in quotes or a string never counts as one. */
  eat(phrase: string): boolean {
    const parts = phrase.split(" ");
    if (!parts.every((p, k) => this.isWord(this.at + k, p))) return false;
    this.at += parts.length;
    return true;
  }
  /** Whether these words are somewhere ahead, outside brackets. Gives back where they end. */
  find(phrase: string): number {
    const parts = phrase.split(" ");
    let depth = 0;
    for (let i = this.at; i < this.words.length; i++) {
      if (this.isWord(i, "(")) depth++;
      else if (this.isWord(i, ")")) depth--;
      else if (depth === 0 && parts.every((p, k) => this.isWord(i + k, p))) return i + parts.length;
    }
    return -1;
  }
  private isWord(i: number, text: string) {
    const w = this.words[i];
    return !!w && (w.kind === "word" || w.kind === "sign") && w.text === text;
  }
  /** A single name. */
  one(): string | null {
    const w = this.words[this.at];
    if (w?.kind !== "word" && w?.kind !== "name") return null;
    this.at++;
    return w.text;
  }
  /** A name with its schema in front, if it has one. */
  name(): string[] | null {
    const parts: string[] = [];
    do {
      const part = this.one();
      if (part === null) return null;
      parts.push(part);
    } while (this.eat("."));
    return parts;
  }
  /** What's in the brackets that come next, and moves past them. */
  brackets(): Statement | null {
    if (!this.eat("(")) return null;
    const start = this.at;
    let depth = 1;
    for (; this.at < this.words.length; this.at++) {
      if (this.isWord(this.at, "(")) depth++;
      if (this.isWord(this.at, ")") && --depth === 0) return this.words.slice(start, this.at++);
    }
    return null;
  }
}
/** Cuts at a word or sign, outside brackets. */
export function cut(words: Statement, at: string): Statement[] {
  const parts: Statement[] = [[]];
  let depth = 0;
  for (const w of words) {
    const plain = w.kind === "word" || w.kind === "sign";
    if (plain && w.text === "(") depth++;
    if (plain && w.text === ")") depth--;
    if (plain && depth === 0 && w.text === at) parts.push([]);
    else parts.at(-1)?.push(w);
  }
  return parts;
}
