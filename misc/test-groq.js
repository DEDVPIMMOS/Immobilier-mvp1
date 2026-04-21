require("dotenv").config();
const key = process.env.GROQ_API_KEY;
if (!key) { console.log("NO GROQ_API_KEY"); process.exit(1); }
console.log("Key:", key.slice(0, 10) + "...");
fetch("https://api.groq.com/openai/v1/chat/completions", {
  method: "POST",
  headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
  body: JSON.stringify({ model: "llama-3.1-8b-instant", messages: [{ role: "user", content: "Dis OK" }], max_tokens: 10 })
}).then(r => { console.log("Status:", r.status); return r.text(); })
  .then(t => console.log(t.slice(0, 500)))
  .catch(e => console.log("Err:", e.message));
