import fetch from "node-fetch";

export async function sendNotification(payload: any) {
  if (!process.env.WEBHOOK_URL) {
    console.warn("Webhook URL not configured, skipping notification");
    return;
  }

  try {
    await fetch(process.env.WEBHOOK_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });
  } catch (err) {
    console.error("Failed to send notification:", err);
  }
}
