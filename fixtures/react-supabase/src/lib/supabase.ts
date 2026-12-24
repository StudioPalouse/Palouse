import { createClient } from "@supabase/supabase-js";

// Planted: the service key can read and change every row, and this file is sent to every browser.
const SERVICE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZha2VmaXh0dXJlcHJvamVjdCIsInJvbGUiOiJzZXJ2aWNlX3JvbGUiLCJpYXQiOjE3MDAwMDAwMDAsImV4cCI6MjAxNTU3NjAwMH0.bm90LWEtcmVhbC1zaWduYXR1cmUtZml4dHVyZS1vbmx5";

export const supabase = createClient("https://fakefixtureproject.supabase.example", SERVICE_KEY);
