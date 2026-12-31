import { useMsal } from "@azure/msal-react";

// This was at https://ridgeline-orders.herokuapp.com, and signed in with "firebase/auth".
export async function orders() {
  const { accounts } = useMsal();
  const answer = await fetch("https://api.ridgeline.net/orders", {
    headers: { "x-user": accounts[0]?.homeAccountId ?? "" },
  });
  return answer.json();
}
