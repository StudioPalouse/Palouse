import { KEEP_DELETED_MONTHS, TWO_STEP_SKIP_DAYS } from "@palouse/schemas";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Back, PageHeader } from "../layout.tsx";

/**
 * What Studio Palouse tells customers. Every sentence has to be true of the running product, so change these
 * pages in the same pull request as the thing they describe.
 */
const UPDATED = "January 2, 2027";

function Policy({ title, sub, children }: { title: string; sub: string; children: ReactNode }) {
  return (
    <>
      <PageHeader back={<Back to="/organization">Organization</Back>} title={title} sub={sub} />
      <article className="card policy p-5 sm:p-6">
        <p className="small muted">Last updated {UPDATED}</p>
        {children}
        <p className="small muted">
          This describes the Palouse that Studio Palouse hosts. If your company runs its own copy, ask whoever runs it.
        </p>
      </article>
    </>
  );
}

export function SecurityPolicy() {
  return (
    <Policy title="Security and your data" sub="What we keep, where it is, and who can see it.">
      <h2>Your code</h2>
      <ul>
        <li>We read your code to scan it, and never run it, install it or build it.</li>
        <li>
          We scan an app when someone asks, when its linked branch or a pull request into it gets new code, and at
          night, because new flaws become known every day.
        </li>
        <li>Each scan gets its own machine with no internet access. The machine is destroyed when the scan ends.</li>
        <li>We don't keep your code. A finding keeps a few lines around the problem, so you can see it.</li>
        <li>
          We note which systems your code works with: the packages it uses, the names of settings and the web hosts it
          calls, each with its file and line. We don't keep a setting's value or the rest of an address.
        </li>
        <li>
          If your policies have checks, each scan looks for the packages, imports and web hosts they name. A finding
          keeps the file, the line and the name from your policy, not the rest of an address.
        </li>
        <li>
          If your repo has a file for coding agents with a part that Palouse made, such as AGENTS.md, we note where it
          is and whether that part is old or was changed. We don't keep what the file says.
        </li>
        <li>
          We keep the names and versions of the packages in your lockfiles, from the last scan that could read them.
          Members see them only for apps whose findings they can see.
        </li>
        <li>
          Your code goes to an AI company only if an admin turns on <Link to="/ai-policy">AI review</Link>. It's off to
          start with.
        </li>
        <li>
          When we find a password or key, we remove it before anything is saved. We store where it is, not what it is.
          If a settings file such as .env is in your repo, we keep the names of its settings and hide every value.
        </li>
        <li>
          If you upload code instead of linking a repo, we delete it as soon as it's scanned. We keep its SHA-256, a
          kind of fingerprint, to tell later if code is the same. We don't open .env files in an upload, and note their
          names.
        </li>
        <li>
          Palouse can only read the GitHub repos you choose, and the pull requests in them. It can't change your code.
        </li>
        <li>
          If you approve it on GitHub, Palouse also shows a check on commits and pull requests, with what your release
          rules say. Anyone can read that in a public repo, so there it only has numbers and a link. In a private repo
          it also has the names of the problems, and the files and lines they're in. It never has code or passwords.
        </li>
        <li>
          GitHub tells us when Palouse is uninstalled, when a linked branch or a pull request into it gets new code,
          when someone asks to run our check again, and when a repo you chose is renamed, moved, deleted, made private
          or taken away. We use that to scan new code and to keep your connection and your apps' repo names right, and
          don't keep the message.
        </li>
      </ul>
      <h2>Your live apps</h2>
      <ul>
        <li>
          Palouse can check an app's web address. It asks for nothing until someone confirms that you're allowed to have
          that address checked and then starts the first check. After that it looks again every week. If the address
          changes, someone has to confirm and start again.
        </li>
        <li>
          A check opens the page at that address, with or without www, and up to 60 scripts that it loads from the same
          website, and asks once if plain http moves to https. It sends at most two requests a second, and they say
          they're from Palouse.
        </li>
        <li>
          It never signs in, sends a form, tries other addresses, or uses a key that it finds. It only goes to addresses
          on the public internet.
        </li>
        <li>
          We keep what's wrong and where, such as a missing header, the name of a cookie or the kind of key. We don't
          keep the page, its scripts, or the value of a cookie or key.
        </li>
        <li>
          Checks run on our server, in a process of their own that has no access to the database or to any of our keys.
        </li>
      </ul>
      <h2>Microsoft Entra ID</h2>
      <ul>
        <li>
          An admin can connect your company's Microsoft tenant, to find the apps people sign in to. An administrator of
          that tenant has to approve it and sign in at Microsoft first.
        </li>
        <li>
          Microsoft lets Palouse read the tenant's app registrations and enterprise apps, and change nothing. We ask for
          each app's name and link, which company it belongs to and whether it's turned on, and only when an admin looks
          for apps. We don't ask who uses them.
        </li>
        <li>
          We keep the tenant's ID, who connected it and when. We don't keep a Microsoft password or key of yours, or the
          list itself. The systems an admin picks from it are saved.
        </li>
        <li>
          Disconnecting makes us forget the tenant. To take away the permission as well, remove Palouse from Enterprise
          applications at Microsoft.
        </li>
      </ul>
      <h2>Who can see it</h2>
      <ul>
        <li>
          Only people in your organization. The database enforces this as well as the app, and we test it on every
          change.
        </li>
        <li>Admins and reviewers see all findings. Members see findings only for apps they added or own.</li>
        <li>
          Admins and reviewers see every request for a new app. Members see only their own. The activity log says who
          decided and when, and leaves out what people wrote.
        </li>
        <li>
          Admins and reviewers see every request to approve a release, and decide on it. Members see those for apps they
          added or own. Nobody can approve a release they asked for, unless an admin allows it, and the activity log
          marks each time someone does. A business-critical release needs a sign-in from the last 15 minutes. Those log
          entries leave out what people wrote.
        </li>
        <li>
          The same people can ask to accept a finding for a while, or say that it's not a problem, and a reviewer or an
          admin decides under the same rules. Whoever can see the finding can read the reason and the answer. Accepting
          one always ends, at the latest after the time that the release rules set.
        </li>
        <li>
          An admin can say that a system needs approval. The same people can then ask for an app to use it, and a
          reviewer or an admin decides under the same rules. Whoever can see the app can read the reason and the answer.
          Palouse records the decision, and can't stop an app from connecting to a system.
        </li>
        <li>
          Everyone in the organization can read its release rules, every earlier version, who published it and why. Only
          an admin can change them, with a sign-in from the last 15 minutes.
        </li>
        <li>
          Everyone in the organization can read its policies for builders, every version of them, who published it and
          the note that goes with it. Only an admin can publish or delete one. Anyone can suggest a change. Admins and
          the person who sent it can read a suggestion, and it has no effect until an admin publishes it. When a policy
          is deleted, we keep its versions.
        </li>
        <li>
          Everyone in the organization can read its published design systems, every version of them, who published it
          and which teams use it, and the logos and icons in them. Only admins can see a draft, or publish one with a
          sign-in from the last 15 minutes. When a design system is deleted, we keep its versions.
        </li>
        <li>
          If an admin turns on the Systems module, everyone in the organization can see its systems, people and teams:
          descriptions, support contacts, status updates, logos, job titles and email addresses. That includes each
          vendor's contact person and notes, if the Vendors module is on. Admins can change them, and so can the people
          named as owners of a system, for that system. Everyone can see when a system renews. Only admins, reviewers
          and that system's owners can see what it costs, its seats and the link to its contract. Search finds only what
          you could already open. Anyone in the organization can download those lists as files, and only admins can
          import one.
        </li>
        <li>
          If the modules for them are on, everyone in the organization can see its use cases, artifacts and security
          incidents, including what a vendor said and what your people did about it. Anyone can send in a use case or an
          artifact. Everyone can see it while it waits for the system's owner or an admin. If it's declined, only the
          person who sent it in can see it in Palouse, with the reason.
        </li>
        <li>
          If the AI governance module is on, everyone in the organization can see every request for an AI tool, with its
          comments and decisions, who's on the AI council, and what's recorded about each AI tool, including how many
          people use it. Everyone sees the requests so that nobody asks for the same tool twice. Admins choose who's on
          the council. Admins, the council and a system's owners can change what's recorded about its AI.
        </li>
        <li>
          Admins and reviewers need two-step sign-in, and so do people on the AI council while AI governance is on. An
          admin can require it for everyone. People can put it off once, for up to {TWO_STEP_SKIP_DAYS} days, and can't
          change who has access until it's on.
        </li>
        <li>
          The first person to sign up with a company's email address sets up its organization. After that, someone with
          an address there can see the organization's name and ask to join. An admin decides.
        </li>
        <li>
          People can make API tokens for their scripts. A token works in one organization, can do no more than the
          person who made it, and lasts a year at most. One that can read apps can also read and download systems,
          vendors and their contacts, people and teams, and read use cases, artifacts, security incidents, AI tools and
          requests for them. One that can make changes can add a system or post a status update, if its person can, and
          send in a use case or an artifact, which always waits for review. It can ask for an AI tool, and record how
          much one is used if its person can. One made for sending scan results can do that for one app, and read
          nothing. No token can approve anything, manage people or make more tokens. We keep only a scrambled copy, so
          we can't show it again. Admins can see and remove everyone's.
        </li>
        <li>
          Your own scanners, such as CodeQL or Snyk, can send Palouse what they found. We read the file once and don't
          keep it. We keep the rule, the message, the file name, the line and a link, and leave out any code in it.
          Known kinds of secrets are taken out first. We can't check that a scanner really looked at the code, so keep
          the token for it where only your pipeline can use it.
        </li>
        <li>
          People can connect AI assistants and coding agents to Palouse. An agent works in one organization and sees no
          more than the person who connected it. It can only read, unless they also let it ask for AI tools. It can't
          approve anything or change settings. We check on every request that the person is still a member and that the
          agent is still connected. Connecting one needs two-step sign-in. People can disconnect their own at any time,
          and admins can see and disconnect everyone's. We keep an agent's name, its website if it has one, and when it
          was connected and last used.
        </li>
        <li>Personal email addresses, like Gmail and Outlook, can't sign up or be invited.</li>
        <li>
          The people at Studio Palouse who run the service can reach the database, to keep it working and to help when
          you ask.
        </li>
        <li>
          They look after customers in a separate admin site that needs two-step sign-in. It shows organizations, the
          people in them, how many apps they have, and whether scans and other background work succeeded. The reason a
          scan failed can name a branch or a file. It can't show findings, code or the names of your apps and repos.
        </li>
        <li>
          There they can suspend or restore an organization, release its email domain, and sign someone out or reset
          their two-step sign-in, which also ends that person's API tokens and connected agents. Each time, your
          activity log says that Palouse Support did it.
        </li>
        <li>
          Changes are recorded in an activity log that nobody can edit from Palouse. New entries hold an ID for each
          person and not their name, which we look up when someone reads the log. When someone changes a description, a
          contact or a job title, or posts a status update, the log says so and leaves out what they wrote. It does the
          same for use cases, artifacts, incidents, and requests for AI tools and what's recorded about them, and looks
          up their titles when someone reads it. Older entries hold names.
        </li>
      </ul>
      <h2>Where it is</h2>
      <ul>
        <li>In California, on Fly.io. It's encrypted on disk and on its way to and from your browser.</li>
        <li>
          Resend delivers our emails. They contain names and links, never findings or code. One about a use case, an
          artifact or a request for an AI tool doesn't say its title or what anyone wrote.
        </li>
        <li>
          If AI review is on, Anthropic gets the code of each app you scan, with known secrets taken out, and its
          findings.
        </li>
        <li>
          With the Systems module on, our server fetches the icons of the websites that your systems and vendors link
          to, and keeps a copy for your organization. Those websites see a request from Palouse. They don't see who you
          are or which page you're on, and your browser never contacts them for an icon.
        </li>
        <li>We back up the database before each update.</li>
      </ul>
      <h2>How long we keep it</h2>
      <ul>
        <li>
          For as long as you're a customer, plus {KEEP_DELETED_MONTHS} months. When an admin deletes the organization,
          everyone loses access right away. We erase it {KEEP_DELETED_MONTHS} months later. Older backups can hold a
          copy for a while after that.
        </li>
        <li>
          When someone leaves your organization, we keep their name, their email address and the date an admin removed
          them, so the activity log still says who did what and you can see which apps need a new owner.
        </li>
        <li>Records of sign-ins are kept for a year, and notifications for 90 days.</li>
      </ul>
      <h2>If something goes wrong</h2>
      <ul>
        <li>The Palouse Support Team responds to security incidents within 24 hours.</li>
        <li>
          Found a weakness?{" "}
          <a href="https://github.com/StudioPalouse/palouse/security/advisories/new" target="_blank" rel="noreferrer">
            Report it privately
          </a>
          .
        </li>
      </ul>
      <h2>What we don't have yet</h2>
      <p>Palouse hasn't been certified against a standard like SOC 2 or ISO 27001.</p>
      <p>
        Palouse is open source, so your team can{" "}
        <a href="https://github.com/StudioPalouse/palouse" target="_blank" rel="noreferrer">
          read the code
        </a>{" "}
        behind all of this. See also our <Link to="/ai-policy">AI policy</Link>.
      </p>
    </Policy>
  );
}

