import "dotenv/config";
import app from "./app.js";

const port = Number(process.env.PORT ?? 4000);
const host = process.env.HOST ?? "0.0.0.0";
const server = app.listen(port, host, () => {
  console.log(`Article Generator API listening on http://${host}:${port}`);
});

server.on("error", (error) => {
  console.error("Failed to start the Article Generator API:", error);
  process.exitCode = 1;
});
