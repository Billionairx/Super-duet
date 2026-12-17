import "dotenv/config";
import { loadConfig } from "./config.js";
import { createApp } from "./server.js";

const config = loadConfig();
const app = createApp({ config });

app.listen(config.port, "127.0.0.1", () => {
  console.log(`Duet is running at http://127.0.0.1:${config.port}`);
  if (config.mock) console.log("Mock mode: stand-in models, no API calls, no cost.");
  else if (!config.openaiKey) console.log("Warning: OPENAI_API_KEY is not set; runs will be refused until it is.");
});
