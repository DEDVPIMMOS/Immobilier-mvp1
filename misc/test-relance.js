require("dotenv").config();
const { createClient } = require("@supabase/supabase-js");
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const acqId = "1ccdca87-3ba6-4aff-806a-54d7d8482013";
const bienId = "b1ef766f-6c85-43fd-8a2b-6f3df9820ef8";

async function test() {
  // Test 1: dossiers_ab with dossier_id column
  console.log("--- Test dossiers_ab ---");
  const { data: d1, error: e1 } = await supabase.from("dossiers_ab").select("id, dossier_id, acquereur_id, bien_id").eq("acquereur_id", acqId).eq("bien_id", bienId).maybeSingle();
  console.log("data:", d1, "error:", e1?.message || "none");

  // Test 2: dossier_ab (sans s)
  console.log("--- Test dossier_ab (sans s) ---");
  const { data: d2, error: e2 } = await supabase.from("dossier_ab").select("id, acquereur_id, bien_id").eq("acquereur_id", acqId).eq("bien_id", bienId).maybeSingle();
  console.log("data:", d2, "error:", e2?.message || "none");

  // Test 3: timeline_events
  console.log("--- Test timeline_events ---");
  const { data: d3, error: e3 } = await supabase.from("timeline_events").select("id").limit(1);
  console.log("data:", d3, "error:", e3?.message || "none");
}
test().catch(e => console.log("CRASH:", e.message));
