/**
 * What companies usually write policies about. Each has questions to answer and an example, and no finished rules,
 * because those would sound like the company's own. Nothing here is stored or sent until someone writes a policy.
 */
export const STANDARD_TOPICS: { title: string; questions: string[]; example: string }[] = [
  {
    title: "Authentication",
    questions: [
      "Which service do people inside the company sign in with? And people outside it?",
      "What does a builder need before they start, and who gives it to them?",
      "What should nobody build themselves?",
    ],
    example: "Use Microsoft Entra ID for everyone inside the company. Ask IT for an app registration first.",
  },
  {
    title: "User management",
    questions: [
      "Where do roles and groups come from?",
      "What happens to someone's access when they leave?",
      "Who may add or remove people in an app?",
    ],
    example: "Read roles from the company's groups. Don't keep a list of admins in the code.",
  },
  {
    title: "Internal integrations",
    questions: [
      "How should an app connect to your main systems?",
      "Which account does it use, and who approves that?",
      "What may it only read, and what may it change?",
    ],
    example: "Connect to the ERP through the integration service, with an account made for this app.",
  },
  {
    title: "Data storage",
    questions: [
      "Which database should a new app use?",
      "Which data may not leave your own systems?",
      "How long is data kept, and who deletes it?",
    ],
    example: "Use the shared Postgres service. Don't keep customer records in a spreadsheet or in the browser.",
  },
  {
    title: "Secrets",
    questions: [
      "Where do passwords and keys belong?",
      "How does an app read them when it runs?",
      "What should someone do when one gets out?",
    ],
    example: "Read keys from the environment. If one gets into the code, replace it and tell IT.",
  },
  {
    title: "Hosting",
    questions: [
      "Where may an app run?",
      "Which web address does it get, and who sets that up?",
      "Which apps have to stay inside the company's network?",
    ],
    example: "Host internal apps on the company's account. Ask the platform team for an address.",
  },
  {
    title: "Logging",
    questions: [
      "What should an app write down, and where?",
      "What must never be in a log?",
      "Who looks at it when something breaks?",
    ],
    example: "Log who changed what and when. Never log passwords, tokens or customer details.",
  },
  {
    title: "Email",
    questions: [
      "Which service sends email for your apps?",
      "Which address may it come from?",
      "Who may an app write to?",
    ],
    example: "Send through the shared mail service, from an address the platform team gave you.",
  },
];
