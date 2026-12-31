import { getAuth } from "firebase/auth";

export async function orders() {
  const user = getAuth().currentUser;
  const answer = await fetch("https://ridgeline-orders.herokuapp.com/orders", {
    headers: { "x-user": user?.uid ?? "" },
  });
  return answer.json();
}
