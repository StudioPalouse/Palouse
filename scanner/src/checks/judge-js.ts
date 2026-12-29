import type { SyntaxNode } from "@lezer/common";
import { type Code, childrenOf, itemsOf, type Place, stringOf, textOf, walk } from "./code.ts";
import { bare, isFunction, lookUp, type Names, paramsOf } from "./names-js.ts";
import { better, type Check, most, NOTHING, soundsLikeCheck, type Verdict } from "./signs.ts";

/**
 * Reads one function and says whether it checks who's asking. Asking isn't enough: what it finds out has to
 * decide something, so `const session = await auth()` on its own isn't a check.
 */

/** Turns people away by itself. */
const REFUSES =
  /\bauth\b.*\.protect$|(^|\.)(jwtVerify|verifyIdToken|verifySessionCookie|constructEvent|constructEventAsync)$|(^|\.)(jwt|JWT|jose|jsonwebtoken)\.verify$|^(webhook|wh|svix\w*)\.verify$|(^|\.)(verifyWebhook|validateEvent)$/;
/** Says who's asking, so it has to be followed by a decision. */
const WHO =
  /^auth$|(^|\.)(getServerSession|unstable_getServerSession|getServerAuthSession|currentUser|getAuth|getIronSession|getKindeServerSession|isAuthenticated|validateRequest|validateSession|validateSessionToken|authenticateRequest|timingSafeEqual|verifySignature|getClaims|getSessionFromRequest)$|^(getSession|getToken|getUser|withAuth)$|\.auth\.getUser$|\bauth\w*\.api\.getSession$|(^|\.)auth0\.getSession$/;
/** Looks right and isn't: these read a cookie without checking that it's real. */
const UNPROVEN = /\.auth\.getSession$|(^|\.)getSessionCookie$|(^|\.)(jwtDecode|decodeJwt)$|(^|\.)(jwt|jose)\.decode$/;
/** Supabase clients that carry the sign-in of whoever is asking. */
const AS_PERSON =
  /^create(ServerClient|RouteHandlerClient|ServerActionClient|ServerComponentClient|PagesServerClient)$/;
/** Who's asking, put on the request by something else. */
const WHO_MEMBER =
  /^(?:\w*[rR]eq|\w*[rR]equest|ctx|c|context|event|res|session|locals)(?:\.(?:state|locals|raw|var))?\.(?:user|auth|userId|currentUser|account|member|session\.(?:user|userId|user_id|uid|account|isAdmin|isAuthenticated|authenticated|admin|loggedIn|passport)\b.*|user\..+|auth\..+|isAuthenticated|token\.sub)$/;
