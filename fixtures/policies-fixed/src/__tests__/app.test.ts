import { getAuth } from "firebase/auth";

test("signs in", () => expect(getAuth()).toBeTruthy());
test("answers", () => fetch("https://test-orders.herokuapp.com/orders"));
