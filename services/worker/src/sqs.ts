
import { SQSClient, ReceiveMessageCommand, DeleteMessageCommand } from "@aws-sdk/client-sqs";

const sqsClient = new SQSClient({ region: process.env.AWS_REGION || "ap-south-1" });
const QUEUE_URL = process.env.SQS_URL;

export async function receiveMessages(maxMessages = 1, waitTimeSeconds = 20) {
    if (!QUEUE_URL) return [];

    const command = new ReceiveMessageCommand({
        QueueUrl: QUEUE_URL,
        MaxNumberOfMessages: maxMessages,
        WaitTimeSeconds: waitTimeSeconds,
        VisibilityTimeout: 60, // ample time for health check
    });

    try {
        const { Messages } = await sqsClient.send(command);
        return Messages || [];
    } catch (error) {
        console.error("SQS receive error:", error);
        return [];
    }
}

export async function deleteMessage(receiptHandle: string) {
    if (!QUEUE_URL) return;

    const command = new DeleteMessageCommand({
        QueueUrl: QUEUE_URL,
        ReceiptHandle: receiptHandle,
    });

    try {
        await sqsClient.send(command);
    } catch (error) {
        console.error("SQS delete error:", error);
    }
}
