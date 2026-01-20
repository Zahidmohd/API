
import { SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs";

const sqsClient = new SQSClient({ region: process.env.AWS_REGION || "ap-south-1" });
const QUEUE_URL = process.env.SQS_URL;

export async function sendToQueue(message: any) {
    if (!QUEUE_URL) {
        console.warn("SQS_URL not defined, skipping enqueue");
        return;
    }

    const command = new SendMessageCommand({
        QueueUrl: QUEUE_URL,
        MessageBody: JSON.stringify(message),
    });

    try {
        await sqsClient.send(command);
    } catch (error) {
        console.error("Failed to enqueue message:", error);
        throw error;
    }
}
