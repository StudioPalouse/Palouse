import { createClient } from "@supabase/supabase-js";

// Fixed: the browser gets the publishable key, which row-level security limits. The service key stays on a server.
export const supabase = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY);