export function AiPolicy() {
  return (
    <Policy title="AI policy" sub="How Studio Palouse uses AI, in the product and to build it.">
      <h2>Inside Palouse</h2>
      <ul>
        <li>
          Findings come from scanners with fixed rules and from public lists of known flaws. These don't use AI models.
          Results that your own scanners send are marked with the name of the scanner.
        </li>
        <li>
          AI review is an extra step that does. It's off until an admin in your organization turns it on, and an admin
          can turn it off again at any time.
        </li>
        <li>While it's off, Palouse doesn't send your code, findings or account details to an AI company by itself.</li>
        <li>
          You can copy a prompt that asks your own coding agent to fix findings. Palouse doesn't send it anywhere. It
          goes to whichever agent you paste it into, under your agreement with that company.
        </li>
        <li>
          People can connect an AI assistant or a coding agent of their own to Palouse. It gets your policies for
          builders, your design system, your release rules and what they ask it to look up, such as systems, owners,
          vendors, incidents and the names of apps and findings, and never code. For people who can see what a system
          costs, that includes its cost and seats, but not the link to its contract. That goes to the company that runs
          the agent, under your agreement with them. An admin can see and disconnect every agent.
        </li>
        <li>
          AI governance is where your organization decides which AI tools people may use. People make those decisions,
          and fixed rules work out the risk level. It doesn't use an AI model or send anything to an AI company.
        </li>
        <li>We don't train AI on your data, including your code and findings.</li>
        <li>Nothing in Palouse is approved by AI. A person makes that decision.</li>
      </ul>
      <h2>If you turn on AI review</h2>
      <ul>
        <li>
          It reads the scans that people start. An admin can have it read new code on a linked branch too. Scans of pull
          requests and nightly scans never use it.
        </li>
        <li>
          Each of those scans sends the app's code and findings to Anthropic, the company that makes Claude. Test files
          and installed packages are left out. We don't send names or account details, but your code may contain some.
        </li>
        <li>What a scan finds about your own policies isn't sent as a finding, and Claude can't rule it out.</li>
        <li>
          Secrets that our scanners find are taken out first, and so are the values in settings files. A secret that
          they miss would be sent.
        </li>
        <li>
          Anthropic keeps what we send for up to 30 days, and doesn't train its models on it. It can keep something
          longer if its safety checks flag it.
        </li>
        <li>
          Claude can add findings, say what to fix first and rule out what it thinks is a false alarm. It can't change a
          scanner's severity, or rule out a leaked secret or a package with a known flaw.
        </li>
        <li>
          A finding that it rules out and that would block a release still does, until a reviewer agrees that it's not a
          problem.
        </li>
        <li>
          A scanner's finding that it rules out stays in the list of findings under Ruled out, with the reason. Its own
          ideas that it drops are on the scan's page.
        </li>
        <li>It can miss problems and get things wrong. Its findings say that they came from an AI review.</li>
      </ul>
      <h2>How we build Palouse</h2>
      <ul>
        <li>We use AI coding agents to help write and review Palouse.</li>
        <li>Every change has to pass our automated tests, and a person decides whether it goes in.</li>
      </ul>
      <h2>If this changes</h2>
      <p>
        Before Palouse uses an AI model for anything else, this page will say what it sends and to which company. It
        will be off until an admin in your organization turns it on.
      </p>
      <p>
        See also <Link to="/security">Security and your data</Link>.
      </p>
    </Policy>
  );
}
