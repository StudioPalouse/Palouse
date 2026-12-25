/**
 * Example policies a new organization can add. They're written for the person building an
 * app and for their coding agent, so each one says what to do and not only what to avoid.
 */
export const STARTER_STANDARDS: { key: string; title: string; guidance: string }[] = [
  {
    key: "work-email",
    title: "Only work emails can sign up",
    guidance:
      "Apps that let people create an account accept work email addresses only. Block personal and throwaway mail services, such as Gmail, Outlook, Yahoo, iCloud and Mailinator. Check this on the server, not only in the form. Confirm that the person can read mail at the address before you create the account.",
  },
  {
    key: "real-data",
    title: "Don't test with real customer data",
    guidance:
      "Use made-up data while building and testing. Don't paste customer or employee records into a coding agent, a test file or a demo.",
  },
  {
    key: "secrets",
    title: "Keep passwords and keys out of the code",
    guidance:
      "Read passwords, keys and tokens from the environment or a secret store. Never commit them, log them or send them to the browser. If one gets into the code, replace it. Deleting the line isn't enough, because old versions still have it.",
  },
];