const WHO_VARIABLE =
  /^(?:c|ctx|context)\.(?:get|var\.get)\(["'](?:user|userId|session|auth|jwtPayload|account|currentUser)["']\)$/;

/** Middleware from packages that turns people away. */
const GUARD =
  /^(requireAuth|requiresAuth|ClerkExpressRequireAuth|expressjwt|expressJwt|bearerAuth|basicAuth|verifyJwt|checkJwt|jwtCheck|withApiAuthRequired|withPageAuthRequired|withMiddlewareAuthRequired|keycloak\.protect|passport\.authenticate|requireSession|verifyQstashSignature|verifySignatureAppRouter)$/;
const GUARD_FROM: [name: RegExp, module: RegExp][] = [
  [/^jwt$|^jwk$/, /^hono\/(jwt|jwk)$/],
  [/^auth$/, /oauth2-jwt-bearer|express-openid-connect/],
  [/^withAuth$/, /next-auth|workos|kinde/],
  [/^basicAuth$|^default$/, /basic-auth/],
];

const NOT_DATA =
  /\b(cookies?|headers?|params?|searchParams|map|set|cache|hash|hmac|cipher|formData|form|url|crypto|Object|Array|Buffer|String|Number|Math|JSON|Date|Promise|console|logger|log|res|response|z|schema)\b/i;
const QUERIES =
  /^(query|queryRaw|execute|executeRaw|\$queryRaw|\$executeRaw|\$queryRawUnsafe|\$executeRawUnsafe|\$transaction|transaction|batch|prepare|select|selectFrom|insert|insertInto|insertOne|insertMany|update|updateOne|updateMany|updateTable|upsert|delete|deleteOne|deleteMany|deleteFrom|findMany|findFirst|findFirstOrThrow|findUnique|findUniqueOrThrow|findOne|findAll|findById|findByPk|findOneAndUpdate|findByIdAndUpdate|findByIdAndDelete|create|createMany|save|destroy|aggregate|groupBy|rpc|exec|execSync|execFile|spawn|writeFile|writeFileSync|unlink|sendMail|streamText|generateText|generateObject|putObject|addDoc|setDoc|updateDoc|deleteDoc|getDocs|getDoc|collection)$/;
const READS = /^(fetch|readFile|readFileSync|readdir|createReadStream|axios|got|ky)$|^axios\./;
const BY_NAME: [RegExp, 1 | 2][] = [
  [
    /^(create|update|delete|remove|add|insert|save|store|send|upload|publish|cancel|approve|generate|process|charge|refund|invite)[A-Z]/,
    2,
  ],
  [/^(get|list|load|find|fetch|read|search|count)[A-Z]/, 1],
];
const PLUMBING =
  /(Client|Response|Header|Headers|Cookie|Cookies|Hash|Hmac|Url|URL|Params?|Env|EventListener|Stream|Schema|Element|Context|Locale|Translations?|Ip|IP|Date|Time|Body)$|^(getServerSession|getAuth|getSession|getToken|getUser|getClaims|getRandomValues|getReader|getTime|getAll|createServer|createElement)$/;

const calleeText = (at: Place) =>
  textOf(at)
    // (req as any).user is still req.user.
    .replace(/\(\s*([\w.]{1,80})\s+as\s+[\w.<>[\]{}|&:;, ]{1,200}\)/g, "$1")
    .replace(/\s+/g, "")
    .replaceAll("?.", ".")
    .replace(/!(?=[.(]|$)/g, "")
    .replace(/^\(await/, "(");
/** `await auth.protect()` gives "auth.protect", and `(await cookies()).get` gives "(cookies()).get". */
export const nameOfCall = (file: Code, call: SyntaxNode) =>
  call.firstChild ? calleeText({ file, node: call.firstChild }).slice(0, 300) : "";

type Kinds = { who: boolean; unproven: boolean; given: boolean; looked: boolean; secret: boolean };
const NO_KINDS: Kinds = { who: false, unproven: false, given: false, looked: false, secret: false };
const GIVEN = /\b(headers?|authorization|cookies?|signature|get\(["'](x-|authorization))/i;
const SECRET = /\b(process|Deno|import\.meta|c|ctx|context)\.?(env)\b(?!\.NODE_ENV)|\benv\.[A-Z]/;
const SAYS_NO =
  /\b(401|403)\b|\bUnauthorized\b|\bForbidden\b|not (authorized|authenticated|signed in|logged in)|\bunauthorized\(|\bforbidden\(/i;
const STRINGY =
  /\.(replace|split|slice|trim|substring|startsWith|toLowerCase|toString|at|get|includes|match)$|^(String|Buffer\.from|cookies|headers|Boolean)$/;

/** Each function is read once, so this only stops a very long chain of calls from using up the stack. */
const MAX_DEPTH = 40;

export class JudgeJs {
  readonly names: Names;
  private readonly done = new Map<string, Verdict>();
  constructor(names: Names) {
    this.names = names;
  }

  /** Any piece of code: a function, or a chain of calls that builds one. */
  judge(at: Place, depth = 0): Verdict {
    const key = `${at.file.path}:${at.node.from}:${at.node.to}`;
    const old = this.done.get(key);
    if (old) return old;
    if (depth > MAX_DEPTH) return NOTHING;
    // Functions that call each other would go round forever.
    this.done.set(key, NOTHING);
    const verdict = this.read(at, depth);
    this.done.set(key, verdict);
    return verdict;
  }

  private read({ file, node: fn }: Place, depth: number): Verdict {
    const text = (node: SyntaxNode) => textOf({ file, node });
    const kinds = new Map<string, Kinds>();
    let check: Check = "no";
    let hint: string | null = null;
    let effect: Verdict["effect"] = 0;
    let who = false;
    const saysNo = SAYS_NO.test(text(fn));
    let refuses = saysNo;
    const maybe = (what: string) => {
      if (check === "no") check = "maybe";
      hint ??= what.slice(0, 80);
    };

    /** What an expression has to do with, not counting functions written inside it. */
    const kindsOf = (node: SyntaxNode): Kinds => {
      const all = { ...NO_KINDS };
      const givenAt: number[] = [];
      const lookups: SyntaxNode[] = [];
      walk(node, (n) => {
        if (n !== node && isFunction(n)) return false;
        if (n.name === "TypeAnnotation") return false;
        if (n.name === "VariableName") {
          const name = text(n);
          const own = kinds.get(name);
          if (own) for (const k of Object.keys(all) as (keyof Kinds)[]) all[k] ||= own[k];
          if (own?.given) givenAt.push(n.from);
          else if (/secret|token|password|api_?key/i.test(name)) {
            const known = lookUp(file, name, n.from);
            if (known?.value && SECRET.test(textOf({ file, node: known.value }))) all.secret = true;
          }
        }
        if (n.name === "MemberExpression") {
          const whole = calleeText({ file, node: n });
          if (whole.length < 200) {
            if (WHO_MEMBER.test(whole)) all.who = true;
            if (SECRET.test(whole)) all.secret = true;
            if (GIVEN.test(whole)) givenAt.push(n.from);
          }
        }
        if (n.name === "CallExpression") {
          const name = nameOfCall(file, n);
          const called = this.called({ file, node: n }, depth);
          if (called) all.who ||= called.who || called.check === "yes";
          else if (UNPROVEN.test(name)) all.unproven = true;
          else if (WHO.test(name) || REFUSES.test(name) || WHO_VARIABLE.test(textOf({ file, node: n }))) all.who = true;
          const list = n.getChild("ArgList");
          if (list && !STRINGY.test(name)) lookups.push(list);
          if (GIVEN.test(name)) givenAt.push(n.from);
        }
        return undefined;
      });
      all.given ||= givenAt.length > 0;
      all.looked ||= lookups.slice(0, 200).some((l) => givenAt.some((at) => l.from <= at && at < l.to));
      return all;
    };

    // A wrapper such as auth((req) => ...) and Hono's c.get("user") are read like any other source below.
    for (const p of isFunction(fn) || fn.name === "Property" ? paramsOf(file, fn) : []) {
      const name = text(p.node);
      if (
        /^\{/.test(name) &&
        /\b(user|session|userId|auth)\b/.test(name.split("}")[0] ?? "") &&
        /ctx|context/i.test(p.type)
      )
        for (const w of ["user", "session", "userId", "auth"]) kinds.set(w, { ...NO_KINDS, who: true });
    }

    const wrappers = new Set<string>();
    const decide = (condition: SyntaxNode) => {
      const k = kindsOf(condition);
      if (k.who) check = "yes";
      else if (k.secret && comparesSecret(condition)) check = "yes";
      else if (k.looked && saysNo) check = "yes";
      else if (k.unproven)
        maybe(/getSession\b/.test(text(fn)) ? "getSession" : "a session cookie that nobody verifies");
      else if (k.given && (saysNo || /authorization|cookie|token|api-?key|signature/i.test(text(condition))))
        maybe(text(condition).replace(/\s+/g, " "));
      else {
        walk(condition, (n) => {
          const name = n.name === "CallExpression" ? nameOfCall(file, n) : "";
          if (name && soundsLikeCheck(name) && !NOT_DATA.test(name.split(".")[0] ?? "")) maybe(name);
          return undefined;
        });
      }
    };
    const comparesSecret = (condition: SyntaxNode) => {
      let found = false;
      walk(condition, (n) => {
        if (n.name === "BinaryExpression" && n.getChild("CompareOp") && n.firstChild && n.lastChild) {
          const [a, b] = [n.firstChild, n.lastChild];
          const [left, right] = [kindsOf(a), kindsOf(b)];
          const fixed = (x: SyntaxNode) =>
            /^(String|Number|BooleanLiteral|null)$/.test(x.name) || text(x) === "undefined";
          found ||= (left.secret && !right.secret && !fixed(b)) || (right.secret && !left.secret && !fixed(a));
        }
        if (n.name === "CallExpression" && /\.includes$|equal|compare/i.test(nameOfCall(file, n))) {
          const k = kindsOf(n);
          found ||= k.secret;
        }
        return undefined;
      });
      return found;
    };

    walk(fn, (n) => {
      switch (n.name) {
        case "VariableDeclaration":
          for (const c of childrenOf(n)) {
            if (!["VariableDefinition", "ObjectPattern", "ArrayPattern"].includes(c.name)) continue;
            let value: SyntaxNode | null = null;
            for (let s = c.nextSibling; s && s.name !== "," && s.name !== ";"; s = s.nextSibling)
              if (s.name === "Equals") value = s.nextSibling;
            if (!value || isFunction(bare(value))) continue;
            const k = kindsOf(value);
            // const valid = given === process.env.KEY
            if (k.secret && comparesSecret(value)) k.who = true;
            if (k.who || k.unproven || k.given || k.looked || k.secret) {
              const made: string[] = [];
              walk(c, (d) => {
                if (d.name === "VariableDefinition") made.push(text(d));
                return d.name !== "TypeAnnotation";
              });
              for (const name of made) {
                kinds.set(name, k);
                // const { data } = ... is always there, so using it proves nothing.
                if (/^(data|error|result|res|response)$/.test(name)) wrappers.add(name);
              }
            }
          }
          break;
        case "AssignmentExpression": {
          const [left, right] = [n.firstChild, n.lastChild];
          if (left?.name === "VariableName" && right) {
            const k = kindsOf(right);
            if (k.who || k.given || k.looked || k.secret || k.unproven) kinds.set(text(left), k);
          }
          break;
        }
        case "IfStatement":
        case "WhileStatement": {
          const condition = n.getChild("ParenthesizedExpression");
          if (condition) decide(condition);
          // Whatever it asks, the answer can be a 401 or 403.
          if (condition?.nextSibling && check === "no" && SAYS_NO.test(text(condition.nextSibling).slice(0, 600)))
            maybe(text(condition).replace(/\s+/g, " "));
          break;
        }
        case "ConditionalExpression":
          if (n.firstChild) decide(n.firstChild);
          break;
        case "BinaryExpression":
          if (n.getChild("LogicOp") && n.firstChild) decide(n.firstChild);
          break;
        case "ThrowStatement":
          refuses = true;
          break;
        case "MemberExpression": {
          // session.user.id fails when nobody is signed in, unless it's session?.user.
          const object = n.firstChild;
          if (!object || !n.getChild(".")) break;
          const base = bare(object);
          if (base.name === "VariableName" && kinds.get(text(base))?.who && !wrappers.has(text(base))) {
            const direct = n.parent?.name !== "CallExpression" || n.parent.firstChild?.from !== n.from;
            if (direct) check = "yes";
          } else if (
            /^(\w*[rR]eq|request)(\.session)?\.user$/.test(calleeText({ file, node: base })) &&
            !/\?\./.test(text(n))
          )
            check = "yes";
          break;
        }
        case "TaggedTemplateExpression":
          if (
            /^(sql|db|tx|client|postgres|pg|conn|\w*[sS]ql|prisma\.\$\w+|\w+\.\$?(sql|queryRaw|executeRaw))\b/.test(
              text(n),
            )
          )
            effect = 2;
          break;
        case "NewExpression":
          if (/^new\s+(PutObjectCommand|DeleteObjectCommand|Resend)\b/.test(text(n))) effect = 2;
          break;
        case "CallExpression": {
          const name = nameOfCall(file, n);
          const last = name.split(".").at(-1) ?? "";
          if (/^(redirect|permanentRedirect|notFound|unauthorized|forbidden)$/.test(last)) refuses = true;
          // The database is asked as the person, so its own rules may be what refuses. #22 reads those.
          if (AS_PERSON.test(name) && !/service_?role/i.test(text(fn))) maybe("Supabase row-level security");
          const called = this.called({ file, node: n }, depth);
          if (!called && UNPROVEN.test(name)) {
            maybe(last);
            break;
          }
          if (!called && REFUSES.test(name) && !/^(aj|arcjet)/.test(name)) {
            check = "yes";
            refuses = true;
            break;
          }
          if (!called && WHO.test(name)) {
            who = true;
            if (check === "no") maybe(name);
            break;
          }
          if (/^(assert|invariant|tiny\w*|ok|expect)$/.test(last)) {
            const first = itemsOf(n.getChild("ArgList"))[0];
            if (first) decide(first);
          }
          if (called) {
            effect = most(effect, called.effect);
            if (called.check === "yes" && called.refuses) {
              check = "yes";
              refuses = true;
            } else if (called.check === "yes" || called.who) {
              who = true;
              if (check === "no") maybe(name);
            } else if (called.check === "maybe") maybe(called.hint ?? name);
            break;
          }
          if (soundsLikeCheck(name) && !NOT_DATA.test(name.split(".")[0] ?? "") && !/^set|^create/.test(last))
            maybe(name);
          effect = most(effect, this.effectOf(n, name, last));
          break;
        }
        case "ReturnStatement": {
          const value = n.firstChild?.nextSibling;
          if (value && value.name !== ";") {
            const k = kindsOf(value);
            if (k.who || k.looked || (k.secret && comparesSecret(value))) who = true;
          }
          break;
        }
      }
      return undefined;
    });
    // (req) => jwt.verify(...), with no return.
    const short = fn.name === "ArrowFunction" ? fn.lastChild : null;
    if (short && short.name !== "Block") {
      const k = kindsOf(short);
      if (k.who || k.looked || (k.secret && comparesSecret(short))) who = true;
    }
    if ((check as Check) === "yes") hint = null;
    return { check, hint, effect, who, refuses };
  }

  private effectOf(call: SyntaxNode, name: string, last: string): Verdict["effect"] {
    if (READS.test(name)) return 1;
    const root = name.split(/[.(]/)[0] ?? "";
    if (/^(res|response|reply|c|ctx|console|logger|log|NextResponse|Response)$/.test(root)) return 0;
    if (QUERIES.test(last) && name.includes(".") && !NOT_DATA.test(name.slice(0, -last.length))) return 2;
    if (
      /^(execSync|execFile|spawn|writeFile|writeFileSync|streamText|generateText|generateObject|addDoc|setDoc|updateDoc|deleteDoc|getDocs|getDoc)$/.test(
        name,
      )
    )
      return 2;
    if (last === "from" && /supabase|db|client|admin/i.test(name)) return 2;
    if (PLUMBING.test(last)) return 0;
    // An array's own methods take a function.
    const first = itemsOf(call.getChild("ArgList"))[0];
    if (isFunction(first)) return 0;
    return BY_NAME.find(([pattern]) => pattern.test(last))?.[1] ?? 0;
  }

  /** What a call to one of the app's own functions does. Null when it's not one of them. */
  private called({ file, node }: Place, depth: number): Verdict | null {
    const callee = node.firstChild;
    if (!callee || !["VariableName", "MemberExpression"].includes(callee.name)) return null;
    const target = this.names.value({ file, node: callee });
    if (!target) return null;
    const inside = bare(target.node);
    if (target.part && inside.name === "CallExpression") {
      // const { auth } = NextAuth(...)
      return /NextAuth|betterAuth|createAuth/.test(nameOfCall(target.file, inside)) && /^auth$/.test(target.part)
        ? { ...NOTHING, who: true }
        : null;
    }
    if (isFunction(inside) || inside.name === "Property")
      return this.judge({ file: target.file, node: inside }, depth + 1);
    // const getUser = cache(async () => ...)
    if (inside.name === "CallExpression") {
      return this.handler({ file: target.file, node: inside }, depth + 1);
    }
    return null;
  }

  /** Whether something in front of a handler, such as middleware, turns away people who aren't signed in. */
  guard(at: Place, depth = 0): Verdict {
    if (depth > MAX_DEPTH) return NOTHING;
    const { file } = at;
    const node = bare(at.node);
    const strict = (v: Verdict): Verdict =>
      v.check === "yes" && !v.refuses
        ? { ...v, check: "no" }
        : v.check === "maybe" && !v.refuses
          ? { ...v, check: "no" }
          : v;
    if (node.name === "ArrayExpression")
      return itemsOf(node).reduce<Verdict>(
        (best, n) => better(best, this.guard({ file, node: n }, depth + 1)),
        NOTHING,
      );
    if (isFunction(node) || node.name === "Property") return strict(this.judge({ file, node }, depth));
    const called = node.name === "CallExpression";
    const callee = called ? node.firstChild : node;
    if (!callee) return NOTHING;
    const name = calleeText({ file, node: callee });
    const last = name.split(".").at(-1) ?? "";
    const target = this.names.value({ file, node: callee });
    if (target && !(target.file === file && target.node.from === node.from)) {
      const inside = bare(target.node);
      if (isFunction(inside) || inside.name === "Property") {
        const own = strict(this.judge({ file: target.file, node: inside }, depth + 1));
        if (own.check !== "no") return own;
        // A name that sounds right isn't enough. It also has to say no to someone.
        const says = SAYS_NO.test(textOf({ file: target.file, node: inside }));
        return says && soundsLikeCheck(name) ? { ...NOTHING, check: "maybe", hint: name.slice(0, 80) } : NOTHING;
      }
      return this.guard({ file: target.file, node: inside }, depth + 1);
    }
    const from = this.names.packageOf({ file, node: callee }) ?? "";
    if (/arcjet/.test(from)) return NOTHING;
    if (GUARD.test(name) || GUARD.test(last) || GUARD_FROM.some(([n, m]) => n.test(last) && m.test(from)))
      return { ...NOTHING, check: "yes", refuses: true };
    if (called) {
      // createMiddleware(async (c, next) => ...)
      const inner = itemsOf(node.getChild("ArgList"))
        .map(bare)
        .filter((a) => isFunction(a) || a.name === "VariableName")
        .reduce<Verdict>((best, a) => better(best, this.guard({ file, node: a }, depth + 1)), NOTHING);
      if (inner.check !== "no") return inner;
    }
    if (
      /^(clerkMiddleware|session|cookieSession|passport\.(initialize|session)|updateSession|rateLimit\w*|csrf\w*)$/.test(
        name,
      )
    )
      return NOTHING;
    return soundsLikeCheck(name) ? { ...NOTHING, check: "maybe", hint: name.slice(0, 80) } : NOTHING;
  }

  /** What answers a request, through any wrappers around it. Null when none of it is the app's own code. */
  handler(at: Place, depth = 0): Verdict | null {
    if (depth > MAX_DEPTH) return null;
    const { file } = at;
    const node = bare(at.node);
    if (isFunction(node) || node.name === "Property") return this.judge({ file, node });
    if (node.name === "VariableName" || node.name === "MemberExpression") {
      const target = this.names.value({ file, node });
      if (!target || target.part || (target.file === file && target.node.from === node.from)) return null;
      return this.handler(target, depth + 1);
    }
    if (node.name !== "CallExpression") return null;
    const callee = node.firstChild;
    const args = itemsOf(node.getChild("ArgList"));
    let inside: Verdict | null = null;
    for (const a of args) {
      const v = ["ObjectExpression", "ArrayExpression", "String"].includes(a.name)
        ? null
        : this.handler({ file, node: a }, depth + 1);
      if (v) inside = inside ? { ...better(inside, v), effect: most(inside.effect, v.effect) } : v;
    }
    if (!inside || !callee) return inside;
    let around = this.guard({ file, node: callee }, depth + 1);
    // authed.input(...).action(fn): the start of the chain says who may call it.
    for (let up = callee; around.check !== "yes"; ) {
      const next = up.name === "MemberExpression" || up.name === "CallExpression" ? up.firstChild : null;
      if (!next) {
        const root = up.name === "VariableName" && up !== callee ? this.names.value({ file, node: up }) : null;
        if (root && !isFunction(bare(root.node))) {
          const v = this.judge(root, 1);
          if (v.check === "yes" && v.refuses) around = v;
        }
        break;
      }
      up = next;
    }
    const best = better(inside, around);
    return { ...best, effect: inside.effect };
  }

  stringsIn(at: Place): string[] {
    const found: string[] = [];
    walk(at.node, (n) => {
      const s = stringOf({ file: at.file, node: n });
      if (s !== null) found.push(s);
      return undefined;
    });
    return found;
  }
}
