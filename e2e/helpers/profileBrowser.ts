const appURL = process.env.APP_URL ?? "http://localhost:3000";
const inCompose = appURL === "http://webapp:3000";

// Chromium only exposes the Clipboard and Web Crypto APIs in secure contexts.
// Keep the browser on localhost while routing its requests to the Compose app.
export const profileBrowser = {
  baseURL: inCompose ? "http://localhost:3000" : appURL,
  launchOptions: {
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    args: inCompose
      ? ["--host-resolver-rules=MAP localhost:3000 webapp:3000"]
      : [],
  },
};
