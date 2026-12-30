import { createRoot } from "react-dom/client";
import { supabase } from "./lib/supabase";
import { Notes } from "./Notes";

const { data } = await supabase.from("carriers").select("notes").limit(1).single();
createRoot(document.getElementById("root")!).render(<Notes text={data?.notes ?? ""} />);
